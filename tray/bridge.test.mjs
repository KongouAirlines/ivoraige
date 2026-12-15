import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { trayAction } from './bridge.mjs'

const dataDir = 'test-owner A 数据'
const desktop = 'separately-installed.exe'
const generation = '5cd6931a-d6ea-40f7-bce2-6897bcb0b7ad'
const later = '7dd847a0-595c-4f30-a145-35d5de4e8d54'
const operationId = '4d5058dc-cd12-496c-94af-f113b05e0bf2'
const absent = error('owner-absent')
const envelope = (details) => ({ interfaceVersion: 'HostControl@1', ...details })
const state = (phase = 'ready', current = generation) => envelope({ state: { state: phase, generation: current, lifetime: 'resident' } })
const accepted = envelope({ accepted: true, operationId, generation })
const operation = (status = 'pending') => envelope({ operation: { operationId, generation, status } })
const input = (action) => ({ action, dataDir, desktop, generation })
const statusArgs = ['host', 'state', '--store', join(dataDir, 'store.sqlite'), '--json']

function error(reason) { return { error: { details: { reason } } } }

function fixture(respond) {
  const calls = []
  const starts = []
  let clock = 0
  return {
    calls, starts, elapsed: () => clock,
    adapters: {
      call: async (args) => { calls.push(args); return respond(args, calls.length) },
      start: async (...args) => { starts.push(args) },
      isFile: async () => true,
      isMissing: async () => false,
      pause: async (ms) => { clock += ms },
      now: () => clock,
    },
  }
}

test('status uses the selected store and distinguishes absent, starting, and unverifiable', async () => {
  for (const [reply, expected] of [
    [state(), `ready ${generation}`], [state('starting'), `starting ${generation}`],
    [absent, 'absent'], [error('owner-unreachable'), 'unknown'],
    [state('ready', 'not-an-identifier'), 'unknown'], [state('other'), 'unknown'],
    [{ state: { state: 'ready', generation } }, 'unknown'],
  ]) {
    const fixtureState = fixture(() => reply)
    assert.equal(await trayAction(input('status'), fixtureState.adapters), expected)
    assert.deepEqual(fixtureState.calls, [statusArgs])
    assert.equal(fixtureState.starts.length, 0)
  }
})

