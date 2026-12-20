// SPDX-License-Identifier: MIT
// Headless companion of tray-actions-windows.mjs. No Shell icon or window.
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { acquireStoreLock } from '../../src/store-lock.mjs'
import { launch } from '../../src/launch.mjs'
import { exitAndObserve, observeHostSummary } from '../../src/host-client.mjs'
import { readHostCandidate } from '../../src/host-domain.mjs'
import { trayAction } from '../../tray/bridge.mjs'
import { createCleanup } from '../fixtures/cleanup.mjs'

if (process.argv[2] === '--owner') {
  const owner = await launch({ dataDir: process.argv[3], open: false })
  assert.equal(owner.reused, false)
  process.send(owner.generation)
  await once(process, 'message', { signal: AbortSignal.timeout(45000) })
  // Keep the writer lock and pipe alive but do not answer any queries.
  const wait = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + 30000
  process.send('blocked')
  while (!existsSync(process.argv[4]) && Date.now() < deadline) Atomics.wait(wait, 0, 0, 50)
  process.exit(24)
}

test('only witnessed death permits explicit recovery of the same resident publication',
  { timeout: 100_000 }, async t => {
  const cleanup = createCleanup(t)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'iv-tray-recovery-'))
  cleanup(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const dataDir = join(root, 'data')
  const registryRoot = join(root, 'registry')
  const location = { store: join(dataDir, 'store.sqlite'), registryRoot }
  const release = join(root, 'exit')
  const env = { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: registryRoot }
  const child = fork(import.meta.filename, ['--owner', dataDir, release], { env, windowsHide: true })
  const exited = once(child, 'exit')
  const message = () => once(child, 'message', { signal: AbortSignal.timeout(30000) }).then(([value]) => value)
  cleanup(async () => {
    if (child.exitCode === null) {
      await writeFile(release, '')
      if (child.connected) child.send('stall', () => {})
      await exited
    }
    const state = await observeHostSummary(location)
    if (state.status === 'ready') {
      const result = await exitAndObserve({ ...location, expectedGeneration: state.generation, budgetMs: 15000 })
      assert.equal(result.exitObservation?.observation, 'stopped')
    }
  })
  const generation = await message()
  assert.equal((await observeHostSummary(location)).generation, generation)
  const watch = (bridge = resolve('tray/bridge.mjs')) => {
    const proc = spawn(resolve('dist/test/windows-tray-actions.exe'),
      [process.execPath, bridge, dataDir, 'watch', ''],
      { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
    const done = once(proc, 'exit')
    cleanup(async () => { proc.stdin.end(); assert.deepEqual(await done, [0, null]) })
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
    return async (command = 'refresh') => {
      proc.stdin.write(command + '\n')
      const row = await lines.next()
      assert.equal(row.done, false)
      return row.value
    }
  }
  const first = watch()
  const second = watch()
  // Exercise the native workbench decision with a recorder, never a real GUI.
  const recorder = join(root, 'record.mjs')
  await writeFile(recorder, "console.log(process.argv[2], process.argv[5])")
  const view = watch(recorder)
  assert.equal(await view(), 'ready open stop mcp')
  assert.equal(await first(), 'ready open stop mcp')
  assert.equal(await second(), 'ready open stop mcp')
  const blocked = message()
  child.send('stall')
  assert.equal(await blocked, 'blocked')
  assert.equal(await first(), 'unknown')
  assert.equal(child.exitCode, null)
  await writeFile(release, '')
  assert.deepEqual(await exited, [24, null])
  assert.equal(await first(), 'retired start open')
  assert.equal(await second(), 'retired start open')
  assert.equal(await view(), 'retired start open')
  assert.equal(await view('workbench'), 'workbench ' + generation)
  const cold = watch()
  assert.equal(await cold(), 'unknown check', 'A cold observer can request verification, never control the old owner')
  assert.equal((await observeHostSummary(location)).status, 'unknown')
  const { directory } = await readHostCandidate(location)
  const file = join(directory, (await readdir(directory)).find(name => /^host-[a-f0-9]+\.json$/.test(name)))
  const publication = await readFile(file, 'utf8')
  // A different pipe in an otherwise valid record invalidates the proof.
  const other = JSON.parse(publication)
  other.address = other.address.slice(0, -1) + (other.address.endsWith('A') ? 'B' : 'A')
  try {
    await writeFile(file, JSON.stringify(other))
    assert.equal(await first('recover'), 'changed')
    assert.equal(await first(), 'unknown')
  } finally { await writeFile(file, publication) }
  assert.equal(await first(), 'retired start open')
  assert.equal((await observeHostSummary(location)).status, 'unknown')
  const lock = await acquireStoreLock(location.store)
  try {
    assert.equal(await cold('check'), 'unknown', 'A competing writer blocks a cold launch')
    assert.equal(await first('recover'), 'start-failed', 'Recovery must respect a competing writer')
    assert.equal((await observeHostSummary(location)).status, 'unknown')
  } finally { lock.release() }
  const started = await first('recover')
  const fresh = await observeHostSummary(location)
  assert.equal(fresh.status, 'ready')
  assert.equal(started, 'ready ' + fresh.generation)
  assert.notEqual(fresh.generation, generation)
  assert.equal(await cold('check'), started, 'A stale menu must reuse a replacement that is already ready')
  assert.equal(await cold(), 'ready open stop mcp')
  assert.equal(await view('workbench'), 'changed')
  assert.equal(await second('recover'), 'changed', 'A menu opened on the dead generation must recheck')
  assert.equal(await second(), 'ready open stop mcp')
  assert.equal(await trayAction({ action: 'stop', dataDir, generation }, {
    stop: options => exitAndObserve({ ...options, registryRoot }),
  }), 'changed')
  assert.equal((await observeHostSummary(location)).generation, fresh.generation)
})
