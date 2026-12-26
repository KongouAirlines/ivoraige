import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { trayAction } from './bridge.mjs'

const dataDir = 'test-owner A 数据'
const desktop = 'separately-installed.exe'
const generation = '5cd6931a-d6ea-40f7-bce2-6897bcb0b7ad'
const later = '7dd847a0-595c-4f30-a145-35d5de4e8d54'
const operationId = '4d5058dc-cd12-496c-94af-f113b05e0bf2'
const absent = { status: 'absent' }
const state = (status = 'ready', current = generation) => ({ status, generation: current })
const accepted = { accepted: true, operationId, generation }
const input = (action) => ({ action, dataDir, desktop, generation })
const store = join(dataDir, 'store.sqlite')

function fixture(respond) {
  const calls = []
  const starts = []
  let clock = 0
  return {
    calls, starts, elapsed: () => clock,
    adapters: {
      canRestart: async () => false,
      observe: async args => { calls.push(args); return respond(args, calls.length) },
      stop: async args => { calls.push(args); return respond(args, calls.length) },
      start: async (...args) => { starts.push(args) },
      isFile: async () => true,
      pause: async (ms) => { clock += ms },
      now: () => clock,
    },
  }
}

test('status uses the selected store and distinguishes absent, starting, and unverifiable', async () => {
  for (const [reply, expected] of [
    [state(), `ready ${generation}`], [state('starting'), `starting ${generation}`],
    [absent, 'absent'], [{ status: 'temporary' }, 'temporary'], [{ status: 'unknown' }, 'unknown'],
    [state('ready', 'not-an-identifier'), 'unknown'], [state('other'), 'unknown'],
    [{ state: { state: 'ready', generation } }, 'unknown'],
  ]) {
    const fixtureState = fixture(() => reply)
    assert.equal(await trayAction(input('status'), fixtureState.adapters), expected)
    assert.deepEqual(fixtureState.calls, [{ store, timeoutMs: 5000 }])
    assert.equal(fixtureState.starts.length, 0)
  }
})

test('explicit start requests an owner without a renderer and never retries an unknown resident', async () => {
  const ready = fixture((_, n) => n === 1 ? absent : state())
  assert.equal(await trayAction(input('start'), ready.adapters), `ready ${generation}`)
  assert.equal(ready.starts.length, 1)
  assert.equal(ready.starts[0][0], process.execPath)
  assert.match(ready.starts[0][1][0], /src[\\/]launch\.mjs$/)
  assert.deepEqual(ready.starts[0][1].slice(1), ['--no-open', '--data-dir', dataDir])
  for (const [reply, expected] of [[{ status: 'unknown' }, 'unknown'],
    [state(), `ready ${generation}`], [state('draining'), `draining ${generation}`]]) {
    const skipped = fixture(() => reply)
    assert.equal(await trayAction(input('start'), skipped.adapters), expected)
    assert.equal(skipped.starts.length, 0)
  }
  const slow = fixture(() => absent)
  assert.equal(await trayAction(input('start'), slow.adapters), 'pending-start')
  assert.equal(slow.elapsed(), 12_000)
  assert.equal(slow.starts.length, 1)
})

test('a configured launch checks a stale endpoint once, never on refresh or repeated unknown reads', async () => {
  const f = fixture(() => ({ status: 'unknown' }))
  const checks = []
  f.adapters.canRestart = async options => { checks.push(options); return true }
  assert.equal(await trayAction(input('status'), f.adapters), 'unknown')
  assert.deepEqual(checks, [])
  assert.equal(await trayAction(input('start'), f.adapters), 'pending-start')
  assert.deepEqual(checks, [{ store }])
  assert.equal(f.starts.length, 1)
})

