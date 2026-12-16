import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { mkdtemp, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Server } from '@modelcontextprotocol/server'
import { startHost } from '../src/app.mjs'
import { KernelError } from '../src/errors.mjs'
import { attachHost, observeHostSummary } from '../src/host-client.mjs'
import { readHostCandidate } from '../src/host-domain.mjs'
import { exchangeHostFrame, HOST_INTERFACE_MINOR, HOST_INTERFACE_VERSION } from '../src/host-transport.mjs'
import { serve } from '../src/http.mjs'
import { acquireStoreLock } from '../src/store-lock.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const root = resolve(import.meta.dirname, '..')
const execute = promisify(execFile)
const protocolVersion = '2025-03-26'
const guard = 'data:text/javascript,' + encodeURIComponent(`
  import childProcess from 'node:child_process'
  import { registerHooks, syncBuiltinESMExports } from 'node:module'
  let blocked = false
  function forbid() {
    blocked = true
    throw new Error('Unexpected writer or child process in a tray MCP control')
  }
  for (const name of ['spawn', 'spawnSync', 'exec', 'execFile', 'execSync', 'execFileSync', 'fork'])
    childProcess[name] = forbid
  childProcess.ChildProcess.prototype.spawn = forbid
  syncBuiltinESMExports()
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'node:sqlite' || /\\/(?:dsh|app|http)\\.mjs$/.test(specifier)) forbid()
      return next(specifier, context)
    },
  })
  process.on('exit', () => { if (blocked) process.exitCode = 99 })
`)

async function fixture(t) {
  const cleanup = createCleanup(t)
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'iv-shell-mcp-'))
  const registryRoot = join(directory, 'registry')
  cleanup(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }))
  const isolated = { HOME: directory, USERPROFILE: directory, TMPDIR: directory,
    LOCALAPPDATA: join(directory, 'local'), APPDATA: join(directory, 'roaming'),
    TMP: directory, TEMP: directory, XDG_RUNTIME_DIR: directory, XDG_STATE_HOME: join(directory, 'state'),
    IVORAIGE_HOST_REGISTRY_ROOT: registryRoot }
  const previous = Object.keys(isolated).map(key => [key, process.env[key]])
  Object.assign(process.env, isolated)
  cleanup(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const domain = name => ({ directory: join(directory, name),
    store: join(directory, name, 'store.sqlite'), registryRoot })
  const start = async (target, options = {}) => {
    await mkdir(dirname(target.store), { recursive: true })
    const app = await startHost({ store: target.store, registryRoot, ...options })
    cleanup(() => app.dispose())
    return app
  }
  const bridge = async (action, target, generation = '') => {
    const env = { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' }
    delete env.NODE_OPTIONS
    const { stdout, stderr } = await execute(process.execPath,
      ['--import', guard, 'tray/bridge.mjs', action, target.directory, '', generation],
      { cwd: root, env, windowsHide: true, timeout: 15_000, killSignal: 'SIGKILL' })
    assert.equal(stderr, '')
    assert.ok(/^[^\r\n]+\r?\n$/.test(stdout), 'Tray control replies with one line')
    return stdout.trim()
  }
  return { directory, domain, start, bridge }
}

const ready = (app, enabled) => ['ready', app.generation, Number(enabled), 0, 0, process.pid].join(' ')
const state = (available, enabled) => ({ available, enabled, busy: false })
const fetchLocal = (url, options = {}) =>
  fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(5000) })
const json = (url, payload, headers = {}) => fetchLocal(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload),
})

async function pair(target, origin) {
  const attached = await attachHost(target)
  let bootstrap
  try { bootstrap = await attached.client.request('ownerBootstrap') }
  finally { await attached.dispose() }
  assert.equal(bootstrap.origin, origin)
  const reply = await json(origin + '/api/host/session', { credential: bootstrap.credential }, { Origin: origin })
  assert.equal(reply.status, 200)
  const cookie = reply.headers.get('set-cookie')?.split(';')[0]
  const { csrfToken, generation } = await reply.json()
  assert.ok(cookie)
  assert.equal(generation, attached.generation)
  return { Cookie: cookie, Origin: origin, 'X-Ivoraige-CSRF': csrfToken }
}

