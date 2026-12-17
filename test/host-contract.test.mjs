import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Duplex } from 'node:stream'
import Ajv2020 from 'ajv/dist/2020.js'
import { KernelError } from '../src/errors.mjs'
import { hostErrorDetails } from '../src/host-error-details.mjs'
import { createHostSession } from '../src/host-session.mjs'
import { dispatchHostAction, exchangeHostFrame, formatHostFailure, validateHostAttach, validateHostRequest } from '../src/host-transport.mjs'

const base = new URL('../docs/requirements/0.1.x/', import.meta.url)
const schema = JSON.parse(await readFile(new URL('schemas/host-control-v1.schema.json', base), 'utf8'))
const { cases } = JSON.parse(await readFile(new URL('fixtures/host-control-v1.cases.json', base), 'utf8'))
const ajv = new Ajv2020({ allErrors: true, strict: false })
ajv.addSchema(schema)

const summaryRequest = {
  interfaceVersion: 'HostControl@1', minor: 0, requestId: 'summary-request',
  action: 'summary', expectedGeneration: 'generation', params: { dataDomainRef: 'domain', registrationId: 'registration' }
}

test('HostControl design fixtures validate under the checked-in Draft 2020-12 schema', () => {
  const ids = new Set()
  for (const { id, definition, valid, instance } of cases) {
    assert.ok(!ids.has(id), `duplicate fixture: ${id}`)
    ids.add(id)
    const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`)
    assert.ok(validate, `unknown definition: ${definition}`)
    assert.equal(validate(instance), valid, `${id}: ${ajv.errorsText(validate.errors)}`)
    if (valid && definition === 'Attached') {
      assert.equal(instance.generation, instance.state.generation, `${id}: generation mismatch`)
      assert.equal(instance.dataDomainRef, instance.state.dataDomainRef, `${id}: domain mismatch`)
    }
  }
  assert.ok(cases.length >= 100, 'fixture coverage unexpectedly dropped')
})

test('only OwnerIPC exit and shell MCP settings use the attached process nonce', () => {
  const ownerRequest = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCRequest`)
  const httpRequest = ajv.getSchema(`${schema.$id}#/$defs/exitRequest`)
  const exit = cases.find(item => item.id === 'ipc-exit').instance
  assert.equal(ownerRequest(exit), true)
  assert.equal(httpRequest(exit), true)
  for (const { instance } of cases.filter(item => item.definition === 'OwnerIPCRequest' && item.valid)) {
    const request = { ...instance, expectedProcess: 'process-1' }
    const bound = ['exit', 'shellMcp'].includes(request.action)
    assert.equal(ownerRequest(request), bound, ajv.errorsText(ownerRequest.errors))
    if (bound) assert.equal(validateHostRequest(request).expectedProcess, 'process-1')
    else {
      const parse = request.action === 'attach' ? validateHostAttach : validateHostRequest
      assert.throws(() => parse(request), { code: 'INVALID_ARGUMENT' })
    }
  }
  assert.equal(httpRequest({ ...exit, expectedProcess: 'process-1' }), false)
  for (const expectedProcess of ['', null, 1, 'process 1', 'x'.repeat(129)]) {
    const request = { ...exit, expectedProcess }
    assert.equal(ownerRequest(request), false)
    assert.throws(() => validateHostRequest(request), { code: 'INVALID_ARGUMENT' })
  }
})