test('explicit start requests Owner without a renderer only when no owner is registered', async () => {
  const ready = fixture((_, n) => n === 1 ? absent : state())
  assert.equal(await trayAction(input('start'), ready.adapters), `ready ${generation}`)
  assert.equal(ready.starts.length, 1)
  assert.equal(ready.starts[0][0], process.execPath)
  assert.match(ready.starts[0][1][0], /src[\\/]launch\.mjs$/)
  assert.deepEqual(ready.starts[0][1].slice(1), ['--no-open', '--data-dir', dataDir])
  for (const [reply, expected] of [[error('owner-unreachable'), 'unknown'],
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

test('first-run tray can observe and start without a precreated data directory', async () => {
  const first = fixture(() => state())
  first.adapters.isMissing = async () => first.starts.length === 0
  assert.equal(await trayAction(input('status'), first.adapters), 'absent')
  assert.equal(first.calls.length, 0)
  assert.equal(await trayAction(input('start'), first.adapters), `ready ${generation}`)
  assert.equal(first.starts.length, 1)
  assert.deepEqual(first.calls, [statusArgs])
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
  const release = fixture(args => args[1] === 'exit' ? accepted : args[1] === 'operation' ? operation('completed') : absent)
  assert.equal(await trayAction(input('stop'), release.adapters), 'released')
  assert.deepEqual(release.calls, [
    ['host', 'exit', '--expected-generation', generation, '--budget-ms', '15000', '--store', statusArgs[3], '--json'],
    ['host', 'operation', operationId, '--expected-generation', generation, '--store', statusArgs[3], '--json'],
    statusArgs,
  ])
  const blocked = fixture(args => args[1] === 'exit' ? accepted : operation('blocked'))
  assert.equal(await trayAction(input('stop'), blocked.adapters), 'blocked')
  const unconfirmed = fixture(args => args[1] === 'exit' ? accepted :
    args[1] === 'operation' ? operation('completed') : state('stopping'))
  assert.equal(await trayAction(input('stop'), unconfirmed.adapters), 'pending-stop')
  assert.equal(unconfirmed.elapsed(), 18_000)
  assert.equal(unconfirmed.calls.filter(args => args[1] === 'exit').length, 1)
  for (const respond of [
    () => error('stale-generation'),
    args => args[1] === 'exit' ? accepted : args[1] === 'operation' ? operation() : state('ready', later),
  ]) {
    const stale = fixture(respond)
    assert.equal(await trayAction(input('stop'), stale.adapters), 'changed')
    assert.equal(stale.calls.filter(args => args[1] === 'exit').length, 1)
  }
  const unbound = fixture(() => assert.fail('Never submit an unbound stop'))
  assert.equal(await trayAction({ ...input('stop'), generation: '' }, unbound.adapters), 'unknown')
})

test('tray summary uses an existing owner only, and never changes its MCP state', async () => {
  const requests = []
  const { adapters, starts } = fixture(() => assert.fail('unexpected CLI'))
  let disposed = 0
  adapters.attach = async () => ({ generation, dispose: () => disposed++, client: {
    attached: state(),
    async request(action, params) {
      requests.push([action, params])
      return { generation, mcp: { available: true, busy: false, enabled: true }, running: 2, queued: 1 }
    },
  } })
  assert.equal(await trayAction(input('summary'), adapters), `ready ${generation} 1 2 1`)
  assert.deepEqual(requests, [['shellStatus', undefined]])
  assert.equal(await trayAction({ ...input('mcp-off'), generation: later }, adapters), 'changed')
  assert.equal(requests.length, 1)
  assert.equal(await trayAction(input('mcp-off'), adapters), `mcp-failed ${generation} 1 2 1`)
  assert.deepEqual(requests.slice(1), [['shellMcp', { enabled: false }], ['shellStatus', undefined]])
  assert.equal(disposed, 3)
  adapters.attach = async () => { throw error('temporary-owner').error }
  assert.equal(await trayAction(input('summary'), adapters), 'temporary')
  adapters.isMissing = async () => true
  assert.equal(await trayAction(input('summary'), adapters), 'absent')
  assert.equal(starts.length, 0)
})

test('Web settings uses its own launch intent and missing Web assets cannot start a process', async () => {
  const { adapters, starts } = fixture(() => assert.fail('unexpected CLI'))
  assert.equal(await trayAction(input('web-settings'), adapters), 'opening-web')
  assert.deepEqual(starts[0][1].slice(1), ['--web-settings', '--data-dir', dataDir])
  adapters.isFile = async () => false
  assert.equal(await trayAction(input('web'), adapters), 'no-web')
  assert.equal(starts.length, 1)
})

test('only verified resident state can drive an action, and the pipe never carries task details', async () => {
  const { adapters, starts } = fixture(() => assert.fail('unexpected CLI'))
  const calls = []
  let phase = 'draining'
  let summary = { generation, running: null, queued: 2 ** 32, document: 'private.txt', mcp: {} }
  adapters.attach = async () => ({ generation, dispose() {}, client: {
    attached: { ...state(phase), ownerProcess: { pid: 8123 } },
    async request(action) {
      calls.push(action)
      if (action === 'shellMcp') throw new Error('uncertain')
      return summary
    },
  } })
  assert.equal(await trayAction(input('mcp-on'), adapters), 'draining ' + generation)
  assert.deepEqual(calls, [])
  phase = 'ready'
  assert.equal(await trayAction(input('summary'), adapters), 'ready ' + generation + ' -1 -1 -1 8123')
  summary = { generation, running: 1, queued: 0, mcp: { available: true, enabled: false, busy: false } }
  assert.equal(await trayAction(input('mcp-on'), adapters), 'mcp-failed ' + generation + ' 0 1 0 8123')
  assert.deepEqual(calls, ['shellStatus', 'shellMcp', 'shellStatus'])
  summary.mcp.busy = true
  assert.equal(await trayAction(input('summary'), adapters), 'ready ' + generation + ' -3 1 0 8123')
  summary.mcp.available = false
  assert.equal(await trayAction(input('summary'), adapters), 'ready ' + generation + ' -2 1 0 8123')
  summary.generation = later
  assert.equal(await trayAction(input('summary'), adapters), 'changed')
  adapters.attach = async () => { throw error('owner-absent').error }
  assert.equal(await trayAction(input('summary'), adapters), 'absent')
  assert.deepEqual(starts, [])
})

test('a temporary or unverified owner cannot supply resident status or trigger a launch', async () => {
  for (const [lifetime, expected] of [['ephemeral', 'temporary'], [undefined, 'unknown']]) {
    const reply = state()
    reply.state.lifetime = lifetime
    const { adapters, starts } = fixture(() => reply)
    adapters.attach = async () => ({ generation, dispose() {}, client: {
      attached: reply, request() { assert.fail('unexpected command') },
    } })
    for (const action of ['status', 'start', 'summary', 'mcp-on']) {
      assert.equal(await trayAction(input(action), adapters), expected)
    }
    assert.deepEqual(starts, [])
  }
})
