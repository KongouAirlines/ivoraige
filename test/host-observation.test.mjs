import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp, startHost } from '../src/app.mjs'
import { attachHost, canRestartWindowsHost, exitAndObserve, observeHost, withDiscoveryDeadline } from '../src/host-client.mjs'
import { missingWindowsEndpoint } from '../src/host-transport.mjs'
import { hostRegistryDirectory, readHostCandidate } from '../src/host-domain.mjs'
import { acquireStoreLock } from '../src/store-lock.mjs'

const root = resolve(import.meta.dirname, '..')
const execute = promisify(execFile)

async function fixture(t) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'iv-observe-'))
  const store = join(directory, 'data', 'store.sqlite')
  const registryRoot = join(directory, 'registry')
  const env = { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: registryRoot }
  const children = new Set()
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, 'exit')
        child.kill('SIGKILL')
        await stopped
      }
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const cli = async (...args) => {
    const light = args[0] === 'state' || args[0] === 'observe'
    const { stdout } = await execute(process.execPath, [
      ...(light ? ['--import', './test/fixtures/host-observation-guard.mjs'] : []),
      'src/cli.mjs', 'host', ...args, '--store', store, '--json',
    ], { cwd: root, env, timeout: 30_000, windowsHide: true })
    return JSON.parse(stdout)
  }
  const launch = async () => {
    const child = spawn(process.execPath, ['src/launch.mjs', '--no-open', '--data-dir', dirname(store)],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child)
    let errors = ''
    child.stderr.on('data', b => { errors += b })
    const lines = createInterface({ input: child.stdout })
    const stopped = once(child, 'exit')
    const line = await Promise.race([once(lines, 'line', { signal: t.signal }).then(([value]) => value),
      stopped.then(() => { throw new Error('Owner exited before publication: ' + errors) })])
    assert.match(line, /^http:\/\/127\.0\.0\.1:/)
    return { child, stopped, url: line }
  }
  return { store, registryRoot, directory, cli, launch }
}

test('real launch and CLI observe one generation without DSH or SQLite and prove a complete exit',
  { timeout: 60_000 }, async t => {
    const f = await fixture(t)
    assert.deepEqual((await f.cli('observe')).observation, { status: 'absent' })
    const wrapper = await execute(process.execPath, ['--import', './test/fixtures/host-observation-guard.mjs',
      'src/launch.mjs', 'host', 'observe', '--store', f.store, '--json'],
    { cwd: root, env: { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: f.registryRoot }, timeout: 15_000, windowsHide: true })
    assert.deepEqual(JSON.parse(wrapper.stdout).observation, { status: 'absent' })
    assert.deepEqual(await readdir(f.directory), [])
    await mkdir(dirname(f.store))
    assert.deepEqual((await f.cli('observe')).observation, { status: 'absent' })
    assert.deepEqual(await readdir(dirname(f.store)), [])
    const owner = await f.launch()
    const { state } = await f.cli('state')
    assert.equal(state.storeOwnership, 'held')
    assert.deepEqual((await f.cli('observe')).observation, { status: 'ready', generation: state.generation })
    const receipt = await f.cli('exit', '--expected-generation', state.generation, '--wait')
    assert.equal(receipt.accepted, true)
    assert.deepEqual(receipt.exitObservation, { dataDomainRef: state.dataDomainRef, generation: state.generation,
      operationId: receipt.operationId, observation: 'stopped', ownerReleased: true, processExited: true,
      cleanupOutcome: 'confirmed' })
    assert.deepEqual(await owner.stopped, [0, null])
    // Only after real process exit, simulate an archived store without its coordination file.
    await rm(f.store + '.owner.sqlite')
    const before = await readdir(dirname(f.store))
    assert.deepEqual((await f.cli('observe')).observation, { status: 'absent' })
    assert.deepEqual(await readdir(dirname(f.store)), before)
  })

test('a crash leaves unknown discovery until explicit startup reclaims the lock and replaces the generation',
  { timeout: 60_000 }, async t => {
    const f = await fixture(t)
    const first = await f.launch()
    const active = await observeHost(f)
    assert.equal(active.status, 'ready')
    first.child.kill('SIGKILL')
    await first.stopped
    assert.deepEqual(await observeHost(f), { status: 'unknown' })
    const next = await f.launch()
    const observed = await observeHost(f)
    assert.equal(observed.status, 'ready')
    assert.notEqual(observed.generation, active.generation)
    await assert.rejects(exitAndObserve({ ...f, expectedGeneration: active.generation }),
      { details: { reason: 'stale-generation' } })
    assert.deepEqual(await observeHost(f), observed)
    const stopped = await exitAndObserve({ ...f, expectedGeneration: observed.generation })
    assert.equal(stopped.exitObservation.observation, 'stopped')
    assert.deepEqual(await next.stopped, [0, null])
  })

