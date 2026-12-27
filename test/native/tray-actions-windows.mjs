// SPDX-License-Identifier: MIT
// No global input. The test-only console fixture uses the production C++ tray
// functions and a real, isolated resident selected by the packaged launcher.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { startWithFeedback } from '../../scripts/shell-domain.mjs'
import { exitAndObserve, observeHostSummary } from '../../src/host-client.mjs'
import { createCleanup } from '../fixtures/cleanup.mjs'

assert.equal(process.platform, 'win32')
const root = resolve(import.meta.dirname, '../..')
const application = resolve(process.argv[2] ?? root)
const runtime = resolve(process.argv[3] ?? process.execPath)
const probe = resolve(process.argv[4] ?? join(root, 'dist/test/windows-tray-actions.exe'))
const execute = promisify(execFile)
if (!process.argv[2]) {
  execFileSync(process.execPath, ['scripts/build-windows-host.mjs', '--tray-actions-test'],
    { cwd: root, windowsHide: true, stdio: 'inherit' })
  await import('./tray-recovery-windows.mjs')
}

test('login shortcuts respect the installation and data directory without touching Startup', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'tray login 测试-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const link = join(home, 'ivoraige.lnk'), target = join(home, 'ivoraige.exe')
  await copyFile(probe, target)
  const check = mode => execute(probe, [target, link, home, 'login-link', mode],
    { windowsHide: true, timeout: 10000 })
  await check('owned')
  assert.deepEqual(await readdir(home), ['ivoraige.exe'])
  await writeFile(link, 'user file')
  await check('foreign')
  assert.equal(await readFile(link, 'utf8'), 'user file')
})

test('installed tray opens only the fixed maintenance wizard with the recorded scope', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'tray maintenance 安装-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const id = '0.1.0-0123456789ab'
  const active = { id, version: '0.1.0', entries: { desktop: false, web: false, tray: true } }
  const bridge = join(home, 'versions', id, 'app/tray/bridge.mjs')
  const installId = randomUUID()
  const request = (scope, expected) => execFileSync(probe, [
    join(home, 'ivoraige.exe'), bridge, home, 'maintenance', expected,
  ], {
    cwd: home, windowsHide: true, timeout: 10000,
    input: JSON.stringify({ product: 'ivoraige', format: 2, scope, active, installId, revision: randomUUID() }),
  })
  // Neither a same-named file in the working directory nor a blank EXE is acceptable.
  await copyFile(probe, join(home, 'ivoraige-setup.exe'))
  request('user', 'missing')
  const folder = join(home, 'maintenance')
  const wizard = join(folder, 'ivoraige-setup.exe')
  await mkdir(folder)
  await writeFile(wizard, '')
  request('machine', 'missing')
  await copyFile(probe, wizard)
  request('user', 'user')
  request('machine', 'machine')
  request('machine /OTHER', 'invalid')
})

test('installed tray registration reply reaches the detached GUI caller over its private pipe', async () => {
  const result = await startWithFeedback(probe, ['', '', '', 'acknowledge', ''],
    { cwd: tmpdir(), env: process.env, tray: true, timeout: 5000 })
  assert.equal(result, 'tray-ready')
})

test('installed tray separates shared pages from selected entries and switches only its own installation', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'tray 安装 入口-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const id = randomUUID()
  const first = '0.1.0-0123456789ab'
  const second = '0.1.1-fedcba987654'
  const app = slot => join(home, 'versions', slot, 'app')
  for (const slot of [first, second]) {
    const web = join(app(slot), 'dist/web')
    const desktop = join(app(slot), 'dist/native')
    await mkdir(web, { recursive: true })
    await mkdir(desktop)
    for (const name of ['app.js', 'app.css', 'index.html']) await writeFile(join(web, name), 'page')
    await writeFile(join(desktop, 'ivoraige-desktop.exe'), slot === first ? 'file' : '')
  }
  const input = []
  const expected = []
  function change(slot, flags, result, installId = id, scope = 'user') {
    const revision = randomUUID()
    const entries = { web: false, desktop: false, tray: true, ...flags }
    input.push(JSON.stringify({
      product: 'ivoraige', format: 2, scope, revision, installId,
      active: { version: slot.split('-')[0], id: slot, entries },
    }))
    expected.push(result ? [revision, slot, result].join(' ') : 'rejected')
  }
  change(first, {}, 'basic')
  change(first, { desktop: true }, 'desktop')
  change(first, { web: true }, 'web')
  change(first, { desktop: true, web: true }, 'web desktop')
  change(second, { web: true }, null, randomUUID())
  change(second, { web: true }, null, id, 'machine')
  change(second, { desktop: true, web: true }, 'web repair-desktop')
  change('0.1.2-aaaaaaaaaaaa', { web: true }, 'repair-web')
  change(second, { tray: false }, null)
  const output = execFileSync(probe, [join(home, 'ivoraige.exe'), join(app(first), 'tray/bridge.mjs'),
    home, 'receipt', ''], { encoding: 'utf8', input: input.join('\n'), windowsHide: true, timeout: 10000 })
  assert.deepEqual(output.trim().split(/\r?\n/), expected)

  // Simulate a commit after the launcher read the old revision, before
  // the tray attached its change notification. No second commit follows.
  const launcher = join(home, 'ivoraige.exe')
  await mkdir(join(home, 'maintenance'))
  await copyFile(probe, launcher)
  execFileSync(launcher, [runtime, join(app(first), 'tray/bridge.mjs'), home,
    'before-watch', JSON.parse(input[1]).revision], {
    env: { ...process.env, IVORAIGE_TEST_CURRENT: input[1] },
    input: input[0], windowsHide: true, timeout: 10000,
  })
})