test('shell MCP changes are strictly local, bound to the process and acknowledged for the same request', async () => {
  const request = cases.find(item => item.id === 'ipc-shell-mcp').instance
  const ack = cases.find(item => item.id === 'ipc-shell-mcp-ack').instance
  const ownerRequest = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCRequest`)
  const generic = ajv.getSchema(`${schema.$id}#/$defs/Request`)
  const success = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCShellMcpFrame`)
  assert.equal(generic(request), false)
  assert.equal(success(ack), true)
  const { expectedProcess, params, ...rest } = request
  for (const invalid of [
    { ...rest, params }, { ...request, expectedProcess: '' }, { ...request, acceptTransfer: 'base64-json' },
    { ...request, params: { enabled: true } }, { ...request, params: { ...params, enabled: 0 } },
    { ...request, params: { ...params, origin: 'http://localhost' } },
  ]) {
    assert.equal(ownerRequest(invalid), false)
    assert.throws(() => validateHostRequest(invalid), { code: 'INVALID_ARGUMENT' })
  }
  for (const extra of [{ requestId: 'another-request' }, { generation: 'another-owner' }, { enabled: false },
    { enabled: null }, { address: 'http://localhost' }, { requestId: undefined }]) {
    const answer = { ok: true, result: { ...ack.result, ...extra } }
    const createSocket = () => {
      const socket = new Duplex({ read() {}, write(_data, _encoding, done) {
        this.push(JSON.stringify(answer) + '\n')
        done()
      } })
      queueMicrotask(() => socket.emit('connect'))
      return socket
    }
    await assert.rejects(exchangeHostFrame('fixture', request, { timeoutMs: 1000, createSocket }),
      { code: 'CONFLICT', details: { reason: 'outcome-unknown' } })
  }
})

test('OwnerIPC carries only complete, document-bound draft retry choices in both directions', async () => {
  const docId = 'c'.repeat(32)
  const taskId = docId + '.' + 'd'.repeat(32)
  const unitId = docId + '.1'
  const other = 'a'.repeat(32)
  const reason = 'blocked-retry-segments'
  const input = { docId, mode: 'careful', fillMissing: true, retryFailedFrom: taskId }
  const business = input => ({ ...summaryRequest, action: 'business', params: { method: 'translate', input } })
  const request = business(input)
  const group = { taskId, provider: 'local', model: '本机', configurationTag: '0123abcd',
    segments: [{ unitId, number: 2 }] }
  const details = { reason, blocked: [group], availableUnitIds: [docId + '.0'] }
  const code = 'PRECONDITION_FAILED'
  const format = (value, query = request) => formatHostFailure(new KernelError(code, 'secret', value), query)
  const validate = ajv.getSchema(schema.$id + '#/$defs/OwnerIPCFrame')
  const answer = format(details)
  assert.equal(validate(answer), true, ajv.errorsText(validate.errors))
  assert.deepEqual(answer.error.details, details)
  assert.doesNotMatch(JSON.stringify(answer), /secret/)
  const size = Buffer.byteLength(JSON.stringify(details))
  assert.deepEqual(hostErrorDetails(code, details, request, size), details)
  assert.deepEqual(hostErrorDetails(code, details, request, size - 1), { reason })
  assert.deepEqual(format({ ...details, availableUnitIds: Array(33_000).fill(unitId) }).error.details, { reason })
  const full = business({ ...input, unitIds: [unitId, docId + '.0'] })
  assert.deepEqual(format(details, full), answer)
  const checkReply = async (query, value, expected) => {
    const createSocket = () => {
      const socket = new Duplex({ read() {}, write(_data, _encoding, done) {
        this.push(JSON.stringify({ ...answer, error: { ...answer.error, details: value } }) + '\n')
        done()
      } })
      queueMicrotask(() => socket.emit('connect'))
      return socket
    }
    await assert.rejects(exchangeHostFrame('fixture', query, { timeoutMs: 1000, createSocket }),
      { code, message: 'Host control request failed', details: expected })
  }
  await checkReply(full, details, details)
  await checkReply(full, { reason }, { reason })
  for (const query of [summaryRequest, { ...request, params: { method: 'listTasks', input } },
    business({ ...input, mode: 'direct' }), business({ ...input, fillMissing: false }),
    business({ ...input, retryFailedFrom: undefined }), business({ ...input, unitIds: [unitId] }),
    business({ ...input, docId: other, retryFailedFrom: other + '.' + 'd'.repeat(32) })]) {
    assert.deepEqual(format(details, query).error.details, { reason })
    await checkReply(query, details, { reason })
  }
  const withGroup = patch => ({ ...details, blocked: [{ ...group, ...patch }] })
  for (const value of [{ ...details, credential: 'secret' }, withGroup({ configurationId: 'f'.repeat(64) }),
    withGroup({ diagnostics: 'secret' }), withGroup({ model: 'invalid\nlabel' }),
    withGroup({ segments: [{ unitId, number: -1 }] }), withGroup({ segments: [{ unitId, number: 1 }] }),
    withGroup({ taskId: other + '.' + 'd'.repeat(32) }), { ...details, blocked: [group, group] },
    { ...details, availableUnitIds: [other + '.0'] }, { ...details, availableUnitIds: [unitId] }]) {
    assert.deepEqual(format(value).error.details, { reason })
    await checkReply(request, value, { reason })
  }
  assert.equal(validate(format({ reason })), true)
  assert.equal(validate({ ...answer, error: { ...answer.error, details: { ...details, credential: 'secret' } } }), false)
  assert.equal(validate({ ...answer, error: { ...answer.error, details: { reason, blocked: [group] } } }), false)
  const unrelated = formatHostFailure(new KernelError('CONFLICT', 'secret', details), request)
  assert.deepEqual(unrelated.error.details, { reason: 'internal-error' })
  assert.equal(validate(unrelated), true)
  assert.deepEqual(formatHostFailure({ get details() { throw Error('secret') } }, request).error.details,
    { reason: 'internal-error' })
})

test('OwnerIPC attach and the request-bound exit replies describe both minor 0 paths', () => {
  const validate = definition => ajv.getSchema(`${schema.$id}#/$defs/${definition}`)
  const { reused, dataDomainRef, generation, supportedMinors, state } =
    cases.find(item => item.id === 'attach-existing').instance
  const legacyAttach = { reused, dataDomainRef, generation, supportedMinors, state }
  const ownerProcess = { pid: 1234, runtimeStartTimeMs: 1_780_000_000_000,
    nonce: '12345678-9abc-4def-8abc-123456789abc' }
  const attached = { ...legacyAttach, ownerProcess, exitObservation: 1 }
  const attachResult = validate('OwnerIPCAttachResult')
  assert.equal(attachResult(legacyAttach), true)
  assert.equal(attachResult(attached), true, ajv.errorsText(attachResult.errors))
  assert.equal(attachResult({ ...legacyAttach, exitObservation: 1 }), false)
  assert.equal(attachResult({ ...attached, exitObservation: 2 }), false)
  assert.equal(attachResult({ ...attached, ownerProcess: { ...ownerProcess, nonce: 'bad' } }), false)
  assert.equal(attachResult({ ...attached, ownerProcess: { ...ownerProcess, pid: 0 } }), false)

  const operationId = 'exit-operation'
  const requestId = 'exit-request'
  const result = { accepted: true, generation, operationId }
  const receipt = { type: 'host.finalized', dataDomainRef, generation, operationId, storeOwnership: 'released' }
  const exitAcceptance = validate('OwnerIPCExitAcceptance')
  const finalization = validate('OwnerIPCExitFinalization')
  assert.equal(validate('OwnerIPCFrame')({ ok: true, result }), true)
  assert.equal(exitAcceptance({ ok: true, result }), false)
  assert.equal(exitAcceptance({ ok: true, result: { ...result, requestId } }), true)
  assert.equal(exitAcceptance({ ok: true, result: { ...result, requestId: 1 } }), false)
  assert.equal(validate('FinalizationReceipt')(receipt), true)
  assert.equal(finalization(receipt), false)
  assert.equal(validate('OwnerIPCFrame')({ ...receipt, requestId }), true)
  assert.equal(finalization({ ...receipt, requestId }), true, ajv.errorsText(finalization.errors))
  assert.equal(finalization({ ...receipt, requestId: '!' }), false)
  assert.equal(finalization({ ...receipt, requestId, extra: true }), false)
})

