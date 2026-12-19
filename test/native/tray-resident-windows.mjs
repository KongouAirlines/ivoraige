// Run on a Windows desktop with Explorer. No login item or global input.
// The monitor launches and closes its own tray, never an existing instance.
// Pass --stress 300 for opt-in authenticated refresh measurements.
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
  const args = process.argv.slice(2)
  let stress = 0
  if (args.length) {
    assert.ok(args.length === 2 && args[0] === '--stress' && /^\d+$/.test(args[1]),
      'Usage: tray-resident-windows.mjs [--stress <300 or more refreshes>]')
    stress = Number(args[1])
    assert.ok(Number.isSafeInteger(stress) && stress >= 300, 'Expected at least 300 stress refreshes')
  }
  const temporary = await mkdtemp(join(await realpath(tmpdir()), 'iv-resident-'))
  const data = join(temporary, 'data')
  const location = { store: join(data, 'store.sqlite'), registryRoot: join(temporary, 'registry') }
  const key = shellKey(data)
  const notify = () => windowsNative().signalTray(key)
  let child, exited, monitor, monitored, replacement, hold, closing = false
  let stressReport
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
    const probeArgs = ['--resident', tray, process.execPath, bridge, data, key, '--sample']
    monitor = spawn(probe, probeArgs, {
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
    const sampleResident = async () => {
      monitor.stdin.write('sample\n')
      const snapshot = await read()
      assert.equal(snapshot.processes, 1, 'A refresh started a child process')
      assert.equal(snapshot.activeProcesses, 1, 'The owned tray was no longer resident')
      assert.ok(snapshot.handles > 0 && snapshot.privateBytes > 0 && snapshot.elapsedMs > 0,
        'Required live process measurements are missing')
      assert.ok(snapshot.workingSetBytes >= 0 && snapshot.cpuMs >= 0, 'Missing process counters')
      return snapshot
    }
    const [started] = await Promise.all([read().then(value => { console.log('Resident window', value); return value }), initial])
    console.log('Authenticated first read')
    assert.ok(started.ready && started.pid > 0)
    await delay(800)
    // The observer runs outside the job. Capture process cost separately
    // from the host and record owner reads, not inferred OS wakeups.
    const before = await sampleResident()
    await delay(2000)
    const after = await sampleResident()
    assert.ok(after.elapsedMs > before.elapsedMs && after.cpuMs >= before.cpuMs)
    console.log(JSON.stringify({ idleTray: { before, after, extraOwnerReads: requests - 1 } }))
    assert.equal(requests, 1, 'An idle tray polled the original owner')
    const refreshed = message('read')
    for (let i = 0; i < 64; ++i) assert.equal(notify(), true)
    await refreshed
    console.log('Read after 64 hints')
    await delay(900)
    assert.equal(requests, 2, 'A single burst should cause one authenticated refresh')
    console.log(JSON.stringify({ trayAfterBurst: await sampleResident(), hints: 64, ownerReads: requests - 1 }))

    // Retire without sending any event. Publish the replacement before
    // allowing the original process to exit. No timing race to take a lock.
    const retired = message('retired')
    child.send('retire')
    await retired
    console.log('Retired first publication')
    let reads = 0
    let stressRead
    const observed = Promise.withResolvers()
    const pending = Promise.withResolvers()
    replacement = await publish(location, async () => {
      reads++
      observed.resolve()
      if (hold) { pending.resolve(); await hold.promise }
      else stressRead?.resolve(reads)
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
    if (stress) {
      const warmup = 5
      const samples = []
      const warmupStarted = performance.now()
      const refresh = async () => {
        const previous = reads
        stressRead = Promise.withResolvers()
        try {
          assert.equal(notify(), true)
          assert.equal(await bounded(stressRead.promise, 'Missing authenticated stress refresh'), previous + 1)
        } finally { stressRead = undefined }
      }
      const sample = async (completed, segmentStarted) => {
        // Take a late sample after the wire response can settle. The next
        // authenticated request also requires the preceding worker to finish.
        await delay(100)
        assert.equal(reads, 1 + warmup + completed, 'Unexpected authenticated refresh count')
        const snapshot = await sampleResident()
        const segmentElapsedMs = Math.round(performance.now() - segmentStarted)
        const row = { completed, segmentElapsedMs, ...snapshot }
        samples.push(row)
        console.log(JSON.stringify({ sample: row }))
      }
      for (let i = 0; i < warmup; ++i) await refresh()
      await sample(0, warmupStarted)
      const stressStarted = performance.now()
      let segmentStarted = stressStarted
      for (let completed = 1; completed <= stress; ++completed) {
        await refresh()
        if (completed % 50 === 0 || completed === stress) {
          await sample(completed, segmentStarted)
          segmentStarted = performance.now()
        }
      }
      stressReport = { warmup, authenticatedRefreshes: stress,
        stressElapsedMs: Math.round(performance.now() - stressStarted), samples }
    }
    hold = Promise.withResolvers()
    assert.equal(notify(), true)
    await bounded(pending.promise, 'No pending request')
    if (stress) assert.equal(reads, 2 + stressReport.warmup + stress, 'Unexpected read before cancellation')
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
    if (stress) {
      assert.equal(result.activeProcesses, 0)
      Object.assign(stressReport, { started, result, oldOwnerExited: true, monitorExited: true,
        notificationRemoved: true, ownerSurvived: true })
    }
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
  if (stressReport) {
    const directory = join(root, 'evaluation/runs/tray-resident-stress-0.1.x')
    await mkdir(directory, { recursive: true })
    const evidence = join(await mkdtemp(join(directory, 'run-')), 'report.json')
    await writeFile(evidence, JSON.stringify({ ...stressReport, testResourcesRemoved: true }, null, 2) + '\n')
    console.log(JSON.stringify({ stressEvidence: evidence, ...stressReport, testResourcesRemoved: true }))
  }
}
