# SPDX-License-Identifier: MIT
"""Unpack pinned MinerU Windows wheels into an isolated embedded-Python site.

Called by runtime/python/python.exe -I -B after the caller has verified each
archive against windows-x64.lock.json. This module never runs setup.py,
wheel entry points, .pth code, installers, or subprocesses.
"""
import base64
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import sys
import tarfile
import tempfile
import zipfile

LOCK = Path(__file__).with_name('windows-x64.lock.json')
MAX_EXPANDED = 2 * 1024 * 1024 * 1024
_RESERVED = {'CON', 'PRN', 'AUX', 'NUL', *(f'COM{i}' for i in range(1, 10)),
             *(f'LPT{i}' for i in range(1, 10))}


def fail(message):
    raise ValueError(message)


def ordinary_directory(path):
    if not path.is_dir() or path.is_symlink() or path.is_junction():
        fail(f'Expected an ordinary directory: {path}')


def ordinary_file(path):
    if not path.is_file() or path.is_symlink() or path.is_junction():
        fail(f'Expected an ordinary file: {path}')


def long_path(path):
    """Use the Win32 extended path prefix without changing the logical owner."""
    absolute = str(path.absolute())
    if absolute.startswith('\\\\?\\'):
        return absolute
    if absolute.startswith('\\\\'):
        return '\\\\?\\UNC\\' + absolute[2:]
    return '\\\\?\\' + absolute


def safe_parts(name):
    if not isinstance(name, str) or not name or name.startswith('/') or '\\' in name or ':' in name or '\x00' in name:
        fail('Unsafe archive member path')
    parts = name.rstrip('/').split('/')
    if any(not part or part in {'.', '..'} or part[-1] in {' ', '.'} or
           part.split('.')[0].upper() in _RESERVED for part in parts):
        fail('Unsafe Windows archive member name')
    return parts


def canonical_name(name):
    return re.sub(r'[-_.]+', '-', name).lower()


def output_parts(parts):
    if parts[0].endswith('.data'):
        if len(parts) < 3:
            fail('Invalid wheel .data member')
        scheme = parts[1]
        prefixes = {'purelib': (), 'platlib': (), 'scripts': ('bin',),
                    'headers': ('include',), 'data': ('data',)}
        if scheme not in prefixes:
            fail('Unknown wheel .data scheme')
        return prefixes[scheme] + tuple(parts[2:])
    return tuple(parts)


class SiteWriter:
    def __init__(self, root):
        self.root = root
        self.files = set()
        self.expanded = 0

    def put(self, relative, stream, expected_size=None):
        parts = safe_parts(relative)
        key = '/'.join(parts).casefold()
        if key in self.files:
            fail(f'Archive file collision: {relative}')
        self.files.add(key)
        target = self.root.joinpath(*parts)
        os.makedirs(long_path(target.parent), exist_ok=True)
        digest = hashlib.sha256()
        size = 0
        with open(long_path(target), 'xb') as output:
            while True:
                block = stream.read(1024 * 1024)
                if not block:
                    break
                size += len(block)
                self.expanded += len(block)
                if self.expanded > MAX_EXPANDED or (expected_size is not None and size > expected_size):
                    fail('Runtime archive expands beyond its declared bound')
                digest.update(block)
                output.write(block)
        if expected_size is not None and size != expected_size:
            fail('Archive member size mismatch')
        encoded = base64.urlsafe_b64encode(digest.digest()).rstrip(b'=').decode('ascii')
        return ('/'.join(parts), 'sha256=' + encoded, str(size))

    def write_bytes(self, relative, data):
        return self.put(relative, io.BytesIO(data), len(data))


def wheel(writer, archive, package):
    records = []
    dist_info = None
    record_present = False
    with zipfile.ZipFile(archive) as source:
        members = sorted(source.infolist(), key=lambda item: item.filename)
        for item in members:
            parts = safe_parts(item.filename)
            if item.flag_bits & 1:
                fail('Encrypted wheels are unsupported')
            mode = stat.S_IFMT(item.external_attr >> 16)
            if mode not in (0, stat.S_IFREG, stat.S_IFDIR):
                fail('Wheel links or special files are unsupported')
            if item.is_dir():
                continue
            if parts[0].endswith('.data'):
                stem = parts[0][:-len('.data')]
                if not (stem.lower().endswith('-' + package['version'].lower())
                        and canonical_name(stem[:-(len(package['version']) + 1)]) == canonical_name(package['name'])):
                    fail('Wheel .data does not match the locked package')
            if parts[0].endswith('.dist-info'):
                if dist_info is not None and dist_info != parts[0]:
                    fail('Wheel has multiple metadata directories')
                dist_info = parts[0]
            if len(parts) > 1 and parts[0].endswith('.dist-info') and parts[-1] == 'RECORD':
                record_present = True
                continue
            mapped = output_parts(parts)
            if not mapped:
                fail('Empty wheel destination')
            with source.open(item) as stream:
                records.append(writer.put('/'.join(mapped), stream, item.file_size))
    if dist_info is None or not record_present or not any(row[0] == dist_info + '/METADATA' for row in records) or \
            not any(row[0] == dist_info + '/WHEEL' for row in records):
        fail('Wheel metadata is missing')
    stem = dist_info[:-len('.dist-info')]
    if not stem.lower().endswith('-' + package['version'].lower()) or \
            canonical_name(stem[:-(len(package['version']) + 1)]) != canonical_name(package['name']):
        fail('Wheel metadata does not match the locked package')
    record_path = dist_info + '/RECORD'
    contents = io.StringIO(newline='')
    csv.writer(contents, lineterminator='\n').writerows([*records, (record_path, '', '')])
    writer.write_bytes(record_path, contents.getvalue().encode('utf-8'))