test('the native tray requires nonempty Web assets before offering a workbench', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'tray assets 测试-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const bridge = join(home, 'tray', 'bridge.mjs')
  const web = join(home, 'dist', 'web')
  await mkdir(web, { recursive: true })
  const view = async () => (await execute(probe, [runtime, bridge, home, 'assets', ''],
    { windowsHide: true, timeout: 10000 })).stdout.trim()
  assert.equal(await view(), 'tray')
  for (const name of ['index.html', 'app.js', 'app.css'])
    await copyFile(join(root, 'dist', 'web', name), join(web, name))
  assert.equal(await view(), 'web')
  for (const name of ['app.css', 'app.js', 'index.html']) {
    const path = join(web, name)
    await unlink(path)
    assert.equal(await view(), 'tray')
    await writeFile(path, '')
    assert.equal(await view(), 'tray')
    await copyFile(join(root, 'dist', 'web', name), path)
    assert.equal(await view(), 'web')
  }
})

test('native tray applies the displayed MCP choice once and confirms the selected owner exits',
  { timeout: 120_000 }, async t => {
  const cleanup = createCleanup(t)
  const home = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige tray controls 0.1.x-'))
  cleanup(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const directory = join(home, '新目录 with spaces')
  const location = { store: join(directory, 'store.sqlite'), registryRoot: join(home, 'registry') }
  const env = { ...process.env, IVORAIGE_APP_ROOT: application, IVORAIGE_HOST_REGISTRY_ROOT: location.registryRoot,
    IVORAIGE_DATA_DIR: join(home, 'not-selected'), LOCALAPPDATA: home, APPDATA: home,
    PATH: join(process.env.SystemRoot, 'System32') }
  delete env.NODE_OPTIONS
  const invoke = async (action, generation = '') => {
    // execFile can otherwise return the buffered output of a successful probe
    // only when its timeout closes pipes inherited by a detached descendant.
    const deadline = AbortSignal.timeout(42_000)
    const start = performance.now()
    const { stdout, stderr } = await execute(probe, [runtime, join(application, 'tray/bridge.mjs'),
      directory, action, generation], { env, cwd: home, windowsHide: true, timeout: 45_000 })
    assert.equal(deadline.aborted, false, 'The bridge or its descendants held the caller open')
    t.diagnostic(`${action} / ${stdout.trim().split(' ')[0]} / ${Math.round(performance.now() - start)} ms`)
    assert.equal(stderr, '')
    return stdout.trim()
  }
  cleanup(async () => {
    const current = await observeHostSummary(location)
    if (current.status === 'absent') return
    assert.ok(current.generation)
    const result = await exitAndObserve({ ...location, expectedGeneration: current.generation, budgetMs: 15_000 })
    assert.equal(result.exitObservation?.observation, 'stopped')
  })
  assert.equal(await invoke('mcp-on', randomUUID()), 'unavailable')
  assert.deepEqual(await readdir(home), [])
  const started = await invoke('start')
  const first = await observeHostSummary(location)
  assert.equal(first.status, 'ready')
  const { generation, ownerPid } = first
  assert.equal(started, 'ready ' + generation)
  assert.deepEqual(first.mcp, { available: true, busy: false, enabled: false })
  assert.equal(await invoke('mcp-on', randomUUID()), 'unavailable')
  assert.equal(await invoke('stop', randomUUID()), 'unavailable')
  assert.deepEqual(await observeHostSummary(location), first)
  for (const [action, enabled] of [['mcp-on', true], ['mcp-off', false]]) {
    assert.equal(await invoke(action, generation), `ready ${generation} ${Number(enabled)} 0 0 ${ownerPid}`)
    assert.equal(await invoke(action, generation), 'disabled')
    assert.deepEqual(await observeHostSummary(location), { ...first, mcp: { ...first.mcp, enabled } })
  }
  assert.equal(await invoke('stop', generation), 'stopped')
  assert.deepEqual(await observeHostSummary(location), { status: 'absent' })
  assert.equal((await readdir(home)).includes('not-selected'), false)
})
