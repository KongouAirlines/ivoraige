// Run on a Windows desktop with Explorer. No login item or global input.
// The monitor launches and closes its own tray, never an existing instance.
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../../src/app.mjs'
import { observeHostSummary } from '../../src/host-client.mjs'
import { readHostCandidate } from '../../src/host-domain.mjs'
import { shellKey } from '../../src/host-notification.mjs'
import { createHostTransport } from '../../src/host-transport.mjs'
import { acquireStoreLock } from '../../src/store-lock.mjs'
import { windowsNative } from '../../src/windows-native.mjs'

assert.equal(process.platform, 'win32')
const root = resolve(import.meta.dirname, '../..')
const probe = join(root, 'dist/test/windows-tray-probe.exe')
const tray = join(root, 'dist/tray/ivoraige-tray.exe')
const bridge = join(root, 'tray/bridge.mjs')
const bounded = async (work, label, timeout = 12_000) => {
  let timer
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), timeout)
    })])
  } finally { clearTimeout(timer) }
}

// A real publication and pipe, without automatic wake-ups. The test can
// distinguish the process handle firing from a normal notification.
async function publish(location, getSummary) {
  const { directory, record } = await readHostCandidate(location)
  const lease = await acquireStoreLock(location.store)
  const generation = randomUUID()
  const dataDomainRef = record.domainId
  const transport = createHostTransport({
    directory, dataDomainRef, generation, registrationId: record.registrationId, lifetime: 'resident',
    getState: () => ({ dataDomainRef, generation, lifetime: 'resident', storeOwnership: 'held',
      state: 'ready', acceptingBusiness: true }),
    handleControl: () => assert.fail('The tray must not submit an action when refreshing'),
    getSummary,
  })
  const close = async () => {
    try { await transport.cleanupDiscovery() }
    finally { try { await transport.close() } finally { lease.release() } }
  }
  try { await transport.start() }
  catch (error) { await close(); throw error }
  return { generation, close }
}

if (process.argv[2] === '--owner') {
  const owner = await publish({ store: process.argv[3], registryRoot: process.argv[4] }, () => {
    process.send('read')
    return { mcp: null, running: 0, queued: 0 }
  })
  try {
    process.send('ready')
    assert.equal((await once(process, 'message', { signal: AbortSignal.timeout(40_000) }))[0], 'retire')
  } finally { await owner.close() }
  process.send('retired')
  assert.equal((await once(process, 'message', { signal: AbortSignal.timeout(20_000) }))[0], 'exit')
  process.disconnect()
} else {
  const temporary = await mkdtemp(join(await realpath(tmpdir()), 'iv-resident-'))
  const data = join(temporary, 'data')
  const location = { store: join(data, 'store.sqlite'), registryRoot: join(temporary, 'registry') }
  const key = shellKey(data)
  const notify = () => windowsNative().signalTray(key)
  let child, exited, monitor, monitored, replacement, hold, closing = false
  try {
    await mkdir(data)
    const seed = await createApp(location)
    await seed.dispose()
    child = fork(import.meta.filename, ['--owner', location.store, location.registryRoot],
      { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    exited = once(child, 'exit')
    let requests = 0
    child.on('message', message => { if (message === 'read') requests++ })
    const message = async expected => assert.equal((await bounded(once(child, 'message'), 'Missing ' + expected))[0], expected)
    await message('ready')
    console.log('Test owner published')
    const initial = message('read')
    monitor = spawn(probe, ['--resident', tray, process.execPath, bridge, data, key], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: location.registryRoot },
    })
    monitored = once(monitor, 'exit')
    const lines = createInterface({ input: monitor.stdout })[Symbol.asyncIterator]()
    const read = async () => {
      const { value, done } = await bounded(lines.next(), 'Tray monitor timed out')
      assert.equal(done, false, 'Tray monitor closed before the expected report')
      return JSON.parse(value)
    }
    const [started] = await Promise.all([read().then(value => { console.log('Resident window', value); return value }), initial])
    console.log('Authenticated first read')
    assert.ok(started.ready && started.pid > 0)
    await delay(800)
    assert.equal(requests, 1, 'An idle tray polled the original owner')
    const refreshed = message('read')
    for (let i = 0; i < 64; ++i) assert.equal(notify(), true)
    await refreshed
    console.log('Read after 64 hints')
    await delay(900)
    assert.equal(requests, 2, 'A single burst should cause one authenticated refresh')

    // Retire without sending any event. Publish the replacement before
    // allowing the original process to exit. No timing race to take a lock.
    const retired = message('retired')
    child.send('retire')
    await retired
    console.log('Retired first publication')
    let reads = 0
    const observed = Promise.withResolvers()
    const pending = Promise.withResolvers()
    replacement = await publish(location, async () => {
      reads++
      observed.resolve()
      if (hold) { pending.resolve(); await hold.promise }
      return { mcp: null, running: 1, queued: 0 }
    })
    await delay(500)
    assert.equal(reads, 0, 'Replacement publication alone must not trigger polling')
    child.send('exit')
    assert.deepEqual(await bounded(exited, 'Old process stayed alive'), [0, null])
    await bounded(observed.promise, 'No authenticated refresh after original process exited')
    await delay(500)
    console.log('Observed replacement')
    assert.equal(reads, 1)
    hold = Promise.withResolvers()
    assert.equal(notify(), true)
    await bounded(pending.promise, 'No pending request')
    console.log('Cancel pending read')
    closing = true
    monitor.stdin.end('close\n')
    const result = await read()
    assert.deepEqual(await bounded(monitored, 'Monitor did not close'), [0, null])
    assert.equal(result.processes, 1)
    assert.equal(result.exitCode, 0)
    assert.ok(result.closeMs < 3500, 'Quit did not cancel the four-second pending read')
    hold.resolve()
    hold = undefined
    const state = await observeHostSummary(location)
    assert.equal(state.status, 'ready')
    assert.equal(state.generation, replacement.generation)
    assert.equal(notify(), false)
    console.log(JSON.stringify({ started, initialAndBurst: requests, pidRefresh: true, result,
      ownerSurvived: true }))
  } finally {
    hold?.resolve()
    try {
      if (monitor && !closing && monitor.exitCode === null) monitor.stdin.end('close\n')
      if (monitored) await bounded(monitored, 'Monitor cleanup failed', 15_000)
    } finally {
      try {
        if (child && child.exitCode === null && child.signalCode === null) child.kill()
        if (exited) await bounded(exited, 'Fixture owner cleanup failed')
      } finally {
        await replacement?.close()
        await rm(temporary, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  }
}