test('recovery requires a generation and never launches over a known owner', async () => {
  for (const reply of [absent, { status: 'temporary' }, state('starting', later), state('draining'), state()]) {
    const observed = fixture(() => reply)
    await trayAction(input('recover'), observed.adapters)
    assert.equal(observed.starts.length, 0)
  }
  const invalid = fixture(() => assert.fail('Missing generation'))
  assert.equal(await trayAction({ action: 'recover', dataDir }, invalid.adapters), 'unknown')
  assert.equal(invalid.starts.length, 0)
  const recovered = fixture((_, n) => n === 1 ? { status: 'unknown' } : state('ready', later))
  assert.equal(await trayAction(input('recover'), recovered.adapters), 'ready ' + later)
  assert.equal(recovered.starts.length, 1)
  assert.deepEqual(recovered.starts[0][1].slice(1), ['--no-open', '--data-dir', dataDir])
})

test('explicit start allows the real owner lock to arbitrate a stale temporary marker', async () => {
  const temporary = { status: 'temporary' }
  const stale = fixture((_, n) => n <= 2 ? temporary : state())
  assert.equal(await trayAction(input('start'), stale.adapters), `ready ${generation}`)
  assert.equal(stale.starts.length, 1)
  const live = fixture(() => temporary)
  live.adapters.start = async () => () => true
  assert.equal(await trayAction(input('start'), live.adapters), 'temporary')
})

test('first-run tray can observe and start without a precreated data directory', async () => {
  const first = fixture(() => first.starts.length ? state() : absent)
  assert.equal(await trayAction(input('status'), first.adapters), 'absent')
  assert.equal(first.calls.length, 1)
  assert.equal(await trayAction(input('start'), first.adapters), `ready ${generation}`)
  assert.equal(first.starts.length, 1)
  assert.deepEqual(first.calls, [{ store, timeoutMs: 5000 }, { store, timeoutMs: 5000 }, { store, timeoutMs: 2000 }])
})

test('a failed launch is not reported as an indefinitely pending startup', async () => {
  const failure = fixture(() => absent)
  failure.adapters.start = async () => () => true
  assert.equal(await trayAction(input('start'), failure.adapters), 'start-failed')
  assert.equal(failure.elapsed(), 400)
})

test('desktop actions do not open a browser or claim that a window is visible', async () => {
  for (const action of ['workbench', 'settings']) {
    const configured = fixture(() => assert.fail('Desktop should use the existing launcher'))
    assert.equal(await trayAction(input(action), configured.adapters), 'opening')
    assert.equal(configured.starts.length, 1)
    const [command, argv] = configured.starts[0]
    assert.equal(command, process.execPath)
    assert.match(argv[0], /scripts[\\/]desktop\.mjs$/)
    assert.deepEqual(argv.slice(1), ['--binary', desktop, ...(action === 'settings' ? ['--settings'] : []),
      '--data-dir', dataDir])

    const unavailable = fixture(() => assert.fail('No fallback launcher is available'))
    unavailable.adapters.isFile = async () => false
    assert.equal(await trayAction(input(action), unavailable.adapters), 'no-desktop')
    assert.equal(unavailable.starts.length, 0)
  }
})

