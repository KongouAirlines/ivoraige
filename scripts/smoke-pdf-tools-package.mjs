// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '..')
const source = join(repo, 'sidecars', 'pdf-tools')
const node = process.execPath
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const flags = ['--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--global=false']
const expected = ['LICENSE', 'README.md', 'package.json', 'requirements-bookmarks.txt', 'runner.py'].sort()
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// The package smoke is deliberately opt-in; the ordinary suite may skip
// missing optional Python tools. This smoke fails if the requested feature
// cannot actually run, rather than treating a dependency skip as success.
const help = 'Usage: node scripts/smoke-pdf-tools-package.mjs /absolute/path/to/python [--bookmarks-only]'
const [python, mode, ...extra] = process.argv.slice(2)
if (!python || resolve(python) !== python || (mode !== undefined && mode !== '--bookmarks-only') || extra.length)
  throw new Error(help)
const bookmarksOnly = mode === '--bookmarks-only'
const testArgs = ['--test', ...(bookmarksOnly ? ['--test-name-pattern=(editor-ready TOC|project PDF|invalid binary)'] : []),
  'test/pdf-tools.test.mjs']
const root = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige-pdf-tools-pack-'))
try {
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  assert.equal(manifest.private, true, 'the review archive is not publishable')
  for (const field of ['scripts', 'dependencies', 'optionalDependencies', 'peerDependencies', 'bin'])
    assert.ok(!Object.hasOwn(manifest, field), `runner must not declare ${field}`)
  const npmEnvironment = { ...process.env, npm_config_cache: join(root, 'cache') }
  const invoke = (args, cwd, env) => {
    // Windows npm.cmd is a fixed local npm entry point. No user path goes
    // into the shell: arguments are static flags and controlled relative names.
    return execFileSync(npm, args, {
      cwd, env, encoding: 'utf8', windowsHide: true, ...(process.platform === 'win32' ? { shell: true } : {}),
    })
  }
  await mkdir(join(root, 'second'))
  await mkdir(join(root, 'install'))
  // Use fixed relative path arguments on Windows and POSIX alike; the pack
  // target is controlled via cwd by copying the five allowlisted source files.
  for (const directory of [root, join(root, 'second')]) {
    const staging = join(directory, 'source')
    await mkdir(staging)
    await Promise.all(expected.map(name => copyFile(join(source, name), join(staging, name))))
  }
  const packHere = directory => {
    const [result] = JSON.parse(invoke(['pack', '--json', ...flags], join(directory, 'source'), npmEnvironment))
    assert.match(result.filename, /^ivoraige-pdf-tools-runner-\d+\.\d+\.\d+\.tgz$/u)
    assert.deepEqual(result.files.map(item => item.path).sort(), expected)
    return join(directory, 'source', result.filename)
  }
  const first = packHere(root)
  const second = packHere(join(root, 'second'))
  const checksum = sha256(await readFile(first))
  assert.equal(sha256(await readFile(second)), checksum, 'independent pack directories have identical archive bytes')

  const prefix = join(root, 'install')
  invoke(['install', ...flags, '../source/' + basename(first)], prefix, npmEnvironment)
  const installed = join(prefix, 'node_modules', ...manifest.name.split('/'))
  assert.deepEqual((await readdir(installed)).sort(), expected)
  for (const name of expected)
    assert.equal(sha256(await readFile(join(installed, name))), sha256(await readFile(join(source, name))))
  const runner = await realpath(join(installed, 'runner.py'))
  assert.notEqual(runner, join(source, 'runner.py'))
  // With --bookmarks-only the absolute Node/Python executables still work,
  // but OCR programs cannot resolve from PATH. This checks PDF bookmarks do
  // not accidentally depend on the OCR installation.
  const runtimeEnvironment = { ...process.env }
  if (bookmarksOnly) {
    for (const key of Object.keys(runtimeEnvironment)) if (key.toUpperCase() === 'PATH') delete runtimeEnvironment[key]
    runtimeEnvironment.PATH = join(root, 'empty-path')
    await mkdir(runtimeEnvironment.PATH)
  }
  execFileSync(node, testArgs, {
    cwd: repo, stdio: 'inherit', windowsHide: true, env: { ...runtimeEnvironment,
      PYTHONDONTWRITEBYTECODE: '1',
      IVORAIGE_PDF_TOOLS_TEST_PYTHON: python, IVORAIGE_PDF_TOOLS_TEST_RUNNER: runner,
      IVORAIGE_PDF_TOOLS_TEST_REQUIRE: bookmarksOnly ? 'bookmarks' : 'both',
    },
  })
  process.stdout.write(`Optional runner installed offline and activated from a fresh prefix. Archive SHA-256: ${checksum}\n`)
} finally {
  await rm(root, { force: true, recursive: true, maxRetries: 3, retryDelay: 100 })
}
