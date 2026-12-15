import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { shellDomain } from '../scripts/shell-domain.mjs'
import { shellKey, windowsShellPath } from '../src/host-notification.mjs'

const repository = resolve(import.meta.dirname, '..')
const capture = 'data:text/javascript,' + encodeURIComponent(`
  import childProcess from 'node:child_process'
  import { syncBuiltinESMExports } from 'node:module'
  childProcess.spawnSync = (command, args, options) => {
    const key = options.env?.IVORAIGE_DESKTOP_KEY
    console.log(JSON.stringify({ command, args, key }))
    return { status: 0 }
  }
  childProcess.spawn = () => { throw new Error('Unexpected asynchronous launch in the shell-domain fixture') }
  syncBuiltinESMExports()
`)

async function fixture(t) {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'ivoraige-shell-domain-'))
  assert.equal(dirname(await realpath(root)), temp)
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

function launcher(name, cwd, args) {
  return spawnSync(process.execPath, ['--import', capture, join(repository, 'scripts', name), ...args], {
    cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true,
    env: { ...process.env, IVORAIGE_DATA_DIR: join(cwd, 'default'), IVORAIGE_DESKTOP_KEY: 'inherited' },
  })
}

test('shell-domain resolution leaves a missing directory tree absent', async t => {
  const root = await fixture(t)
  await assert.rejects(shellDomain(''), /Select a data directory/)
  const dataDir = join(root, 'missing', 'nested')
  assert.deepEqual(await shellDomain(dataDir), { dataDir, key: shellKey(dataDir) })
  assert.deepEqual(await readdir(root), [])
})

test('shell-domain aliases share the canonical key and separate directories have different keys', async t => {
  const root = await fixture(t)
  const first = join(root, 'First')
  const second = join(root, 'Second')
  const alias = join(root, 'Alias')
  await Promise.all([mkdir(first), mkdir(second)])
  await symlink(first, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const dataDir = await realpath(first)
  assert.deepEqual(await shellDomain(alias), { dataDir, key: shellKey(dataDir) })
  assert.deepEqual(await shellDomain(join(alias, 'missing')), await shellDomain(join(dataDir, 'missing')))
  assert.notEqual((await shellDomain(second)).key, shellKey(dataDir))
  if (process.platform === 'win32') {
    const variant = join(root, 'first')
    const equivalent = await realpath(variant).catch(() => undefined)
    if (equivalent === dataDir) assert.deepEqual(await shellDomain(variant), await shellDomain(first))
  }
  assert.deepEqual(await readdir(first), [])
  assert.deepEqual(await readdir(second), [])
})

test('Windows session hints preserve case-sensitive siblings under otherwise insensitive parents', () => {
  const path = name => windowsShellPath(name, parent => {
    if (parent === 'C:\\') return false
    if (parent === 'C:\\Users') return true
    if (parent === 'C:\\Users\\First') return false
    return undefined
  })
  assert.equal(path('C:\\Users\\First\\DATA'), 'c:\\users\\First\\data')
  assert.equal(path('C:\\Users\\Second\\DATA'), 'c:\\users\\Second\\DATA')
  assert.notEqual(path('C:\\Users\\Mixed'), path('C:\\Users\\mixed'))
})

test('a tray opened before creation keeps the owner wake-up key for the same directory',
  { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t)
  const selected = join(root, 'Data', 'Directory')
  const created = join(root, 'data', 'directory')
  const tray = await shellDomain(selected)
  assert.deepEqual(await readdir(root), [])
  await mkdir(created, { recursive: true })
  const owner = await shellDomain(created)
  if (await realpath(selected).catch(() => undefined) === owner.dataDir) {
    assert.equal(tray.key, owner.key)
    assert.equal((await shellDomain(selected, tray.key)).key, owner.key)
  } else {
    await mkdir(selected, { recursive: true })
    assert.notEqual((await shellDomain(selected)).key, owner.key)
  }
})

test('desktop launcher normalizes native arguments for a binary and Cargo', async t => {
  const root = await fixture(t)
  const binary = join(root, 'fixture-desktop.exe')
  const explicit = join(root, 'selected')
  for (const args of [
    ['--data-dir', 'selected', '--settings', '--binary', binary],
    ['--binary', binary, '--settings', '--data-dir', 'selected'],
  ]) {
    const fromBinary = launcher('desktop.mjs', root, args)
    assert.equal(fromBinary.status, 0, fromBinary.stderr)
    assert.deepEqual(JSON.parse(fromBinary.stdout),
      { command: binary, args: ['--settings', '--data-dir', explicit], key: shellKey(explicit) })
  }
  const fallback = join(root, 'default')
  const fromCargo = launcher('desktop.mjs', root, ['--settings'])
  assert.equal(fromCargo.status, 0, fromCargo.stderr)
  assert.deepEqual(JSON.parse(fromCargo.stdout), {
    command: 'cargo',
    args: ['run', '--locked', '--manifest-path', join(repository, 'desktop/Cargo.toml'), '--', '--settings', '--data-dir', fallback],
    key: shellKey(fallback),
  })
  for (const args of [
    ['--unknown'], ['--settings', '--settings'], ['--data-dir'], ['--data-dir', '--settings'],
    ['--data-dir', 'first', '--data-dir', 'second'], ['--binary'], ['--binary', '--settings'],
    ['--binary', 'first', '--binary', 'second'],
  ]) {
    const result = launcher('desktop.mjs', root, args)
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, /Usage:|--binary requires the path/)
    assert.equal(result.stdout, '')
  }
  assert.deepEqual(await readdir(root), [])
})

test('tray smoke forwards the same canonical directory and prompt key', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t)
  const binary = join(root, 'fixture-tray.exe')
  const dataDir = join(root, 'selected')
  // A placeholder file and the imported spawn capture keep this test free of native windows.
  await writeFile(binary, '')
  const result = launcher('tray.mjs', root, ['--binary', binary, '--data-dir', 'selected', '--smoke'])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    command: await realpath(binary),
    args: [process.execPath, join(repository, 'tray/bridge.mjs'), dataDir, '', shellKey(dataDir), 'smoke'],
  })
  assert.deepEqual(await readdir(root), ['fixture-tray.exe'])
})