function initializeMcp(origin, headers = {}) {
  return json(origin + '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion, capabilities: {}, clientInfo: { name: 'tray-control-test', version: '1' } } },
  { Accept: 'application/json, text/event-stream', ...headers })
}

async function assertMcpClient(origin, headers) {
  const client = new Client({ name: 'tray-control-test', version: '1' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), { requestInit: { headers } }))
    assert.ok((await client.listTools()).tools.some(tool => tool.name === 'ivoraige_capabilities'))
    const result = await client.callTool({ name: 'ivoraige_capabilities', arguments: {} })
    assert.equal(result.isError, undefined)
    assert.ok(result.structuredContent.inputFormats.includes('txt'))
  } finally { await client.close() }
}

async function expectStatus(promise, status) {
  const response = await promise
  await response.arrayBuffer()
  assert.equal(response.status, status)
}

async function nativeAction(target, enabled) {
  const attached = await attachHost(target)
  try { return await attached.client.request('shellMcp', { enabled }) }
  finally { await attached.dispose() }
}

test('actual tray controls and paired HTTP settings keep focused MCP in sync', { timeout: 60_000 }, async t => {
  const f = await fixture(t)
  const target = f.domain('paired')
  const app = await f.start(target)
  const { url } = await serve(app, { port: 0 })
  const headers = await pair(target, url)
  const bridge = action => f.bridge(action, target, app.generation)
  const read = () => observeHostSummary(target)
  assert.deepEqual((await read()).mcp, state(true, false))
  await expectStatus(initializeMcp(url, headers), 404)

  // Existing HTTP owners can use the settings route, but the shell-only
  // action itself is never admitted over HTTP.
  const attached = await attachHost(target)
  const { ownerProcess, dataDomainRef, registrationId } = attached.attached
  await attached.dispose()
  const shellRequest = { interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR,
    requestId: randomUUID(), action: 'shellMcp', expectedGeneration: app.generation,
    expectedProcess: ownerProcess.nonce, params: { enabled: true, dataDomainRef, registrationId } }
  await expectStatus(json(url + '/api/host-control', shellRequest, { Origin: url }), 401)
  await expectStatus(json(url + '/api/host-control', shellRequest, headers), 400)
  await expectStatus(json(url + '/api/entries/mcp', { enabled: true }, { Origin: url }), 401)
  assert.deepEqual((await read()).mcp, state(true, false))

  const paired = app.events.subscribe({}, { owner: true })
  const business = app.events.subscribe()
  const changes = session => session.drain().filter(item => item.event?.type === 'entries.changed')
  try {
    const revision = paired.snapshot().state.entries.revision
    assert.equal(business.snapshot().state.entries, undefined)
    assert.equal(await bridge('mcp-on'), ready(app, true))
    assert.deepEqual((await read()).mcp, state(true, true))
    assert.deepEqual(paired.snapshot().state.entries, { revision: revision + 2 })
    assert.deepEqual(changes(paired).map(item => item.event.data), [{}, {}])
    assert.deepEqual(changes(business), [])
    assert.equal(business.snapshot().state.entries, undefined)
  } finally {
    paired.close()
    business.close()
  }
  assert.equal(await bridge('status'), 'ready ' + app.generation)
  await expectStatus(initializeMcp(url), 401)
  await assertMcpClient(url, headers)
  assert.equal(await bridge('mcp-on'), ready(app, true))
  assert.equal(await bridge('mcp-off'), ready(app, false))
  assert.deepEqual((await read()).mcp, state(true, false))
  await expectStatus(initializeMcp(url, headers), 404)

  await expectStatus(json(url + '/api/entries/mcp', { enabled: true }, headers), 200)
  assert.deepEqual((await read()).mcp, state(true, true))
  assert.deepEqual(await nativeAction(target, false), { generation: app.generation, enabled: false })
  assert.deepEqual((await read()).mcp, state(true, false))
  await expectStatus(initializeMcp(url, headers), 404)
})