test('a Windows tray launch can reclaim a missing endpoint after restart without changing passive discovery',
  { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
    const f = await fixture(t)
    assert.equal(await canRestartWindowsHost(f), false)
    const first = await f.launch()
    const original = await observeHost(f)
    assert.equal(original.status, 'ready')
    assert.equal(await canRestartWindowsHost(f), false)
    first.child.kill('SIGKILL')
    await first.stopped
    const { directory, record } = await readHostCandidate(f)
    const confirm = await missingWindowsEndpoint(directory, record.domainId)
    const lease = await acquireStoreLock(f.store)
    try { assert.equal(await canRestartWindowsHost(f), false) }
    finally { lease.release() }
    assert.equal(await canRestartWindowsHost(f), true)
    assert.deepEqual(await observeHost(f), { status: 'unknown' })
    const bridge = action => execute(process.execPath, ['tray/bridge.mjs', action, dirname(f.store)],
      { cwd: root, env: { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: f.registryRoot },
        timeout: 30_000, windowsHide: true }).then(result => result.stdout.trim())
    assert.equal(await bridge('status'), 'unknown')
    const next = await bridge('start')
    const current = await observeHost(f)
    try {
      assert.equal(current.status, 'ready')
      assert.equal(next, 'ready ' + current.generation)
      assert.notEqual(current.generation, original.generation)
      assert.equal(await confirm(), false)
      assert.equal(await canRestartWindowsHost(f), false)
      assert.equal(await bridge('start'), next)
    } finally {
      if (current.status === 'ready') await exitAndObserve({ ...f, expectedGeneration: current.generation })
    }
  })

test('a live embedding process never becomes stopped on a cleanup receipt alone', async t => {
  const f = await fixture(t)
  await mkdir(dirname(f.store))
  const app = await startHost({ store: f.store, registryRoot: f.registryRoot })
  try {
    const result = await exitAndObserve({ ...f, timeoutMs: 1500 })
    assert.equal(result.exitObservation.cleanupOutcome, 'confirmed')
    assert.equal(result.exitObservation.observation, 'unknown')
    assert.equal(result.exitObservation.processExited, false)
    const lease = await acquireStoreLock(f.store)
    lease.release()
  } finally { await app.dispose() }
})

test('temporary CLI ownership, corrupt registration and cancellation never look absent', async t => {
  const f = await fixture(t)
  await mkdir(dirname(f.store))
  const app = await createApp({ store: f.store, registryRoot: f.registryRoot })
  try {
    assert.deepEqual(await observeHost(f), { status: 'temporary' })
    await assert.rejects(attachHost({ ...f, signal: AbortSignal.abort() }),
      { details: { reason: 'request-cancelled' } })
    await assert.rejects(acquireStoreLock(f.store), { code: 'CONFLICT' })
  } finally { await app.dispose() }
  const candidate = await readHostCandidate(f)
  const path = join(hostRegistryDirectory(f.registryRoot), 'domains.json')
  const contents = JSON.parse(await readFile(path, 'utf8'))
  contents.domains[0].registrationId = '00000000-1111-2222-3333-444444444444'
  await writeFile(path, JSON.stringify(contents))
  await assert.rejects(candidate.confirm(), { details: { reason: 'domain-registration-mismatch' } })
  await writeFile(path, '{')
  assert.deepEqual(await observeHost(f), { status: 'unknown' })
})

test('one discovery deadline cancels pending proof and cannot publish a late success', async () => {
  const gate = Promise.withResolvers()
  let signal
  await assert.rejects(withDiscoveryDeadline({ timeoutMs: 15 }, async active => {
    signal = active
    return gate.promise
  }), { details: { reason: 'owner-unreachable' } })
  assert.ok(signal.aborted)
  gate.resolve('ignored')
  await delay(0)
})