test('summary is an OwnerIPC-only request with exact generation and registration fields', () => {
  const ownerRequest = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCRequest`)
  const genericRequest = ajv.getSchema(`${schema.$id}#/$defs/Request`)
  const { expectedGeneration, params, ...withoutGeneration } = summaryRequest
  assert.equal(genericRequest(summaryRequest), false)
  for (const request of [summaryRequest, { ...summaryRequest, capability: 'synthetic-local-capability' }]) {
    assert.equal(ownerRequest(request), true, ajv.errorsText(ownerRequest.errors))
    assert.equal(validateHostRequest(request).expectedGeneration, expectedGeneration)
    assert.deepEqual(validateHostRequest(request).params, params)
  }
  for (const request of [
    { ...withoutGeneration, params },
    { ...summaryRequest, expectedGeneration: '' },
    { ...summaryRequest, expectedProcess: 'process-1' },
    { ...summaryRequest, acceptTransfer: 'base64-json' },
    { ...summaryRequest, params: { dataDomainRef: params.dataDomainRef } },
    { ...summaryRequest, params: { ...params, dataDomainRef: 'x'.repeat(129) } },
    { ...summaryRequest, params: { ...params, registrationId: 'not an id' } },
    { ...summaryRequest, params: { ...params, title: 'document title' } },
    { ...summaryRequest, params: { ...params, capability: 'synthetic-local-capability' } },
  ]) {
    assert.equal(ownerRequest(request), false)
    assert.throws(() => validateHostRequest(request), { code: 'INVALID_ARGUMENT' })
  }
})

