from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import importlib.metadata as metadata
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
COMPONENT_VERSION = "0.7.1+ivoraige.3"
PYMUPDF_VERSION = "1.26.7"
PILLOW_VERSION = "13.0.0"
LAYOUT_FIT_POLICY = "fit-box-v1"
UNDERSCORE_LINE_POLICY = "ascii-alnum-base-v1"
PYINSTALLER_VERSION = "6.22.3"
# Reference revisions from asset-licenses/ASSET-LICENSE-STATUS.md (0.7.1 revalidation).
BABELDOC_ASSETS = "https://raw.githubusercontent.com/funstory-ai/BabelDOC-Assets/1eeeec2a63b05fe6fe7a1f45f0955a8fa98793c4"
MODEL_SOURCE = "https://huggingface.co/wybxc/DocLayout-YOLO-DocStructBench-onnx/resolve/ee7c3d744e5c47c58e267044ac825f95abe69653"
TOKENIZER_SOURCE = "https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken"


def checked_path(path: Path, parent: Path, label: str) -> Path:
    path = path.resolve()
    parent = parent.resolve()
    if path.parent != parent:
        raise RuntimeError(f"Refusing {label} outside {parent}: {path}")
    return path


def run(command: list[str], cwd: Path) -> None:
    subprocess.run(command, cwd=cwd, check=True)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def license_text() -> str:
    lock_lines = (ROOT / "sidecars/babeldoc/requirements.lock").read_text(encoding="utf-8").splitlines()
    package_names = []
    for line in lock_lines:
        if not line or line.startswith("#") or "==" not in line:
            continue
        package_names.append(line.split("==", 1)[0].lower().replace("_", "-").replace(".", "-"))
    package_names.append("pyinstaller")
    sections = []
    for name in package_names:
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            continue
        files = list(dist.files or [])
        notices = []
        for entry in files:
            normalized = str(entry).replace("\\", "/")
            base = normalized.rsplit("/", 1)[-1]
            if "/licenses/" not in normalized.lower() and not any(
                base.lower().startswith(prefix) for prefix in ("license", "licence", "copying", "notice")
            ):
                continue
            try:
                content = dist.locate_file(entry).read_text(encoding="utf-8", errors="replace").strip()
            except (OSError, UnicodeError):
                continue
            if content and content not in notices:
                notices.append(content)
        if notices:
            sections.append(f"{dist.metadata['Name']} {dist.version} ({dist.metadata.get('License') or 'see included notice'})\n" + "\n\n".join(notices))
        elif dist.metadata.get("License"):
            sections.append(f"{dist.metadata['Name']} {dist.version}: {dist.metadata['License']} (no standalone license text in installed distribution)")
    return "\n\n====================\n\n".join(sections) + "\n"


def frozen_runtime_versions(executable: Path, cwd: Path) -> dict:
    """Check the bundled libraries, not just the interpreter doing packaging."""
    with tempfile.TemporaryDirectory(prefix="ivoraige-runtime-probe-", dir=cwd) as home:
        env = {key: value for key, value in os.environ.items() if key not in {"PYTHONHOME", "PYTHONPATH"}}
        env.update(HOME=str(Path(home).resolve()), USERPROFILE=str(Path(home).resolve()), PYTHONNOUSERSITE="1")
        result = subprocess.run([str(executable), "--runtime-versions"], input="", cwd=cwd,
                                text=True, encoding="utf-8", stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=120, check=True, env=env)
    try:
        versions = json.loads(result.stdout)
    except ValueError as error:
        raise RuntimeError("Frozen runtime cannot report its dependencies; rebuild without --reuse-pyinstaller-build") from error
    expected = {"babeldoc": COMPONENT_VERSION, "pymupdf": PYMUPDF_VERSION, "pillow": PILLOW_VERSION,
                "sourceBridge": 1, "layoutFitPolicy": LAYOUT_FIT_POLICY,
                "underscoreLinePolicy": UNDERSCORE_LINE_POLICY}
    if (not isinstance(versions, dict)
            or str(versions.get("python", "")).split(".")[:2] != ["3", "13"]
            or any(versions.get(key) != value for key, value in expected.items())):
        raise RuntimeError(f"Unexpected frozen runtime versions: {versions}; rebuild without --reuse-pyinstaller-build")
    return versions