test('a live temporary writer stays exclusive and a crashed temporary marker does not block explicit restart', async t => {
  const f = await fixture(t)
  await mkdir(dirname(f.store))
  const options = { store: f.store, registryRoot: f.registryRoot }
  const writer = await createApp(options)
  try {
    await assert.rejects(startHost(options), { details: { reason: 'temporary-owner' } })
    await assert.rejects(acquireStoreLock(f.store), { code: 'CONFLICT' })
  } finally { await writer.dispose() }
  await execute(process.execPath, ['--input-type=module', '--eval', `
    import { createApp } from './src/app.mjs'
    await createApp(JSON.parse(process.argv[1]))
    process.exit(0)
  `, JSON.stringify(options)], { cwd: root, timeout: 30_000, windowsHide: true })
  assert.deepEqual(await observeHost(f), { status: 'temporary' })
  const replacement = await startHost(options)
  try {
    assert.equal(replacement.reused, false)
    assert.equal((await observeHost(f)).generation, replacement.generation)
  } finally { await replacement.dispose() }
})

test('a verified replacement can own the same store while the previous process finishes exiting',
  { timeout: 60_000 }, async t => {
    const f = await fixture(t)
    await mkdir(dirname(f.store))
    const options = { store: f.store, registryRoot: f.registryRoot }
    const child = spawn(process.execPath, ['--input-type=module', '--eval', `
      import { startHost } from './src/app.mjs'
      const app = await startHost(JSON.parse(process.argv[1]))
      process.stdout.write(app.generation + '\\n')
      await app.host.whenClosed
      process.stdout.write('released\\n')
      await new Promise(done => process.stdin.once('data', done))
      process.stdin.destroy()
    `, JSON.stringify(options)], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const lines = createInterface({ input: child.stdout })
    const exited = once(child, 'exit')
    const nextLine = () => Promise.race([once(lines, 'line', { signal: t.signal }).then(([line]) => line),
      exited.then(() => { throw new Error('Controlled owner disappeared early') })])
    let next
    try {
      const generation = await nextLine()
      const released = nextLine()
      const pending = exitAndObserve({ ...options, expectedGeneration: generation })
      await Promise.race([released.then(line => assert.equal(line, 'released')),
        pending.then(() => { throw new Error('Process exit reported before the process was released') })])
      next = await startHost(options)
      assert.notEqual(next.generation, generation)
      child.stdin.end('exit')
      assert.deepEqual(await exited, [0, null])
      const result = await pending
      assert.equal(result.generation, generation)
      assert.equal(result.exitObservation.cleanupOutcome, 'confirmed')
      assert.equal(result.exitObservation.observation, 'stopped')
      assert.deepEqual(await observeHost(options), { status: 'ready', generation: next.generation })
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await exited
      await next?.dispose()
    }
  })

test('an explicit restart can take ownership after a release probe briefly won the store lock',
  { timeout: 30_000 }, async t => {
    const f = await fixture(t)
    await mkdir(dirname(f.store))
    const options = { store: f.store, registryRoot: f.registryRoot }
    const previous = await startHost(options)
    await previous.dispose()
    const probe = await acquireStoreLock(f.store)
    // Release only after SQLite really refused the new opener, before any
    // transport is published. A release probe has no endpoint to attach to.
    const { DatabaseSync } = await import('node:sqlite')
    const execute = DatabaseSync.prototype.exec
    let blocked = false
    t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      try { return execute.call(this, sql) }
      catch (error) {
        if (!blocked && sql === 'BEGIN IMMEDIATE' && [5, 6].includes(error.errcode & 0xff)) {
          blocked = true
          probe.release()
        }
        throw error
      }
    })
    let next
    try {
      next = await startHost(options)
      assert.equal(blocked, true)
      assert.equal(next.reused, false)
      assert.notEqual(next.generation, previous.generation)
      assert.deepEqual(await observeHost(options), { status: 'ready', generation: next.generation })
    } finally { probe.release(); await next?.dispose() }
  })

test('a cancelled preflight cannot open the owner sidecar and a delayed timer cannot revive discovery', async t => {
  const f = await fixture(t)
  await mkdir(dirname(f.store))
  const stop = new AbortController()
  const pending = acquireStoreLock(f.store, { beforeAcquire: () => stop.signal.throwIfAborted() })
  stop.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(await readdir(dirname(f.store)), [])
  const now = performance.now()
  let skew = 0
  t.mock.method(performance, 'now', () => now + skew)
  await assert.rejects(withDiscoveryDeadline({ timeoutMs: 500 }, async () => {
    skew = 1000
    return 'late'
  }), { details: { reason: 'owner-unreachable' } })
})