test('summary dispatch emits a strictly limited, request-bound OwnerIPC success frame', async () => {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCSummaryFrame`)
  const { expectedGeneration: generation, params: { dataDomainRef, registrationId }, requestId } = summaryRequest
  const mcp = { available: true, enabled: true, busy: false }
  const capability = 'synthetic-local-capability'
  let reply = ''
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { reply += chunk; callback() } })
  try {
    await dispatchHostAction(socket, { ...summaryRequest, capability }, {
      dataDomainRef, registrationId, generation, capability,
      getState: () => ({ dataDomainRef, generation, lifetime: 'resident', storeOwnership: 'held',
        state: 'ready', acceptingBusiness: true, title: 'private document' }),
      getSummary: () => ({ mcp: { ...mcp, capability }, running: 2, queued: 0, title: 'private document' }),
      handleControl: () => assert.fail('summary must not invoke host control')
    })
  } finally { socket.destroy() }
  const frame = JSON.parse(reply)
  assert.equal(validate(frame), true, ajv.errorsText(validate.errors))
  assert.deepEqual(frame, { ok: true, result: { dataDomainRef, registrationId, generation, requestId,
    lifetime: 'resident', storeOwnership: 'held', ownerPid: process.pid, status: 'ready', mcp, running: 2, queued: 0 } })
  assert.equal(validate({ ...frame, capability }), false)
  assert.equal(validate({ ...frame, result: { ...frame.result, status: 'draining', mcp: null, running: null, queued: null } }), true)
  for (const status of ['starting', 'draining', 'stopping', 'failed']) {
    const hidden = { ...frame.result, status, mcp: null, running: null, queued: null }
    for (const extra of [{ mcp }, { running: 0 }, { queued: 0 }]) {
      const malformed = { ok: true, result: { ...hidden, ...extra } }
      assert.equal(validate(malformed), false)
      const createSocket = () => {
        const socket = new Duplex({ read() {}, write(_data, _encoding, done) {
          this.push(JSON.stringify(malformed) + '\n')
          done()
        } })
        queueMicrotask(() => socket.emit('connect'))
        return socket
      }
      await assert.rejects(exchangeHostFrame('fixture', summaryRequest, { timeoutMs: 1000, createSocket }),
        { code: 'CONFLICT' })
    }
  }
  for (const extra of [
    { requestId: '' }, { registrationId: undefined }, { ownerPid: 0 }, { status: 'unknown' },
    { lifetime: 'ephemeral' }, { storeOwnership: 'released' },
    { running: -1 }, { queued: 2147483648 }, { running: 0.5 },
    { capability }, { title: 'private document' }, { mcp: { ...mcp, capability } }, { mcp: { ...mcp, busy: 0 } }
  ]) assert.equal(validate({ ...frame, result: { ...frame.result, ...extra } }), false)
})

test('actual unavailable session errors preserve the declared code/reason mapping', () => {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCFrame`)
  for (const cause of ['revoked', 'released', 'ephemeral']) {
    let held = true
    const session = createHostSession({ dataDomainRef: 'domain', generation: 'generation',
      origin: 'http://127.0.0.1:4321', lifetime: cause === 'ephemeral' ? 'ephemeral' : 'resident',
      isOwnerHeld: () => held })
    const credential = cause === 'ephemeral' ? 'x'.repeat(43) : session.issueBootstrap().credential
    if (cause === 'revoked') session.revokeAll()
    if (cause === 'released') held = false
    for (const invoke of [() => session.issueBootstrap(), () => session.exchange({
      credential, requestOrigin: session.origin, host: '127.0.0.1:4321' })]) {
      assert.throws(invoke, error => {
        const frame = formatHostFailure(error)
        assert.equal(validate(frame), true, `${cause}: ${ajv.errorsText(validate.errors)}`)
        assert.equal(frame.error.code, cause === 'ephemeral' ? 'CONFLICT' : 'PRECONDITION_FAILED')
        assert.equal(frame.error.details.reason, cause === 'ephemeral' ? 'temporary-owner' : 'owner-unavailable')
        return true
      })
    }
  }
})

test('ownerBootstrap dispatch emits a schema-valid failure for a revoked session', async () => {
  const session = createHostSession({ dataDomainRef: 'domain', generation: 'generation',
    lifetime: 'resident', origin: 'http://127.0.0.1:4321' })
  session.revokeAll()
  let reply = ''
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { reply += chunk; callback() } })
  try {
    await dispatchHostAction(socket, { interfaceVersion: 'HostControl@1', minor: 0,
      requestId: 'session-contract', expectedGeneration: 'generation', action: 'ownerBootstrap',
      params: {}, capability: 'synthetic-unit-test-capability' }, {
      dataDomainRef: 'domain', generation: 'generation', capability: 'synthetic-unit-test-capability',
      getState: () => ({ dataDomainRef: 'domain', generation: 'generation', storeOwnership: 'held' }),
      getSession: () => session,
    })
    const frame = JSON.parse(reply)
    const validate = ajv.getSchema(`${schema.$id}#/$defs/OwnerIPCFrame`)
    assert.equal(validate(frame), true, ajv.errorsText(validate.errors))
    assert.equal(frame.error.code, 'PRECONDITION_FAILED')
    assert.equal(frame.error.details.reason, 'owner-unavailable')
  } finally { socket.destroy() }
})
