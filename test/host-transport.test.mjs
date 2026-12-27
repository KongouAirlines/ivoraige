import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { Duplex, PassThrough } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import Ajv2020 from 'ajv/dist/2020.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostTransport, connectHostTransport, dispatchHostAction, exchangeHostFrame,
  formatHostFailure, validateHostAttach, validateHostRequest } from '../src/host-transport.mjs'
import { KernelError } from '../src/errors.mjs'
import { runMcpOwnerStdio } from '../src/mcp.mjs'
import { hostSocketDirectory } from '../src/host-socket-directory.mjs'
import { assertPrivateDirectory, assertPrivateFile, createPrivateFile, ensurePrivateDirectory } from '../src/host-permissions.mjs'

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-host-'))
  const directory = join(root, 'control')
  try { await ensurePrivateDirectory(directory); return await fn(directory) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test('private file helpers reject permissive files and directories', async () => fixture(async directory => {
  const file = join(directory, 'secret')
  await createPrivateFile(file, 'test')
  await assertPrivateFile(file)
  assert.equal(await readFile(file, 'utf8'), 'test')
  if (process.platform !== 'win32') {
    const { chmod } = await import('node:fs/promises')
    await chmod(file, 0o644)
    await assert.rejects(assertPrivateFile(file), { code: 'PRECONDITION_FAILED' })
    await chmod(directory, 0o755)
    await assert.rejects(ensurePrivateDirectory(directory), { code: 'PRECONDITION_FAILED' })
  }
}))

test('control frames enforce version, exact fields, and budget before dispatch', () => {
  const frame = { interfaceVersion: 'HostControl@1', minor: 0, requestId: 'r1',
    action: 'drain', expectedGeneration: 'g1', params: { budgetMs: 15_000 } }
  assert.deepEqual(validateHostRequest(frame).params, { budgetMs: 15_000 })
  assert.throws(() => validateHostRequest({ ...frame, params: { budgetMs: 0 } }), { code: 'INVALID_ARGUMENT' })
  assert.throws(() => validateHostRequest({ ...frame, params: { budgetMs: 15_000, surprise: true } }),
    { code: 'INVALID_ARGUMENT' })
  assert.throws(() => validateHostRequest({ ...frame, minor: 1 }), { code: 'PRECONDITION_FAILED' })
  assert.throws(() => validateHostRequest({ ...frame, principal: 'owner' }), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual(validateHostRequest({ ...frame, action: 'business',
    params: { method: 'dynamicOperation', input: { approved: true } } }).params,
  { method: 'dynamicOperation', input: { approved: true } })
  assert.throws(() => validateHostRequest({ ...frame, action: 'business',
    params: { method: '__proto__', input: {} } }), { code: 'INVALID_ARGUMENT' })
})

test('OwnerIPC fixture requests match runtime validation and real error formatter matches schema', async () => {
  const base = new URL('../docs/requirements/0.1.x/', import.meta.url)
  const schema = JSON.parse(await readFile(new URL('schemas/host-control-v1.schema.json', base), 'utf8'))
  const { cases } = JSON.parse(await readFile(new URL('fixtures/host-control-v1.cases.json', base), 'utf8'))
  const ajv = new Ajv2020({ strict: false })
  ajv.addSchema(schema)
  const validFrame = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCFrame`)
  for (const fixture of cases.filter(item => item.definition === 'OwnerIPCRequest')) {
    const inspect = () => fixture.instance.action === 'attach'
      ? validateHostAttach(fixture.instance) : validateHostRequest(fixture.instance)
    if (fixture.valid) assert.doesNotThrow(inspect, fixture.id)
    else assert.throws(inspect, { code: 'INVALID_ARGUMENT' }, fixture.id)
  }
  const genericStart = cases.find(item => item.id === 'request-start').instance
  assert.throws(() => validateHostRequest(genericStart), { code: 'INVALID_ARGUMENT' })
  const ordinary = formatHostFailure(new KernelError('CONFLICT', 'Stale generation', { reason: 'stale-generation' }))
  const version = formatHostFailure(new KernelError('PRECONDITION_FAILED', 'Unsupported interface',
    { reason: 'interface-version-unsupported', supportedMinors: [0] }))
  for (const frame of [ordinary, version]) {
    assert.equal(validFrame(frame), true, JSON.stringify(validFrame.errors))
    assert.ok(frame.error.details.reason)
  }
  assert.deepEqual(version.error.details.supportedMinors, [0])
  const raw = formatHostFailure(Object.assign(new Error('private provider failure'),
    { details: { reason: 'private-value', supportedMinors: ['private-value'] } }))
  assert.deepEqual(raw.error.details, { reason: 'internal-error' })
  assert.equal(validFrame(raw), true)
  const frame = { interfaceVersion: 'HostControl@1', minor: 0, requestId: 'r',
    action: 'state', expectedGeneration: 'g', params: {}, capability: '' }
  assert.throws(() => validateHostRequest(frame), { details: { reason: 'invalid-request' } })
  const { expectedGeneration, ...attach } = frame
  assert.throws(() => validateHostAttach({ ...attach, action: 'attach',
    params: { dataDomainRef: 'd', requiredLifetime: 'resident' } }), { details: { reason: 'invalid-request' } })
})

test('socket-free exchange distinguishes an unbounded response, timeout and cancellation', async t => {
  const frame = { action: 'business' }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  function createSocket() {
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        setTimeout(() => this.push('{"ok":true,"result":{"done":true}}\n'), 5100)
        callback()
      },
    })
    queueMicrotask(() => socket.emit('connect'))
    return socket
  }
  const response = exchangeHostFrame('unused', frame, { createSocket })
  await new Promise(setImmediate) // Complete the handshake before advancing the response timer.
  t.mock.timers.tick(5100)
  assert.deepEqual(await response, { done: true })
  const timed = assert.rejects(exchangeHostFrame('unused', frame, { createSocket, timeoutMs: 1000 }),
    { code: 'CONFLICT', details: { reason: 'outcome-unknown' } })
  await new Promise(setImmediate)
  t.mock.timers.tick(1000)
  await timed
  const controller = new AbortController()
  let connecting
  const neverConnect = () => {
    connecting = new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback() } })
    return connecting
  }
  const pending = exchangeHostFrame('unused', frame, { createSocket: neverConnect, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { code: 'CONFLICT', details: { reason: 'request-cancelled' } })
  assert.equal(connecting.destroyed, true)
})

test('disconnect during state lookup prevents business dispatch but does not cancel accepted exit', async () => {
  const state = { dataDomainRef: 'd', generation: 'g', storeOwnership: 'held', acceptingBusiness: true }
  const frame = action => ({ interfaceVersion: 'HostControl@1', minor: 0, requestId: 'r',
    expectedGeneration: 'g', capability: 'synthetic-dispatch-test', action, params: action === 'business'
      ? { method: 'listDocuments', input: {} } : { budgetMs: 100 } })
  const socket = () => new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback() } })
  let releaseLookup, businessCalls = 0
  const lookup = new Promise(resolve => { releaseLookup = resolve })
  const businessSocket = socket()
  const pendingBusiness = dispatchHostAction(businessSocket, frame('business'), {
    dataDomainRef: 'd', generation: 'g', capability: 'synthetic-dispatch-test', getState: () => lookup,
    handleBusiness: () => { businessCalls++; return {} } })
  const closedBusiness = once(businessSocket, 'close')
  businessSocket.destroy()
  await closedBusiness
  releaseLookup(state)
  await pendingBusiness
  assert.equal(businessCalls, 0)
  let finishExit, exitCalls = 0
  const exitWork = new Promise(resolve => { finishExit = resolve })
  const exitSocket = socket()
  const pendingExit = dispatchHostAction(exitSocket, frame('exit'), {
    dataDomainRef: 'd', generation: 'g', capability: 'synthetic-dispatch-test', getState: () => state,
    handleControl: async () => { exitCalls++; await exitWork; return { exited: true } } })
  await Promise.resolve()
  assert.equal(exitCalls, 1)
  const closedExit = once(exitSocket, 'close')
  exitSocket.destroy()
  await closedExit
  finishExit()
  await pendingExit
  assert.equal(exitCalls, 1)
})

test('protected transport handshakes generation and rejects stale/unknown actions', async t => fixture(async directory => {
  const state = { dataDomainRef: 'domain-a', generation: 'generation-a', lifetime: 'resident',
    state: 'ready', storeOwnership: 'held', acceptingBusiness: true }
  const calls = []
  const host = createHostTransport({ directory, dataDomainRef: state.dataDomainRef,
    generation: state.generation, lifetime: 'resident', getState: () => state,
    handleControl: async (action, params) => { calls.push([action, params]); return { action, params } },
    handleBusiness: async (method, input) => ({ method, input }) })
  try {
    try { await host.start() }
    catch (error) {
      if (!process.env.CI && (error.code === 'EPERM' || error.code === 'EACCES')) {
        t.skip('Local sandbox does not permit Unix socket listening'); return
      }
      throw error
    }
    const client = await connectHostTransport({ directory, dataDomainRef: 'domain-a' })
    assert.equal(client.attached.generation, 'generation-a')
    assert.equal(client.attached.state.storeOwnership, 'held')
    if (process.platform === 'win32') {
      // An older native Node client can still use HostControl framing, but
      // same-user OS access alone never bypasses the generation capability.
      const { createConnection } = await import('node:net')
      const { once } = await import('node:events')
      const raw = createConnection(host.record.address)
      try {
        await once(raw, 'connect')
        const response = new Promise((resolve, reject) => {
          let line = ''
          raw.on('data', chunk => { line += chunk.toString(); if (line.includes('\n')) resolve(line) })
          raw.once('error', reject)
          raw.once('end', () => reject(new Error('Owner closed before the authentication response')))
        })
        raw.write(`${JSON.stringify({ interfaceVersion: 'HostControl@1', minor: 0,
          requestId: 'no-capability', action: 'attach',
          params: { dataDomainRef: 'domain-a', requiredLifetime: 'resident' } })}\n`)
        assert.equal(JSON.parse(await response).error.code, 'UNAUTHORIZED')
      } finally { raw.destroy() }
    }
    assert.equal((await client.request('state')).action, 'state')
    assert.equal((await client.request('business', { method: 'listDocuments', input: {} })).method, 'listDocuments')
    await assert.rejects(client.request('drain', { budgetMs: 0 }), { code: 'INVALID_ARGUMENT' })
    assert.equal((await client.request('business', { method: 'doesNotExist', input: {} })).method, 'doesNotExist')
    await assert.rejects(client.request('forceExit', { operationId: 'op', challengeId: 'ch',
      acknowledgeUnknownOutcome: true }), { code: 'PRECONDITION_FAILED' })
    state.storeOwnership = 'released'
    await assert.rejects(client.request('ownerBootstrap'), { code: 'CONFLICT' })
    assert.equal((await client.request('state')).action, 'state')
  } finally { await host.cleanupDiscovery(); await host.close() }
}))

test('real attached MCP resource returns an 800 KiB base64 artifact across bounded owner frames',
  async t => fixture(async directory => {
    const state = { dataDomainRef: 'large-mcp', generation: 'large-generation',
      storeOwnership: 'held', acceptingBusiness: true }
    const artifact = Buffer.alloc(800 * 1024, 0xa5).toString('base64')
    const host = createHostTransport({ directory, ...state, lifetime: 'resident',
      getState: () => state, handleControl: () => ({}),
      handleBusiness: action => action === 'mcp.describe'
        ? { tools: [], resources: [{ name: 'artifact', template: 'ivoraige://artifact/{id}' }] }
        : { contents: [{ uri: 'ivoraige://artifact/one', blob: artifact, mimeType: 'application/octet-stream' }] } })
    try {
      try { await host.start() }
      catch (error) {
        if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code)) {
          t.skip('Local sandbox does not permit Unix socket listening'); return
        }
        throw error
      }
      const client = await connectHostTransport({ directory, dataDomainRef: state.dataDomainRef })
      const stdin = new PassThrough(), stdout = new PassThrough()
      let output = ''
      stdout.on('data', chunk => { output += chunk })
      const running = runMcpOwnerStdio(client, { stdin, stdout })
      const send = value => stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`)
      const until = async id => {
        for (let i = 0; i < 200; i++) {
          const frame = output.split('\n').filter(Boolean).map(line => JSON.parse(line))
            .find(message => message.id === id)
          if (frame) return frame
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error(`MCP response ${id} did not arrive`)
      }
      try {
        send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26',
          capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
        assert.ok((await until(1)).result)
        send({ method: 'notifications/initialized' })
        send({ id: 2, method: 'resources/read', params: { uri: 'ivoraige://artifact/one' } })
        assert.equal((await until(2)).result.contents[0].blob, artifact)
      } finally { stdin.end(); await running; stdout.destroy() }
    } finally { await host.cleanupDiscovery(); await host.close() }
  }))