test('stop guards generation and does not replay exit or equate a request with completion', async () => {
  const proof = { operationId, generation, processExited: true, ownerReleased: true,
    observation: 'stopped', cleanupOutcome: 'confirmed' }
  for (const [result, status] of [
    [accepted, 'unknown'],
    [{ ...accepted, exitObservation: proof }, 'stopped'],
    [{ ...accepted, exitObservation: { ...proof, cleanupOutcome: 'unknown' } }, 'stopped-unconfirmed'],
    [{ ...accepted, operationStatus: 'blocked', exitObservation: { ...proof, observation: 'unknown' } }, 'blocked'],
    [{ ...accepted, exitObservation: { ...proof, observation: 'unknown' } }, 'pending-stop'],
    [{ ...accepted, exitObservation: { ...proof, processExited: false } }, 'pending-stop'],
    [{ ...accepted, exitObservation: { ...proof, ownerReleased: false } }, 'pending-stop'],
    [{ ...accepted, exitObservation: { ...proof, processExited: 'false' } }, 'pending-stop'],
    [{ ...accepted, exitObservation: { ...proof, ownerReleased: 1 } }, 'pending-stop'],
    [{ ...accepted, exitObservation: { ...proof, generation: later } }, 'unknown'],
    [{ ...accepted, exitObservation: { ...proof, operationId: later } }, 'unknown'],
  ]) {
    const f = fixture(() => result)
    assert.equal(await trayAction(input('stop'), f.adapters), status)
    assert.deepEqual(f.calls, [{ store, expectedGeneration: generation, budgetMs: 15_000 }])
  }
  const stale = fixture(() => { throw Object.assign(new Error(), { details: { reason: 'stale-generation' } }) })
  assert.equal(await trayAction(input('stop'), stale.adapters), 'changed')
  assert.equal(stale.calls.length, 1)
  const unbound = fixture(() => assert.fail('Never submit an unbound stop'))
  assert.equal(await trayAction({ ...input('stop'), generation: '' }, unbound.adapters), 'unknown')
})

function mcpFixture({ generation: selected = generation, reply, snapshot = {}, enabled = true, state: overrides = {} } = {}) {
  const attempts = [], reads = [], disposed = []
  const owner = {
    generation: selected,
    attached: {
      state: { state: 'ready', acceptingBusiness: true, lifetime: 'resident', storeOwnership: 'held',
        generation: selected, ...overrides },
      ownerProcess: { pid: 123, nonce: operationId },
    },
    client: { async request(...args) { attempts.push(args); return reply?.() } },
    async dispose() { disposed.push(true) },
  }
  return {
    attempts, reads, disposed,
    adapters: {
      async attach(options) { assert.deepEqual(options, { store, timeoutMs: 5000 }); return owner },
      async summary(options) {
        reads.push(options)
        return { status: 'ready', generation, ownerPid: 123, running: 2, queued: 3,
          mcp: { available: true, enabled, busy: false }, ...snapshot }
      },
      async start() { assert.fail('Entry control must never launch a host or window') },
    },
  }
}

test('MCP commands request one explicit value and confirm it after a lost reply', async () => {
  for (const enabled of [true, false]) {
    const f = mcpFixture({ enabled, reply() { throw new Error('Reply lost') } })
    assert.equal(await trayAction(input(enabled ? 'mcp-on' : 'mcp-off'), f.adapters),
      `ready ${generation} ${Number(enabled)} 2 3 123`)
    assert.deepEqual(f.attempts, [['shellMcp', { enabled }, { timeoutMs: 5000 }]])
    assert.deepEqual(f.reads, [{ store, timeoutMs: 5000 }])
    assert.deepEqual(f.disposed, [true])
  }
})

test('MCP readback must match the generation, PID and idle entry without retrying a write', async () => {
  for (const [snapshot, expected] of [
    [{ generation: later }, 'changed'],
    [{ ownerPid: 456 }, 'unknown'],
    [{ status: 'draining' }, 'unknown'],
    [{ generation: undefined }, 'unknown'],
    [{ mcp: null }, 'mcp-failed'],
    [{ mcp: { enabled: false, busy: false, available: true } }, 'mcp-failed'],
    [{ mcp: { enabled: true, busy: true, available: true } }, 'mcp-failed'],
    [{ mcp: { enabled: true, busy: false, available: false } }, 'mcp-failed'],
  ]) {
    const f = mcpFixture({ snapshot })
    assert.equal(await trayAction(input('mcp-on'), f.adapters), expected)
    assert.equal(f.attempts.length, 1)
    assert.equal(f.reads.length, 1)
    assert.deepEqual(f.disposed, [true])
  }
})