def smoke(executable: Path, cwd: Path, asset_dir: Path) -> dict:
    with tempfile.TemporaryDirectory(prefix="ivoraige-pdf-component-smoke-", dir=cwd) as temp:
        requests = [
            {"jsonrpc": "2.0", "id": 1, "method": "handshake", "params": {"protocolVersion": 1}},
            {"jsonrpc": "2.0", "id": 2, "method": "configure", "params": {"modelDirs": {"babeldoc": str(asset_dir)}, "options": {}}},
            {"jsonrpc": "2.0", "id": 3, "method": "shutdown", "params": {}},
        ]
        payload = "".join(json.dumps(item) + "\n" for item in requests)
        clean_home = Path(temp) / "home"
        clean_home.mkdir()
        env = {"PATH": os.pathsep.join([os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32")]),
               "SystemRoot": os.environ.get("SystemRoot", r"C:\Windows"),
               "WINDIR": os.environ.get("WINDIR", r"C:\Windows"),
               "TEMP": temp, "TMP": temp, "USERPROFILE": str(clean_home),
               "HOME": str(clean_home), "LOCALAPPDATA": str(clean_home / "AppData/Local"),
               "APPDATA": str(clean_home / "AppData/Roaming"), "PYTHONNOUSERSITE": "1"}
        for key in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX", "CONDA_DEFAULT_ENV", "UV_PROJECT_ENVIRONMENT"):
            env.pop(key, None)
        result = subprocess.run(
            [str(executable)], input=payload, cwd=cwd, text=True, encoding="utf-8",
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120, env=env,
        )
        if result.returncode != 0:
            raise RuntimeError(f"Sidecar exited {result.returncode}: {result.stderr[-4000:]}")
        lines = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
        if len(lines) != 3 or lines[0].get("result", {}).get("protocolVersion") != 1:
            raise RuntimeError(f"Frozen sidecar handshake failed: {result.stdout}\n{result.stderr}")
        configure = lines[1].get("result")
        if lines[1].get("error") or not isinstance(configure, dict):
            raise RuntimeError(f"Sidecar rejected its bundled assets: {lines[1]}\n{result.stderr}")
        if lines[2].get("result") is not None:
            raise RuntimeError(f"Sidecar shutdown response was unexpected: {lines[2]}")
        return {"handshake": lines[0]["result"], "configureWithAssets": configure, "stderr": result.stderr[-1000:]}


def stage_sidecar_sources(source: Path, stage: Path) -> None:
    """Include current readable sources; policy implementations live in the native wheel."""
    for name in ("server.py", "requirements.lock", "LICENSE", "COPYING"):
        shutil.copyfile(source / name, stage / name)


def require_build_python(requested: str) -> Path:
    """Keep validation, package discovery and PyInstaller in one environment."""
    if not sys.executable:
        raise RuntimeError("Cannot identify the Python interpreter running this build")
    # Do not resolve symlinks or use samefile: separate virtual environments can
    # point at the same executable while loading different packages and licenses.
    current = os.path.abspath(sys.executable)
    selected = os.path.abspath(requested)
    if os.path.normcase(selected) != os.path.normcase(current):
        raise RuntimeError(
            "--python must name the interpreter running this script; "
            "start the build with that interpreter so validation and PyInstaller "
            "use the same environment"
        )
    return Path(current)


def portable_sbom(path: Path) -> bool:
    """Normalize the same Cargo IDs wherever CycloneDX references them, including nested targets."""
    original = path.read_text(encoding="utf-8")
    if "file:" not in original:
        return False
    references = {}

    def portable(value):
        if isinstance(value, dict):
            return {key: portable(item) for key, item in value.items()}
        if isinstance(value, list):
            return [portable(item) for item in value]
        if not isinstance(value, str):
            return value
        if value.startswith("path+file:"):
            # Both pinned native wheels build local crates below a rust/ source tree.
            match = re.fullmatch(r"path\+file:.*/(rust(?:/[\w.-]+)*)#(.+)", value.replace("\\", "/"))
            if not match:
                raise RuntimeError(f"Unrecognized local Cargo reference in {path.name}")
            ref = f"cargo-local:{match[1]}#{match[2]}"
            if references.setdefault(ref, value) != value:
                raise RuntimeError(f"Ambiguous local Cargo reference in {path.name}")
            return ref
        if value.startswith("pkg:cargo/") and "download_url=file:" in value:
            coordinate, marker, subpath = value.partition("#")
            package, _, query = coordinate.partition("?")
            keep = [q for q in query.split("&") if not q.startswith("download_url=file:")]
            return package + ("?" + "&".join(keep) if keep else "") + marker + subpath
        return value

    data = json.loads(original)
    result = portable(data)
    if result == data:
        return False
    path.write_bytes((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return True


def prepare_package_metadata(stage: Path) -> None:
    for path in (stage / "sboms").glob("*.json"):
        portable_sbom(path)
    for dist in (stage / "_internal").glob("*.dist-info"):
        changed = {path.relative_to(dist.parent).as_posix(): path
                   for path in (dist / "sboms").rglob("*.json") if portable_sbom(path)}
        for name in ("uv_cache.json", "direct_url.json"):
            path = dist / name
            if not path.is_file():
                continue
            if name == "direct_url.json" and not json.loads(path.read_text(encoding="utf-8"))["url"].startswith("file:"):
                continue
            path.unlink()
            changed[path.relative_to(dist.parent).as_posix()] = None

        # Keep wheel RECORD consistent with the edited SBOMs and omitted installer metadata.
        record = dist / "RECORD"
        if not changed or not record.is_file():
            continue
        with record.open(encoding="utf-8", newline="") as source:
            rows = list(csv.reader(source))
        with record.open("w", encoding="utf-8", newline="") as output:
            writer = csv.writer(output)
            for row in rows:
                name = row[0].replace("\\", "/")
                if name in changed:
                    if changed[name] is None:
                        continue
                    data = changed[name].read_bytes()
                    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
                    row[1:] = ["sha256=" + digest, len(data)]
                writer.writerow(row)


def asset_entry(path: Path):
    # A link or Windows junction must not redirect an approved name to another tree.
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise RuntimeError(f"Refusing linked BabelDOC asset input: {path}")
    return info


def stage_assets(source: Path, destination: Path, file_list: dict) -> list[dict]:
    """Copy only the locked wheel's offline inputs, hashing the bytes as they are staged."""
    groups = ("cmap", "fonts", "models", "tiktoken")
    if set(file_list) != set(groups) or not all(file_list.values()):
        raise RuntimeError("Incomplete BabelDOC asset metadata")
    for ancestor in (*reversed(source.parents), source):
        asset_entry(ancestor)
    inventory = []
    for group in groups:
        asset_entry(source / group)
        (destination / group).mkdir(parents=True)
        for item in sorted(file_list[group], key=lambda row: row["name"]):
            name = item["name"]
            if not name or name in (".", "..") or any(char in name for char in ("/", "\\", ":")):
                raise RuntimeError(f"Invalid BabelDOC asset name: {name!r}")
            relative = f"{group}/{name}"
            path = source / relative
            if not stat.S_ISREG(asset_entry(path).st_mode):
                raise RuntimeError(f"Expected a regular BabelDOC asset: {relative}")
            digest = hashlib.sha3_256()
            with path.open("rb") as original, (destination / relative).open("xb") as staged:
                while block := original.read(1024 * 1024):
                    digest.update(block)
                    staged.write(block)
                size = staged.tell()
            if not size or digest.hexdigest() != item["sha3_256"]:
                raise RuntimeError(f"BabelDOC asset SHA3-256 mismatch: {relative}")
            url = (TOKENIZER_SOURCE if group == "tiktoken" else f"{MODEL_SOURCE}/{name}" if group == "models"
                   else f"{BABELDOC_ASSETS}/{relative}")
            inventory.append({"path": relative, "size": size, "sha3_256": digest.hexdigest(), "referenceUrl": url})
    return inventory


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--python", required=True)
    parser.add_argument("--wheel-dir", type=Path, default=Path("evaluation/runs/babeldoc-runtime-0.7.1/wheels"))
    parser.add_argument("--assets-dir", type=Path, default=Path("evaluation/runs/babeldoc-assets-0.7.1"),
                        help="BabelDOC resource root (relative paths use the source checkout)")
    parser.add_argument("--reuse-pyinstaller-build", action="store_true")
    args = parser.parse_args()
    if args.reuse_pyinstaller_build:
        parser.error("--reuse-pyinstaller-build cannot verify the new layout policy; build a fresh matching sidecar")
    python = require_build_python(args.python)
    import platform

    if sys.version_info[:2] != (3, 13):
        raise RuntimeError(f"Python 3.13 required for PDF component builds; found {sys.version.split()[0]}")
    if sys.platform != "win32" or platform.machine().lower() not in {"amd64", "x86_64"}:
        raise RuntimeError("BabelDOC component builds must run on Windows x64")
    runs = (ROOT / "evaluation/runs").resolve()
    runs.mkdir(parents=True, exist_ok=True)
    # babeldoc.const creates a cache on import. Keep that and PyInstaller's cache disposable.
    with tempfile.TemporaryDirectory(prefix="pdf-input-", dir=runs) as scratch:
        isolated = {"USERPROFILE": scratch, "HOME": scratch, "PYINSTALLER_CONFIG_DIR": scratch}
        previous = {key: os.environ.get(key) for key in isolated}
        try:
            os.environ.update(isolated)
            build_component(args, python, runs, Path(scratch) / "assets")
        finally:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value


def component_output(runs: Path, *inputs: Path) -> Path:
    distribution = checked_path(runs / f"distribution-{VERSION}", runs, "component output")
    directory = checked_path(distribution / "components", distribution, "component archive directory")
    if any(path.resolve().is_relative_to(directory) for path in inputs):
        raise RuntimeError("Keep build inputs outside the component archive directory")
    return directory


def build_component(args, python: Path, runs: Path, staged_assets: Path) -> None:
    import babeldoc.const as babeldoc_const
    from babeldoc import _rust_il
    from PIL import Image
    import pymupdf
    import PyInstaller
    from PyInstaller.utils.hooks import collect_delvewheel_libs_directory

    if (babeldoc_const.__version__ != "0.7.1" or metadata.version("BabelDOC") != COMPONENT_VERSION
            or getattr(_rust_il, "ivoraige_source_bridge_version", None) != 1
            or getattr(_rust_il, "ivoraige_layout_fit_policy", None) != LAYOUT_FIT_POLICY
            or getattr(_rust_il, "ivoraige_underscore_line_policy", None) != UNDERSCORE_LINE_POLICY
            or pymupdf.VersionBind != PYMUPDF_VERSION or Image.__version__ != PILLOW_VERSION):
        raise RuntimeError(
            f"Unexpected runtime versions or native policies: BabelDOC {metadata.version('BabelDOC')}, "
            f"PyMuPDF {pymupdf.VersionBind}, Pillow {Image.__version__}; rebuild the matching derived runtime"
        )
    if PyInstaller.__version__ != PYINSTALLER_VERSION:
        raise RuntimeError(f"PyInstaller {PYINSTALLER_VERSION} required; found {PyInstaller.__version__}")
    # hyperscan's extension loads its hashed VC runtime from this sibling wheel
    # directory. --collect-all hyperscan does not include delvewheel .libs files.
    delvewheel_data, delvewheel_binaries = collect_delvewheel_libs_directory("hyperscan")
    if not delvewheel_binaries:
        raise RuntimeError("hyperscan.libs DLLs are missing from the build Python environment")

    source = Path(os.path.abspath(ROOT / args.assets_dir))
    wheel_dir = (ROOT / args.wheel_dir).resolve()
    archive_dir = component_output(runs, source, wheel_dir, python)
    # Build entirely inside this invocation's private directory. A previous PyInstaller
    # directory can itself hold the caller's wheel, source archive or virtual environment.
    work = staged_assets.parent / "freeze"
    output = staged_assets.parent / "archives"
    # This pure upstream function assembles the four lists from embedding_assets_metadata.
    # Never call the download / warmup helpers or copy a user's cache wholesale.
    from babeldoc.assets.assets import generate_all_assets_file_list
    files = generate_all_assets_file_list()
    if len(files["fonts"]) != 34 or len(files["cmap"]) != 146:
        raise RuntimeError("Unexpected BabelDOC 0.7.1 font or CMap selection")
    inventory = stage_assets(source, staged_assets, files)
    license_source = ROOT / "sidecars/babeldoc/asset-licenses"
    if not (license_source / "ASSET-LICENSE-STATUS.md").is_file():
        raise RuntimeError("Missing BabelDOC asset license notices")
    dist_dir = work / "dist"
    built = dist_dir / "babeldoc-sidecar"
    output.mkdir()
    spec_dir = work / "spec"
    build_dir = work / "build"
    spec_dir.mkdir(parents=True, exist_ok=True)

    pyinstaller = [
        str(python), "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir", "--console",
        "--name", "babeldoc-sidecar", "--distpath", str(dist_dir), "--workpath", str(build_dir),
        "--specpath", str(spec_dir), "--collect-all", "babeldoc", "--collect-all", "pymupdf",
        "--collect-all", "onnxruntime", "--collect-all", "cv2", "--collect-all", "tiktoken",
        "--collect-all", "bitstring", "--collect-all", "bitarray",
        "--hidden-import", "tiktoken_ext.openai_public",
    ]
    for source, destination in delvewheel_data:
        pyinstaller.extend(["--add-data", f"{source}{os.pathsep}{destination}"])
    for source, destination in delvewheel_binaries:
        pyinstaller.extend(["--add-binary", f"{source}{os.pathsep}{destination}"])
    pyinstaller.append(str(ROOT / "sidecars/babeldoc/server.py"))
    run(pyinstaller, ROOT)
    if not (built / "babeldoc-sidecar.exe").is_file():
        raise RuntimeError("PyInstaller did not produce babeldoc-sidecar.exe")
    frozen_versions = frozen_runtime_versions(built / "babeldoc-sidecar.exe", built)
    bundled_hyperscan_libs = [built / "_internal" / destination / Path(source).name
                              for source, destination in delvewheel_binaries]
    missing_hyperscan_libs = [str(path) for path in bundled_hyperscan_libs if not path.is_file()]
    if missing_hyperscan_libs:
        raise RuntimeError(f"PyInstaller output omits hyperscan DLLs; rebuild without --reuse-pyinstaller-build: {missing_hyperscan_libs}")
    stage = built
    stage_sidecar_sources(ROOT / "sidecars/babeldoc", stage)
    (stage / "README.md").write_text(
        "BabelDOC derived sidecar 0.7.1+ivoraige.3 for Windows x64. Install the separate asset archive under ./assets before PDF capture.\n"
        "Packaged SBOMs use source-relative Cargo references and omit local download URLs. "
        "Installer cache and local wheel location metadata are omitted.\n",
        encoding="utf-8",
    )
    # Preserve the repository-relative layout expected by the source build recipe.
    recipe_root = stage / "source"
    (recipe_root / "scripts").mkdir(parents=True, exist_ok=True)
    shutil.copytree(ROOT / "sidecars/babeldoc/patches",
                    recipe_root / "sidecars/babeldoc/patches", dirs_exist_ok=True)
    shutil.copyfile(ROOT / "scripts/build-babeldoc-runtime.py",
                    recipe_root / "scripts/build-babeldoc-runtime.py")
    from pdf_build_sources import stage_build_sources
    stage_build_sources(wheel_dir, recipe_root, Path(_rust_il.__file__))
    # The native Rust closure is independent of Python distribution metadata.
    babeldoc_dist = metadata.distribution("BabelDOC")
    sboms = [entry for entry in (babeldoc_dist.files or []) if "/sboms/" in str(entry).replace("\\", "/")]
    for entry in sboms:
        target = stage / "sboms" / Path(str(entry)).name
        target.parent.mkdir(exist_ok=True)
        shutil.copyfile(babeldoc_dist.locate_file(entry), target)
    prepare_package_metadata(stage)
    (stage / "THIRD_PARTY_LICENSES.txt").write_text(license_text(), encoding="utf-8")
    python_license = Path(sys.base_prefix) / "LICENSE_PYTHON.txt"
    if not python_license.is_file():
        raise RuntimeError(f"Python license file missing from build runtime: {python_license}")
    shutil.copyfile(python_license, stage / "PYTHON-LICENSE.txt")
    component = {
        "id": "babeldoc",
        "version": COMPONENT_VERSION,
        "platform": "win32",
        "arch": "x64",
        "protocolVersion": 1,
        "command": "babeldoc-sidecar.exe",
        "args": [],
        "modelDirs": {"babeldoc": "assets"},
    }
    (stage / "component.json").write_text(json.dumps(component, indent=2) + "\n", encoding="utf-8")

    assets_root = staged_assets
    (assets_root / "ASSET-MANIFEST.json").write_text(
        json.dumps({"babeldoc": COMPONENT_VERSION, "files": inventory}, indent=2) + "\n", encoding="utf-8",
    )
    (assets_root / "ASSET-SOURCES.md").write_text(
        "ASSET-MANIFEST.json lists package entries, sizes, SHA3-256 digests verified against "
        "BabelDOC 0.7.1 embedding_assets_metadata and reference URLs.\n\n"
        "Upstream declares 38 fonts and removes four unused entries during initialization. "
        "The package contains the 34 active fonts, 146 CMaps, one layout model and the "
        "o200k_base tokenizer.\n\n"
        "See licenses/ASSET-LICENSE-STATUS.md for the notices and 0.7.1 source revisions. "
        "Matching the upstream digests does not establish redistribution rights.\n",
        encoding="utf-8",
    )
    license_dir = assets_root / "licenses"
    shutil.copytree(
        license_source, license_dir,
        ignore=lambda _directory, names: [name for name in names if name.lower().endswith(".tmp") or name == "__pycache__"],
    )
    license_files = sorted(path.relative_to(assets_root).as_posix() for path in license_dir.rglob("*") if path.is_file())
    smoke_result = smoke(stage / "babeldoc-sidecar.exe", stage, assets_root)

    archive_name = f"babeldoc-{COMPONENT_VERSION}-win32-x64.tar.gz"
    archive = output / archive_name
    with tarfile.open(archive, "w:gz", compresslevel=1) as tar:
        for item in sorted(stage.iterdir()):
            tar.add(item, arcname=item.name)
    package = {"name": archive_name, "size": archive.stat().st_size, "sha256": sha256(archive)}
    assets_archive_name = f"babeldoc-assets-{COMPONENT_VERSION}-win32-x64.tar.gz"
    assets_archive = output / assets_archive_name
    with tarfile.open(assets_archive, "w:gz", compresslevel=1) as tar:
        tar.add(assets_root, arcname="assets")
    assets_package = {"name": assets_archive_name, "size": assets_archive.stat().st_size, "sha256": sha256(assets_archive)}
    manifest = {
        "schemaVersion": 1,
        "components": [{
            "id": "babeldoc", "version": COMPONENT_VERSION, "platform": "win32", "arch": "x64",
            "protocolVersion": 1, "package": package, "assets": assets_package,
        }],
    }
    (output / "components-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    evidence = {
        "runtime": {"python": sys.version.split()[0], "babeldoc": metadata.version("BabelDOC"),
                    "babeldocUpstream": babeldoc_const.__version__, "sourceBridge": 1,
                    "layoutFitPolicy": LAYOUT_FIT_POLICY, "underscoreLinePolicy": UNDERSCORE_LINE_POLICY,
                    "pymupdf": pymupdf.VersionBind, "pillow": Image.__version__, "pyinstaller": PyInstaller.__version__},
        "frozenRuntime": frozen_versions,
        "pyinstallerBuildReused": args.reuse_pyinstaller_build,
        "hyperscanDelvewheelBinaries": [str(path.relative_to(built)).replace("\\", "/")
                                        for path in bundled_hyperscan_libs],
        "component": component,
        "pythonLicense": "PYTHON-LICENSE.txt",
        "package": package,
        "smoke": smoke_result,
        "assets": assets_package,
        "modelAssetsIncluded": True,
        "assetManifest": "assets/ASSET-MANIFEST.json",
        "verifiedAssetCount": len(inventory),
        "assetLicenseFiles": license_files,
        "assetLicenseStatus": "assets/licenses/ASSET-LICENSE-STATUS.md",
    }
    (output / "build-evidence.json").write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")
    archive_dir.mkdir(parents=True, exist_ok=True)
    for path in (archive, assets_archive, output / "build-evidence.json", output / "components-manifest.json"):
        path.replace(archive_dir / path.name)
    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    main()