test('ephemeral owner publishes only an in-process marker and refuses attach', async () => fixture(async directory => {
  const host = createHostTransport({ directory, dataDomainRef: 'domain-a', generation: 'generation-a',
    lifetime: 'ephemeral', getState: () => ({ storeOwnership: 'held' }) })
  try {
    assert.deepEqual(await host.start(), { dataDomainRef: 'domain-a', generation: 'generation-a',
      lifetime: 'ephemeral', address: null, kind: 'in-process' })
    await assert.rejects(connectHostTransport({ directory, dataDomainRef: 'domain-a' }),
      { code: 'CONFLICT', details: { reason: 'temporary-owner' } })
  } finally { await host.cleanupDiscovery(); await host.close() }
}))

test('shared temp fallback chooses a private random directory despite predictable-name occupation', async () => fixture(async directory => {
  if (process.platform === 'win32') return
  const root = await mkdtemp('/tmp/it-')
  try {
  const namespace = createHash('sha256').update(`${process.getuid()}:${directory}`).digest('hex').slice(0, 20)
  const occupied = join(root, `ivoraige-${namespace}`)
  await ensurePrivateDirectory(occupied)
  const selected = await hostSocketDirectory(directory, {
    runtimeDirectory: '', userTemporaryDirectory: '',
    homeDirectory: `${directory}/${'x'.repeat(120)}`, sharedTemporaryDirectory: root })
  try {
    assert.notEqual(selected, occupied)
    assert.match(selected, new RegExp(`^${await realpath(root)}/ivoraige-${namespace}-[A-Za-z0-9]{6}$`))
    await assertPrivateDirectory(selected)
  } finally { await rm(selected, { recursive: true, force: true }) }
  } finally { await rm(root, { recursive: true, force: true }) }
}))

