// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { hostNativeFiles } from '../src/host-artifacts.mjs'
import { installedWindowsApp } from '../src/windows-installation.mjs'
import { launch, waitForWeb } from '../src/web-launch.mjs'

async function installation(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige 安装 05-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entries = { web: false, desktop: true, tray: false }
  const state = { product: 'ivoraige', format: 2, scope: 'machine', installId: randomUUID(), revision: randomUUID(),
    active: { id: '0.1.0-123456abcdef', version: '0.1.0', entries } }
  const app = join(root, 'versions', state.active.id, 'app')
  const receipt = join(root, 'maintenance', 'installation.json')
  const save = () => writeFile(receipt, JSON.stringify(state))
  await mkdir(dirname(receipt))
  await mkdir(join(app, 'dist/web'), { recursive: true })
  for (const name of ['index.html', 'app.js', 'app.css']) await writeFile(join(app, 'dist/web', name), 'fixture')
  return { root, app, state, save, entries, dataDir: join(root, '数据') }
}

test('a native process uses its matching snapshot and a fresh read detects a replaced revision', async t => {
  const { root, app, state, save } = await installation(t)
  const env = { IVORAIGE_INSTALL_ROOT: root, IVORAIGE_APP_ROOT: app, IVORAIGE_INSTALL_REVISION: state.revision,
    IVORAIGE_INSTALL_STATE: JSON.stringify(state) }
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key]
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
    process.env[key] = value
  }
  // No receipt on disk yet. A launch must not reread it.
  const selected = await installedWindowsApp(app)
  assert.equal(selected.desktop, join(app, 'dist/native/ivoraige-desktop.exe'))
  assert.equal(selected.runtime, join(dirname(app), 'runtime/node.exe'))
  assert.equal(selected.tray, null)
  assert.deepEqual(selected.entries, state.active.entries)
  await assert.rejects(installedWindowsApp(resolve('src')), { code: 'COMPONENT_MISSING' })
  await save()
  assert.deepEqual(await installedWindowsApp(app, { fresh: true }), selected)
  state.revision = randomUUID()
  await save()
  assert.deepEqual(await installedWindowsApp(app), selected)
  await assert.rejects(installedWindowsApp(app, { fresh: true }), { details: { reason: 'installation-changed' } })
  process.env.IVORAIGE_INSTALL_STATE = '{'
  await assert.rejects(installedWindowsApp(app), { details: { reason: 'installation-invalid' } })
})

test('a direct invocation rejects invalid identities, missing receipts and inactive version paths', async t => {
  const { root, app, state, save } = await installation(t)
  assert.equal(await installedWindowsApp(join(root, 'portable/app')), null)
  const read = () => installedWindowsApp(app)
  await assert.rejects(read(), { code: 'COMPONENT_MISSING' })
  for (const changes of [{ product: 'other' }, { format: 1 }, { installId: 'bad' }, { revision: 'bad' },
    { scope: 'all' }, { active: null }, { active: { ...state.active, version: '0.01.0' } },
    { active: { ...state.active, id: '0.1.0-123456ABCDEF' } },
    { active: { ...state.active, entries: { ...state.active.entries, desktop: 1 } } }]) {
    await writeFile(join(root, 'maintenance/installation.json'), JSON.stringify({ ...state, ...changes }))
    await assert.rejects(read(), { code: 'COMPONENT_MISSING' })
  }
  state.active.id = '0.1.0-123456abcdee'
  await save()
  await assert.rejects(read(), { details: { reason: 'installation-changed' } })
})

test('shared pages allow a desktop pairing but cannot open an unselected browser entry', async t => {
  const { app, dataDir, save } = await installation(t)
  await save()
  const browser = () => launch({ appRoot: app, dataDir, opener: () => assert.fail('unexpected browser') })
  await assert.rejects(browser(), { details: { reason: 'entry-not-selected', entry: 'web' } })
  let paired = false
  const running = await launch({ appRoot: app, dataDir, pairWindow: () => { paired = true } })
  try {
    assert.equal(paired, true)
    await assert.rejects(browser(), { code: 'COMPONENT_MISSING' })
  } finally { await running.close() }
})