test('tray MCP controls refuse stale or different-domain owners and never create a store', { timeout: 60_000 }, async t => {
  const f = await fixture(t)
  const target = f.domain('primary')
  const other = f.domain('other')
  for (const action of ['mcp-on', 'mcp-off'])
    assert.ok(['absent', 'unknown'].includes(await f.bridge(action, target, randomUUID())))
  assert.deepEqual(await readdir(f.directory), [])
  await mkdir(target.directory)
  assert.ok(['absent', 'unknown'].includes(await f.bridge('mcp-on', target, randomUUID())))
  assert.deepEqual(await readdir(target.directory), [])

  const old = await f.start(target)
  await serve(old, { port: 0 })
  assert.equal(await f.bridge('mcp-on', target, old.generation), ready(old, true))
  await old.dispose()
  const current = await f.start(target)
  await serve(current, { port: 0 })
  const independent = await f.start(other)
  await serve(independent, { port: 0 })
  assert.equal(current.dataDomainRef, old.dataDomainRef)
  assert.notEqual(current.generation, old.generation)
  assert.notEqual(current.dataDomainRef, independent.dataDomainRef)
  assert.equal(await f.bridge('mcp-on', target, old.generation), 'changed')
  assert.equal(await f.bridge('mcp-on', other, current.generation), 'changed')
  assert.deepEqual((await observeHostSummary(target)).mcp, state(true, false))
  assert.deepEqual((await observeHostSummary(other)).mcp, state(true, false))
  assert.equal(await f.bridge('mcp-on', target, current.generation), ready(current, true))
  assert.deepEqual((await observeHostSummary(other)).mcp, state(true, false))
})

const admittedError = error => error instanceof KernelError &&
  ['CONFLICT', 'COMPONENT_MISSING', 'PRECONDITION_FAILED'].includes(error.code)

test('tray and native MCP controls fail closed without an entry, plugin or business admission',
  { timeout: 60_000 }, async t => {
    const f = await fixture(t)
    const unbound = f.domain('unbound')
    const unsupported = f.domain('unsupported')
    const draining = f.domain('draining')
    const withoutEntry = await f.start(unbound)
    const withoutPlugin = await f.start(unsupported, { mcp: false })
    await serve(withoutPlugin, { port: 0 })
    const stoppedAdmissions = await f.start(draining)
    await serve(stoppedAdmissions, { port: 0 })

    for (const [target, app] of [[unbound, withoutEntry], [unsupported, withoutPlugin]]) {
      await assert.rejects(nativeAction(target, true), admittedError)
      assert.doesNotMatch(await f.bridge('mcp-on', target, app.generation), /^ready(?: |$)/)
    }
    assert.equal((await observeHostSummary(unbound)).mcp, null)
    assert.deepEqual((await observeHostSummary(unsupported)).mcp, state(false, false))
    const attached = await attachHost(draining)
    try {
      const drained = await attached.client.request('drain', { budgetMs: 5000 })
      assert.equal(drained.accepted, true)
      await stoppedAdmissions.host.control.waitForAttempt()
      assert.equal((await observeHostSummary(draining)).status, 'draining')
      await assert.rejects(attached.client.request('shellMcp', { enabled: true }), admittedError)
      assert.doesNotMatch(await f.bridge('mcp-on', draining, stoppedAdmissions.generation), /^ready(?: |$)/)
    } finally { await attached.dispose() }

    assert.doesNotMatch(await f.bridge('mcp-on', unsupported, 'not-a-generation'), /^ready(?: |$)/)
    assert.deepEqual((await observeHostSummary(unsupported)).mcp, state(false, false))
  })