test('MCP controls require an attached ready resident of the selected generation', async () => {
  for (const [choice, expected] of [
    [{ generation: later }, 'changed'],
    [{ state: { state: 'stopping' } }, 'unknown'],
    [{ state: { acceptingBusiness: false } }, 'unknown'],
    [{ state: { lifetime: 'ephemeral' } }, 'unknown'],
    [{ state: { storeOwnership: 'released' } }, 'unknown'],
  ]) {
    const f = mcpFixture(choice)
    assert.equal(await trayAction(input('mcp-off'), f.adapters), expected)
    assert.deepEqual([f.attempts.length, f.reads.length, f.disposed.length], [0, 0, 1])
  }
  const stale = mcpFixture({ reply() { throw Object.assign(new Error(), { details: { reason: 'stale-generation' } }) } })
  assert.equal(await trayAction(input('mcp-on'), stale.adapters), 'changed')
  assert.deepEqual([stale.attempts.length, stale.reads.length, stale.disposed.length], [1, 0, 1])
  const unset = mcpFixture()
  assert.equal(await trayAction({ ...input('mcp-on'), generation: '' }, unset.adapters), 'unknown')
  assert.equal(unset.disposed.length, 0)
})

test('Web settings uses its own launch intent and missing Web assets cannot start a process', async () => {
  const { adapters, starts } = fixture(() => assert.fail('unexpected CLI'))
  assert.equal(await trayAction(input('web-settings'), adapters), 'opening-web')
  assert.deepEqual(starts[0][1].slice(1), ['--web-settings', '--data-dir', dataDir])
  adapters.isFile = async path => !path.endsWith('app.css')
  for (const action of ['web', 'web-settings', 'workbench', 'settings'])
    assert.equal(await trayAction(input(action), adapters), 'no-web')
  adapters.isFile = async () => false
  assert.equal(await trayAction(input('web'), adapters), 'no-web')
  assert.equal(starts.length, 1)
})

test('only the initial minimized launch requests a minimized desktop', async () => {
  const { adapters, starts } = fixture(() => assert.fail('unexpected observation'))
  for (const intent of ['workbench-minimized', 'workbench', 'settings']) {
    assert.equal(await trayAction(input(intent), adapters), 'opening')
  }
  assert.deepEqual(starts.map(([, args]) => args.includes('--minimized')), [true, false, false])
})

test('installed tray views distinguish activation, missing components, failure, timeout and refusal', async () => {
  const { installedView } = await import('./bridge.mjs')
  const entries = { desktop: true, tray: true, web: false }
  const calls = []
  const adapters = {
    installed: async () => ({ entries }),
    openDesktop: async args => { calls.push(args); return 0 },
    openWeb: async options => { calls.push(options); return 0 },
  }
  const run = action => installedView(action, dataDir, adapters)
  assert.equal(await run('web'), 'entry-removed')
  assert.deepEqual(calls, [])
  assert.equal(await run('workbench'), 'window-ready')
  assert.equal(await run('workbench-minimized'), 'window-ready')
  assert.equal(await run('settings'), 'window-ready')
  entries.web = true
  assert.equal(await run('web-settings'), 'opening-web')
  assert.deepEqual(calls, [['--data-dir', dataDir], ['--minimized', '--data-dir', dataDir],
    ['--settings', '--data-dir', dataDir], { dataDir, settingsOnly: true }])
  for (const reason of ['window-timeout', 'window-cancelled', 'webview-missing', 'host-permissions']) {
    adapters.openDesktop = async () => { throw Object.assign(new Error('failure'), { details: { reason } }) }
    assert.equal(await run('workbench'), reason)
  }
  adapters.openDesktop = async () => { throw Object.assign(new Error('missing'), { code: 'COMPONENT_MISSING' }) }
  assert.equal(await run('workbench'), 'repair-desktop')
  entries.tray = false
  assert.equal(await run('settings'), 'entry-removed')
  assert.equal(await run('web'), 'entry-removed')
  assert.equal(await run('stop'), null)
})