test('waiting for a Web launch releases only the host started by that launch', async () => {
  let closed = 0
  const running = { whenClosed: Promise.resolve(), close: async () => { closed++ } }
  assert.equal(await waitForWeb({ ...running, reused: true }), 0)
  assert.equal(closed, 0)
  assert.equal(await waitForWeb(running), 0)
  assert.equal(closed, 1)
})

// Capture both synchronous CLI and detached GUI dispatch without running a native shell.
const intercept = [
  "import child from 'node:child_process'",
  "import { syncBuiltinESMExports } from 'node:module'",
  "import { EventEmitter } from 'node:events'",
  "child.spawnSync = (command, args) => { console.log(JSON.stringify({command,args})); return {status:0} }",
  "child.spawn = (command, args, {windowsHide,stdio,detached}) => {",
  "  const proc = new EventEmitter()",
  "  if (Array.isArray(stdio)) {",
  "    proc.stdout = new EventEmitter()",
  "    proc.stdout.destroy = () => {}",
  "    queueMicrotask(() => proc.stdout.emit('data', Buffer.from('window-ready\\n')))",
  "  }",
  "  proc.unref = () => console.log(JSON.stringify({command,args,windowsHide,stdio,detached}))",
  "  queueMicrotask(() => proc.emit('spawn'))",
  "  return proc",
  "}",
  "syncBuiltinESMExports()",
  "const [entry, ...args] = process.argv.slice(1)",
  "const run = entry === 'tray' ? (await import('./scripts/tray.mjs')).runTray : (await import('./scripts/desktop.mjs')).runDesktop",
  "try { process.exitCode = await run(args, { detached: entry === 'gui' }) }",
  "catch (error) { console.error(error.details?.reason ?? error.code); process.exitCode = 1 }",
].join('\n')

test('installed shell launchers resolve selected binaries and cannot be redirected by a CLI override', async t => {
  const { app, entries, dataDir, save } = await installation(t)
  for (const file of ['scripts/desktop.mjs', 'scripts/tray.mjs', 'scripts/shell-domain.mjs', 'src/host-notification.mjs',
    'src/web-assets.mjs', 'src/windows-installation.mjs', 'src/errors.mjs', 'src/data-directory.mjs',
    'src/windows-native.mjs', 'src/host-artifacts.mjs', ...hostNativeFiles()]) {
    await mkdir(dirname(join(app, file)), { recursive: true })
    await copyFile(resolve(file), join(app, file))
  }
  const desktop = join(app, 'dist/native/ivoraige-desktop.exe')
  const tray = join(app, 'dist/tray/ivoraige-tray.exe')
  for (const file of [desktop, tray]) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'stub')
  }
  const run = (entry, ...args) => spawnSync(process.execPath,
    ['--input-type=module', '-e', intercept, entry, '--data-dir', dataDir, ...args],
    { cwd: app, encoding: 'utf8', windowsHide: true, timeout: 15_000 })
  await save()
  assert.match(run('tray', '--binary', tray).stderr, /entry-not-selected/)
  assert.match(run('desktop', '--binary', tray).stderr, /INVALID_ARGUMENT/)
  entries.tray = true
  await save()
  assert.match(run('tray', '--web').stderr, /entry-not-selected/)
  assert.match(run('tray', '--desktop-binary', tray).stderr, /INVALID_ARGUMENT/)
  if (process.platform === 'win32') {
    assert.deepEqual(JSON.parse(run('desktop').stdout), { command: desktop, args: ['--data-dir', dataDir] })
    assert.deepEqual(JSON.parse(run('gui').stdout), { command: desktop, args: ['--data-dir', dataDir],
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const passive = JSON.parse(run('tray').stdout)
    assert.equal(passive.command, tray)
    assert.equal(passive.args[3], desktop)
    assert.equal(passive.args[5], 'run')
  }
  entries.desktop = false
  await save()
  assert.match(run('desktop', '--binary', desktop).stderr, /entry-not-selected/)
  assert.match(run('tray', '--desktop').stderr, /entry-not-selected/)
})