test('the real shell MCP IPC action requires a strict request and the attached identity',
  { timeout: 35_000 }, async t => {
    const f = await fixture(t)
    const target = f.domain('wire')
    const app = await f.start(target)
    await serve(app, { port: 0 })
    const attached = await attachHost(target)
    try {
      const { directory, record } = await readHostCandidate(target)
      const entries = await readdir(directory)
      const name = entries.find(entry => /^host-[a-f0-9]{24}\.json$/.test(entry))
      assert.ok(name)
      const { address } = JSON.parse(await readFile(join(directory, name), 'utf8'))
      let capability
      if (process.platform === 'win32') {
        const file = entries.find(entry => /^host-[a-f0-9]{24}-[a-f0-9]{24}\.cap$/.test(entry))
        assert.ok(file)
        capability = (await readFile(join(directory, file), 'utf8')).trim()
      }
      const params = { enabled: true, dataDomainRef: record.domainId, registrationId: record.registrationId }
      const request = (overrides = {}) => exchangeHostFrame(address, {
        interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR,
        requestId: randomUUID(), action: 'shellMcp', expectedGeneration: app.generation,
        expectedProcess: attached.attached.ownerProcess.nonce,
        params, ...(capability ? { capability } : {}), ...overrides,
      }, { timeoutMs: 5000 })
      const invalid = { code: 'INVALID_ARGUMENT' }
      await assert.rejects(attached.client.request('shellMcp', { enabled: 'true' }), invalid)
      await assert.rejects(request({ params: { ...params, extra: true } }), invalid)
      await assert.rejects(request({ params: { ...params, enabled: 1 } }), invalid)
      for (const overrides of [
        { expectedGeneration: randomUUID() },
        { expectedProcess: randomUUID() },
        { params: { ...params, dataDomainRef: randomUUID() } },
        { params: { ...params, registrationId: randomUUID() } },
      ]) await assert.rejects(request(overrides), admittedError)
      await assert.rejects(request({ expectedProcess: undefined }),
        error => admittedError(error) || error instanceof KernelError && error.code === 'INVALID_ARGUMENT')
      assert.deepEqual((await observeHostSummary(target)).mcp, state(true, false))
      assert.deepEqual(await request(), { generation: app.generation, enabled: true })
      assert.deepEqual((await observeHostSummary(target)).mcp, state(true, true))
    } finally { await attached.dispose() }
  })

async function untilTestEnds(t, pending) {
  let listener
  const canceled = new Promise((_, reject) => {
    listener = addAbortListener(t.signal, () => reject(t.signal.reason))
  })
  try { return await Promise.race([pending, canceled]) }
  finally { listener[Symbol.dispose]() }
}

test('an admitted MCP disable holds the write lease through drain and exit until transport close finishes',
  { timeout: 45_000 }, async t => {
    const f = await fixture(t)
    const target = f.domain('pending-disable')
    const app = await f.start(target)
    const { url } = await serve(app, { port: 0, mcp: true })
    const headers = await pair(target, url)
    // The modern HTTP handler tracks each in-flight server until endpoint close.
    const client = new Client({ name: 'tray-mcp-pending-close', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } })
    const attached = await attachHost(target)
    const toolEntered = Promise.withResolvers()
    const releaseTool = Promise.withResolvers()
    const closeEntered = Promise.withResolvers()
    const releaseClose = Promise.withResolvers()
    const admissionsEntered = Promise.withResolvers()
    const unregister = app.mcp.registerTool('held_test_tool', {
      description: 'Keep an actual MCP transport exchange open until the fixture releases it.',
      async invoke() {
        toolEntered.resolve()
        await releaseTool.promise
        return { complete: true }
      },
    })
    let call, disabling, closeMock, admissionMock
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers } }))
      call = client.callTool({ name: 'held_test_tool', arguments: {} }).catch(error => error)
      await untilTestEnds(t, Promise.race([toolEntered.promise,
        call.then(() => assert.fail('The MCP request ended before entering the held tool'))]))

      const close = Server.prototype.close
      closeMock = t.mock.method(Server.prototype, 'close', async function (...args) {
        closeEntered.resolve()
        await releaseClose.promise
        return close.apply(this, args)
      })
      const control = app.host.control
      const waitAdmissions = control.waitAdmissions.bind(control)
      admissionMock = t.mock.method(control, 'waitAdmissions', () => {
        admissionsEntered.resolve()
        return waitAdmissions()
      })

      disabling = attached.client.request('shellMcp', { enabled: false }, { timeoutMs: 30_000 })
      await untilTestEnds(t, Promise.race([closeEntered.promise,
        disabling.then(() => assert.fail('Disable replied before waiting for MCP transport close'))]))
      assert.deepEqual((await observeHostSummary(target)).mcp, { available: true, enabled: false, busy: true })
      await expectStatus(initializeMcp(url, headers), 404)

      const drain = await attached.client.request('drain', { budgetMs: 30_000 })
      assert.equal(drain.accepted, true)
      await untilTestEnds(t, admissionsEntered.promise)
      const pending = await attached.client.request('operation', { operationId: drain.operationId })
      assert.equal(pending.status, 'pending')
      assert.equal(pending.phase, 'admissions')
      assert.equal(pending.intent, 'drain')
      const exit = await attached.client.request('exit', { budgetMs: 30_000 })
      assert.equal(exit.accepted, true)
      assert.equal(exit.operationId, drain.operationId)
      const operation = await attached.client.request('operation', { operationId: exit.operationId })
      assert.equal(operation.status, 'pending')
      assert.equal(operation.phase, 'admissions')
      assert.equal(operation.intent, 'exit')
      assert.equal(operation.safeToExit, false)
      assert.equal((await attached.client.request('state')).storeOwnership, 'held')
      await assert.rejects(async () => {
        const lease = await acquireStoreLock(target.store)
        lease.release()
      }, { code: 'CONFLICT' })

      releaseTool.resolve()
      releaseClose.resolve()
      assert.deepEqual(await disabling, { generation: app.generation, enabled: false })
      await untilTestEnds(t, app.host.whenClosed)
      assert.deepEqual(control.finalizationReceipt(), { type: 'host.finalized',
        dataDomainRef: app.dataDomainRef, generation: app.generation,
        operationId: exit.operationId, storeOwnership: 'released' })
      assert.deepEqual(await observeHostSummary(target), { status: 'absent' })
      const lease = await acquireStoreLock(target.store)
      lease.release()
    } finally {
      releaseTool.resolve()
      releaseClose.resolve()
      unregister()
      closeMock?.mock.restore()
      admissionMock?.mock.restore()
      try { await client.close() }
      finally {
        await Promise.allSettled([call, disabling])
        await attached.dispose()
      }
    }
  })

