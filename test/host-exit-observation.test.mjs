import test from 'node:test'
import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { exchangeExitFrame, exchangeHostFrame, dispatchHostAction } from '../src/host-transport.mjs'

const generation = 'gen-1', dataDomainRef = 'domain-1', operationId = 'op-1', requestId = 'req-1'
const serverPid = 1234
const request = { interfaceVersion: 'HostControl@1', minor: 0, requestId, action: 'exit',
  expectedGeneration: generation, expectedProcess: 'process-1', params: { budgetMs: 5000 },
  capability: 'synthetic-capability' }
const acceptance = { ok: true, result: { generation, operationId, requestId, accepted: true } }
const receipt = { type: 'host.finalized', generation, dataDomainRef, operationId, requestId, storeOwnership: 'released' }
const wire = value => JSON.stringify(value) + '\n'
const verified = { generation, dataDomainRef, operationId, cleanupOutcome: 'confirmed' }
const unknown = { ...verified, cleanupOutcome: 'unknown' }

function exchange(chunks, options = {}) {
  return exchangeExitFrame('unused', request, {
    dataDomainRef, serverPid, timeoutMs: 2000,
    createSocket() {
      const socket = new Duplex({ read() {}, write(chunk, encoding, done) {
        assert.deepEqual(JSON.parse(chunk), request)
        done()
        for (const part of chunks) setImmediate(() => this.push(part))
        setImmediate(() => this.push(null))
      } })
      socket.peerPid = serverPid
      queueMicrotask(() => socket.emit('connect'))
      return socket
    }, ...options,
  })
}

test('exit validates fragmented and coalesced acceptance and receipt on one connection', async () => {
  const both = wire(acceptance) + wire(receipt)
  for (const chunks of [[both], [wire(acceptance), wire(receipt)], [both.slice(0, 20), both.slice(20)]])
    assert.deepEqual(await exchange(chunks), verified)
})

test('an absent, malformed or unrelated receipt cannot confirm cleanup', async () => {
  for (const suffix of ['', 'oops\n', wire(receipt) + wire(receipt), wire({ ...receipt, operationId: 'op-2' }),
    wire({ ...receipt, generation: 'gen-2' }), wire({ ...receipt, dataDomainRef: 'domain-2' }),
    wire({ ...receipt, requestId: 'req-2' }), wire({ ...receipt, storeOwnership: 'held' }),
    wire({ ...receipt, type: 'other' }), wire({ ...receipt, unexpected: true })]) {
    assert.deepEqual(await exchange([wire(acceptance) + suffix]), unknown)
    assert.deepEqual(await exchange([wire(acceptance), suffix]), unknown)
  }
})

test('an extra frame or trailing byte in a later read invalidates the receipt', async () => {
  for (const extra of ['x', '\n', wire(receipt)]) {
    assert.deepEqual(await exchange([wire(acceptance), wire(receipt), extra]), unknown)
    assert.deepEqual(await exchange([wire(acceptance) + wire(receipt), extra]), unknown)
  }
})

test('a forged or late acceptance is never treated as the submitted exit', async () => {
  for (const edits of [{ generation: 'other' }, { requestId: 'other' }, { operationId: '' },
    { accepted: false }, { receipt }])
    await assert.rejects(exchange([wire({ ok: true, result: { ...acceptance.result, ...edits } })]),
      { details: { reason: 'outcome-unknown' } })
  for (const extra of [{ error: { code: 'CONFLICT' } }, { unexpected: true }])
    await assert.rejects(exchange([wire({ ...acceptance, ...extra }), wire(receipt)]),
      { details: { reason: 'outcome-unknown' } })
  await assert.rejects(exchange([wire(acceptance)], { serverPid: serverPid + 1 }),
    { details: { reason: 'stale-generation' } })
})

test('a changed process nonce rejects exit before the coordinator runs', async () => {
  let result
  const socket = new Duplex({ read() {}, write(chunk, encoding, callback) {
    result = JSON.parse(chunk); callback()
  } })
  let invoked = 0
  await dispatchHostAction(socket, request, {
    generation, dataDomainRef, capability: request.capability, ownerProcess: { nonce: 'other-process' },
    getState() { return { generation, dataDomainRef, storeOwnership: 'held' } },
    handleControl() { invoked++ },
  })
  assert.equal(invoked, 0)
  assert.equal(result.error.details.reason, 'stale-generation')
  socket.destroy()
})

test('the request deadline includes the connect phase and pre-cancellation never opens a socket', async t => {
  let attempts = 0
  const createSocket = () => { attempts++; return new Duplex({ read() {}, write() { assert.fail('no submission') } }) }
  await assert.rejects(exchangeHostFrame('unused', request, { createSocket, signal: AbortSignal.abort() }),
    { details: { reason: 'request-cancelled' } })
  assert.equal(attempts, 0)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = exchangeHostFrame('unused', request, { createSocket, timeoutMs: 40 })
  t.mock.timers.tick(40)
  await assert.rejects(pending, { details: { reason: 'owner-unreachable' } })
  assert.equal(attempts, 1)
})
