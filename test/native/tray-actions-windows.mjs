// SPDX-License-Identifier: MIT
// No global input. The test-only console fixture uses the production C++ tray
// functions and a real, isolated resident selected by the packaged launcher.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { exitAndObserve, observeHostSummary } from '../../src/host-client.mjs'
import { createCleanup } from '../fixtures/cleanup.mjs'

assert.equal(process.platform, 'win32')
const root = resolve(import.meta.dirname, '../..')
const application = resolve(process.argv[2] ?? root)
const runtime = resolve(process.argv[3] ?? process.execPath)
const probe = join(root, 'dist/test/windows-tray-actions.exe')
const execute = promisify(execFile)
if (!process.argv[2]) {
  execFileSync(process.execPath, ['scripts/build-windows-host.mjs', '--tray-actions-test'],
    { cwd: root, windowsHide: true, stdio: 'inherit' })
  await import('./tray-recovery-windows.mjs')
}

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