def jieba_source(writer, archive):
    prefix = 'jieba-0.42.1/jieba/'
    records = []
    with tarfile.open(archive, 'r:gz') as source:
        metadata = source.extractfile('jieba-0.42.1/PKG-INFO').read()
        if b'Name: jieba\n' not in metadata or b'Version: 0.42.1\n' not in metadata or b'License: MIT\n' not in metadata:
            fail('Unexpected jieba source metadata')
        for item in sorted(source.getmembers(), key=lambda member: member.name):
            if not item.name.startswith(prefix):
                continue
            relative = item.name[len(prefix):]
            if not relative:
                continue
            safe_parts(relative)
            if item.isdir():
                continue
            if not item.isfile() or item.issym() or item.islnk():
                fail('Unexpected jieba source member')
            with source.extractfile(item) as stream:
                records.append(writer.put('jieba/' + relative, stream, item.size))
    if not records:
        fail('jieba source package is empty')
    dist = 'jieba-0.42.1.dist-info'
    records.append(writer.write_bytes(dist + '/METADATA', metadata))
    records.append(writer.write_bytes(dist + '/WHEEL',
        b'Wheel-Version: 1.0\nGenerator: ivoraige-source-extract\nRoot-Is-Purelib: true\nTag: py3-none-any\n'))
    record_path = dist + '/RECORD'
    contents = io.StringIO(newline='')
    csv.writer(contents, lineterminator='\n').writerows([*records, (record_path, '', '')])
    writer.write_bytes(record_path, contents.getvalue().encode('utf-8'))


def unpack(downloads, runtime):
    if os.name != 'nt' or sys.version_info[:3] != (3, 13, 12) or struct.calcsize('P') != 8 or sys.flags.no_user_site != 1:
        fail('Windows x64 isolated Python 3.13.12 is required')
    ordinary_directory(downloads)
    ordinary_directory(runtime)
    python = runtime / 'python' / 'python.exe'
    ordinary_file(python)
    if Path(sys.executable).resolve() != python.resolve():
        fail('Run with this runtime python.exe')
    pth = runtime / 'python' / 'python313._pth'
    ordinary_file(pth)
    if (runtime / 'site').exists():
        fail('Refusing to replace an existing site')
    lock = json.loads(LOCK.read_text(encoding='utf-8'))
    if lock.get('schemaVersion') != 1 or lock.get('platform') != 'win32-x64' or \
            lock.get('engine', {}).get('python') != '3.13.12' or not isinstance(lock.get('packages'), list):
        fail('Unsupported MinerU runtime lock')
    packages = lock['packages']
    if len(packages) != 117 or len({canonical_name(p['name']) for p in packages}) != len(packages):
        fail('Unexpected MinerU package set')
    for package in packages:
        name = package.get('filename')
        if not isinstance(name, str) or '/' in name or '\\' in name or name in {'.', '..'} or \
                not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.+\-]*\.(?:whl|tar\.gz)', name):
            fail('Unsafe package filename in lock')
        path = downloads / name
        ordinary_file(path)
        if path.stat().st_size != package.get('size'):
            fail(f'Package size differs from verified download: {name}')
    stage = Path(tempfile.mkdtemp(prefix='.s-', dir=runtime))
    try:
        writer = SiteWriter(stage)
        for package in packages:
            path = downloads / package['filename']
            if package['format'] == 'wheel':
                wheel(writer, path, package)
            elif package['format'] == 'jieba-source' and package['name'] == 'jieba':
                jieba_source(writer, path)
            else:
                fail('Unsupported package format')
        os.replace(long_path(stage), long_path(runtime / 'site'))
        # _pth omits import site: wheel .pth files and user site code never run.
        temp_pth = pth.with_name('python313._pth.new')
        temp_pth.write_bytes(b'python313.zip\n.\n../site\n')
        os.replace(long_path(temp_pth), long_path(pth))
        print(json.dumps({'packages': len(packages), 'site': str(runtime / 'site'),
                          'expandedBytes': writer.expanded}))
    finally:
        if stage.exists():
            shutil.rmtree(long_path(stage))


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: python.exe -B unpack-runtime.py <downloads> <runtime>')
    unpack(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())


if __name__ == '__main__':
    main()