test('canceling the initial shell MCP enable before the owner commits neither enables nor replays it',
  { timeout: 40_000 }, async t => {
    const f = await fixture(t)
    const target = f.domain('cancel-initial-enable')
    const app = await f.start(target)
    const entered = Promise.withResolvers()
    const serverCanceled = Promise.withResolvers()
    const release = Promise.withResolvers()
    const ownerResult = Promise.withResolvers()
    let enableCalls = 0
    const bindHttp = app.host.bindHttp.bind(app.host)
    const binding = t.mock.method(app.host, 'bindHttp', (origin, entry) => bindHttp(origin, {
      ...entry,
      async setMcpEnabled(enabled, signal) {
        if (++enableCalls > 1) return entry.setMcpEnabled(enabled, signal)
        assert.equal(enabled, true)
        assert.ok(signal)
        const cancel = addAbortListener(signal, serverCanceled.resolve)
        entered.resolve()
        try {
          await release.promise
          const result = await entry.setMcpEnabled(enabled, signal)
          ownerResult.resolve({ result })
          return result
        } catch (error) {
          ownerResult.resolve({ error })
          throw error
        } finally { cancel[Symbol.dispose]() }
      },
    }))
    let attached, request
    const controller = new AbortController()
    const canceled = { code: 'CONFLICT', details: { reason: 'request-cancelled' } }
    try {
      const { url } = await serve(app, { port: 0 })
      const headers = await pair(target, url)
      attached = await attachHost(target)
      request = assert.rejects(attached.client.request('shellMcp', { enabled: true },
        { signal: controller.signal, timeoutMs: 20_000 }), canceled)
      await untilTestEnds(t, Promise.race([entered.promise,
        request.then(() => assert.fail('Enable was cancelled before it reached the owner'))]))
      assert.deepEqual((await observeHostSummary(target)).mcp, state(true, false))

      controller.abort()
      await request
      await untilTestEnds(t, serverCanceled.promise)
      release.resolve()
      const result = await untilTestEnds(t, ownerResult.promise)
      assert.ok(result.error instanceof KernelError)
      assert.equal(result.error.code, canceled.code)
      assert.equal(result.error.details?.reason, canceled.details.reason)
      assert.deepEqual((await observeHostSummary(target)).mcp, state(true, false))
      await expectStatus(initializeMcp(url, headers), 404)
      assert.equal(enableCalls, 1)

      assert.deepEqual(await attached.client.request('shellMcp', { enabled: true }),
        { generation: app.generation, enabled: true })
      assert.equal(enableCalls, 2)
      await assertMcpClient(url, headers)
    } finally {
      controller.abort()
      release.resolve()
      binding.mock.restore()
      await Promise.allSettled([request])
      await attached?.dispose()
    }
  })