test('socket directory prefers a validated user runtime or temp root, never a permissive one', async () => fixture(async directory => {
  if (process.platform === 'win32') return
  const root = await mkdtemp('/tmp/ir-')
  const settings = { runtimeDirectory: root, userTemporaryDirectory: root,
    homeDirectory: `${directory}/${'x'.repeat(120)}`, sharedTemporaryDirectory: '/tmp' }
  let selected, fallback
  try {
    selected = await hostSocketDirectory(directory, settings)
    if (process.platform === 'darwin') assert.equal(selected, root)
    else assert.ok(selected.startsWith(`${root}/`))
    await assertPrivateDirectory(selected)
    await chmod(root, 0o755)
    fallback = await hostSocketDirectory(directory, settings)
    assert.notEqual(fallback, selected)
    await assertPrivateDirectory(fallback)
  } finally {
    await chmod(root, 0o700)
    if (fallback) await rm(fallback, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
}))

test('slow business succeeds past handshake budget and disconnect cancels only business', async t => fixture(async directory => {
  const state = { dataDomainRef: 'domain-slow', generation: 'generation-slow',
    storeOwnership: 'held', acceptingBusiness: true }
  let signalReceived
  const cancelled = new Promise(resolve => { signalReceived = resolve })
  const host = createHostTransport({ directory, dataDomainRef: state.dataDomainRef,
    generation: state.generation, lifetime: 'resident', getState: () => state,
    handleControl: async () => ({ accepted: true }),
    handleBusiness: async (method, input, { signal }) => {
      if (method === 'slow') { await new Promise(resolve => setTimeout(resolve, 5100)); return { done: true } }
      if (method === 'cancel') {
        signalReceived(signal)
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        return { cancelled: true }
      }
      if (method === 'timeout') await new Promise(resolve => setTimeout(resolve, 200))
      return { done: true }
    } })
  try {
    try { await host.start() }
    catch (error) {
      if (!process.env.CI && (error.code === 'EPERM' || error.code === 'EACCES')) {
        t.skip('Local sandbox does not permit Unix socket listening'); return
      }
      throw error
    }
    const client = await connectHostTransport({ directory, dataDomainRef: state.dataDomainRef })
    assert.deepEqual(await client.request('business', { method: 'slow', input: {} }), { done: true })
    await assert.rejects(client.request('business', { method: 'timeout', input: {} }, { timeoutMs: 25 }),
      { code: 'CONFLICT', details: { reason: 'outcome-unknown' } })
    const controller = new AbortController()
    const pending = client.request('business', { method: 'cancel', input: {} }, { signal: controller.signal })
    const businessSignal = await cancelled
    controller.abort()
    await assert.rejects(pending, { code: 'CONFLICT', details: { reason: 'request-cancelled' } })
    await new Promise((resolve, reject) => {
      if (businessSignal.aborted) resolve()
      else {
        const timer = setTimeout(() => reject(new Error('Business handler did not receive disconnect')), 1000)
        businessSignal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      }
    })
  } finally { await host.cleanupDiscovery(); await host.close() }
}))

// Instrument the actual filesystem boundaries rather than relying on timing:
// every publication and each side of conditional cleanup must hold the same
// cross-process SQLite lease. The former read/check/unlink implementation
// allowed a new generation to replace the path after the read.
test('discovery publication and conditional cleanup share the registry lease', async () => fixture(async directory => {
  const dataDomainRef = 'domain-cleanup-race'
  const target = join(directory, `host-${createHash('sha256').update(dataDomainRef).digest('hex').slice(0, 24)}.json`)
  const lockPath = join(directory, 'domains.owner.sqlite')
  const original = { readFile: fs.promises.readFile, rename: fs.promises.rename, rm: fs.promises.rm }
  const boundaries = []
  function assertLocked(boundary) {
    const db = new DatabaseSync(lockPath, { timeout: 0 })
    try {
      assert.throws(() => db.exec('BEGIN IMMEDIATE'), error =>
        (error.errcode & 0xff) === 5 || (error.errcode & 0xff) === 6,
      `${boundary} must hold the publication/cleanup lease`)
      boundaries.push(boundary)
    } finally { db.close() }
  }
  fs.promises.rename = async (...args) => {
    if (args[1] === target) assertLocked('publish')
    return original.rename(...args)
  }
  fs.promises.readFile = async (...args) => {
    if (args[0] === target) assertLocked('read-before-delete')
    return original.readFile(...args)
  }
  fs.promises.rm = async (...args) => {
    if (args[0] === target) assertLocked('delete')
    return original.rm(...args)
  }
  syncBuiltinESMExports()
  const owner = generation => createHostTransport({ directory, dataDomainRef, generation,
    lifetime: 'ephemeral', getState: () => ({ storeOwnership: 'held' }) })
  const old = owner('generation-old'), next = owner('generation-next')
  try {
    await old.start()
    await old.cleanupDiscovery()
    await old.start() // Already-started owner does not republish after cleanup.
    await next.start()
    await old.cleanupDiscovery()
    const record = JSON.parse(await original.readFile(target, 'utf8'))
    assert.equal(record.generation, 'generation-next')
    await next.cleanupDiscovery()
    assert.deepEqual(boundaries, ['publish', 'read-before-delete', 'delete',
      'publish', 'read-before-delete', 'read-before-delete', 'delete'])
  } finally {
    Object.assign(fs.promises, original)
    syncBuiltinESMExports()
    await old.close()
    await next.close()
  }
}))


test('response write errors after a complete request are contained for the duplex lifetime', async () => {
  for (const size of [200_000, 900_000]) {
    const socket = new Duplex({ read() {}, write(_chunk, _encoding, callback) {
      queueMicrotask(() => callback(Object.assign(new Error('peer disconnected'), { code: 'EPIPE' })))
    } })
    const closed = new Promise(resolve => socket.once('close', resolve))
    await dispatchHostAction(socket, { interfaceVersion: 'HostControl@1', minor: 0,
      requestId: 'large', expectedGeneration: 'g', capability: 'test-capability', action: 'business',
      params: { method: 'export', input: {} } }, {
      dataDomainRef: 'd', generation: 'g', capability: 'test-capability',
      getState: () => ({ dataDomainRef: 'd', generation: 'g', storeOwnership: 'held', acceptingBusiness: true }),
      handleBusiness: () => 'x'.repeat(size),
    })
    await closed
    assert.equal(socket.destroyed, true)
  }
})

test('exit reaches the coordinator after release or uncertain ownership, other mutations do not', async () => {
  for (const storeOwnership of ['released', 'unknown']) {
    const calls = [], frames = []
    const makeSocket = () => new Duplex({ read() {}, write(chunk, _encoding, callback) {
      frames.push(JSON.parse(chunk.toString())); callback()
    } })
    const context = { dataDomainRef: 'd', generation: 'g', capability: 'test-capability',
      getState: () => ({ dataDomainRef: 'd', generation: 'g', storeOwnership, acceptingBusiness: false }),
      handleControl: action => { calls.push(action); return { accepted: true } } }
    for (const action of ['exit', 'drain', 'ownerBootstrap', 'transportInfo']) {
      const socket = makeSocket()
      await dispatchHostAction(socket, { interfaceVersion: 'HostControl@1', minor: 0,
        requestId: 'r', expectedGeneration: 'g', capability: 'test-capability', action,
        params: ['exit', 'drain'].includes(action) ? { budgetMs: 100 } : {} }, context)
      socket.destroy()
    }
    assert.deepEqual(calls, ['exit'])
    assert.equal(frames[0].ok, true)
    assert.ok(frames.slice(1).every(frame => !frame.ok && frame.error.details.reason === 'owner-unreachable'))
  }
})

test('business saturation reserves transport capacity for management actions', async t => fixture(async directory => {
  let count = 0, release
  const waiting = new Promise(resolve => { release = resolve })
  const state = { dataDomainRef: 'd', generation: 'g', lifetime: 'resident', state: 'ready',
    storeOwnership: 'held', acceptingBusiness: true }
  const host = createHostTransport({ directory, dataDomainRef: 'd', registrationId: 'registration-a',
    generation: 'g', lifetime: 'resident', getState: () => state,
    handleControl: action => ({ action }),
    handleBusiness: async () => { count++; await waiting; return {} } })
  const pending = [], failures = []
  try {
    try { await host.start() }
    catch (error) {
      if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code)) {
        t.skip('Local sandbox does not permit Unix socket listening'); return
      }
      throw error
    }
    await assert.rejects(connectHostTransport({ directory, dataDomainRef: 'd', expectedRegistrationId: 'wrong' }),
      { code: 'CONFLICT' })
    const client = await connectHostTransport({ directory, dataDomainRef: 'd', expectedRegistrationId: 'registration-a' })
    for (let i = 0; i < 56; i++) {
      pending.push(client.request('business', { method: 'slow', input: {} }).catch(error => { failures.push(error) }))
      const end = performance.now() + 5000
      while (count < i + 1 && performance.now() < end) await new Promise(resolve => setTimeout(resolve, 5))
      assert.equal(count, i + 1)
    }
    await assert.rejects(client.request('business', { method: 'overflow', input: {} }),
      { code: 'PRECONDITION_FAILED', details: { reason: 'host-busy' } })
    assert.deepEqual(await client.request('state'), { action: 'state' })
    assert.deepEqual(await client.request('exit', { budgetMs: 100 }), { action: 'exit' })
  } finally {
    release()
    await Promise.allSettled(pending)
    await host.cleanupDiscovery(); await host.close()
    assert.deepEqual(failures, [])
  }
}))

test('a disconnected business caller cannot terminate the resident owner', async t => fixture(async directory => {
  let entered, finish
  const started = new Promise(resolve => { entered = resolve })
  const work = new Promise(resolve => { finish = resolve })
  const state = { dataDomainRef: 'd', generation: 'g', lifetime: 'resident', state: 'ready',
    storeOwnership: 'held', acceptingBusiness: true }
  const host = createHostTransport({ directory, dataDomainRef: 'd', generation: 'g', lifetime: 'resident',
    getState: () => state, handleControl: () => state,
    handleBusiness: async () => { entered(); await work; return 'x'.repeat(900_000) } })
  let pending
  try {
    try { await host.start() }
    catch (error) {
      if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code)) {
        t.skip('Local sandbox does not permit Unix socket listening'); return
      }
      throw error
    }
    const client = await connectHostTransport({ directory, dataDomainRef: 'd' })
    const abort = new AbortController()
    pending = client.request('business', { method: 'export', input: {} }, { signal: abort.signal })
    const rejected = assert.rejects(pending, { details: { reason: 'request-cancelled' } })
    await started
    abort.abort()
    await rejected
    finish()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal((await client.request('state')).generation, 'g')
  } finally {
    finish()
    await pending?.catch(() => {})
    await host.cleanupDiscovery(); await host.close()
  }
}))
