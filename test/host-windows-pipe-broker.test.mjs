// Cross-platform fault injection. Real kernel coverage is in host-windows-pipe.test.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setImmediate as turn } from 'node:timers/promises'
import { windowsPipeAdapter } from '../src/host-windows-pipe.mjs'
import { exchangeHostFrame } from '../src/host-transport.mjs'

const address = '\\\\.\\pipe\\ivoraige-abcdefghijklmnopqrstuv'
const failure = win32 => Object.assign(new Error('synthetic'), { win32 })
const closed = socket => new Promise(resolve => socket.once('close', resolve))
function harness({ hold = false } = {}) {
  const handles = []
  function begin(h, op) {
    assert.ok(!h.closed && !h[op])
    const gate = h[op] = Promise.withResolvers()
    return gate.promise.finally(() => { delete h[op] })
  }
  const native = {
    open(name, server, first) {
      assert.equal(name, address)
      const handle = { server, first, writes: 0 }
      handles.push(handle)
      return { handle, peerPid: server ? 0 : 123, peerSid: 'S-1-5-21-1000' }
    },
    accept: h => begin(h, 'accept'),
    read: h => begin(h, 'read'),
    write(h) { h.writes++; return begin(h, 'write') },
    close(h) {
      assert.ok(!h.closed)
      h.closed = true
      if (!hold) for (const key of ['read', 'write', 'accept']) h[key]?.reject(failure(995))
    },
  }
  return { handles, native, ...windowsPipeAdapter(native) }
}

test('listener close waits for OS cancellation, including unauthenticated peers', async () => {
  const { listen, handles } = harness({ hold: true })
  const server = listen(() => assert.fail('Unexpected client')).listen(address)
  await once(server, 'listening')
  handles[0].accept.resolve()
  await turn()
  const [peer, listener] = handles
  assert.ok(peer.first && !listener.first && listener.accept && peer.read)
  let closed = 0
  server.close(() => closed++)
  server.close(() => closed++)
  await turn()
  assert.ok(peer.closed && listener.closed)
  assert.equal(closed, 0)
  listener.accept.reject(failure(995))
  await turn()
  assert.equal(closed, 0)
  peer.read.resolve({ bytes: Buffer.from('a'), peerPid: 5 }) // late authentication
  await turn()
  assert.equal(closed, 2)
})

test('disappearing, invalid and idle peers do not take down the listener or reach dispatch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { listen, handles } = harness()
  const server = listen(() => assert.fail('Unexpected client')).listen(address)
  await once(server, 'listening')
  handles[0].accept.reject(failure(232))
  await turn()
  handles[1].accept.resolve()
  await turn()
  handles[1].read.reject(failure(5))
  handles[2].accept.resolve()
  await turn()
  assert.ok(handles[0].closed && handles[1].closed && !handles[2].closed)
  t.mock.timers.tick(5000)
  await turn()
  assert.ok(handles[2].closed && handles[3].accept)
  await new Promise(resolve => server.close(resolve))
})

test('pending writes are serialized and socket close waits for both completions', async () => {
  const { connect, handles } = harness({ hold: true })
  const socket = connect(address)
  const done = []
  socket.write('first', () => done.push('first'))
  socket.write('second', error => done.push(error?.code))
  await turn()
  const [h] = handles
  assert.equal(h.writes, 1)
  assert.deepEqual(done, [])
  h.write.resolve()
  await turn()
  assert.deepEqual(done, ['first'])
  assert.equal(h.writes, 2)
  socket.on('close', () => done.push('closed'))
  socket.destroy()
  h.read.reject(failure(995))
  await turn()
  assert.deepEqual(done, ['first'])
  h.write.reject(failure(995))
  await turn()
  assert.deepEqual(done, ['first', 'PRECONDITION_FAILED', 'closed'])
})

test('a stalled native write cannot grow the public queue without bound', async () => {
  const { connect, handles } = harness()
  const socket = connect(address)
  await once(socket, 'connect')
  const error = once(socket, 'error')
  for (let i = 0; i < 9; i++) socket.write(Buffer.alloc(1024 * 1024))
  assert.equal((await error)[0].code, 'PRECONDITION_FAILED')
  assert.equal(handles[0].writes, 1)
  assert.ok(handles[0].closed)
})

test('cancelling while the endpoint is busy retires retries without sending a request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { native, connect } = harness()
  let attempts = 0
  native.open = () => { attempts++; throw failure(231) }
  const socket = connect(address)
  await turn()
  const complete = closed(socket)
  socket.destroy()
  await complete
  t.mock.timers.tick(6000)
  assert.equal(attempts, 1)
})

test('native read failure after submission preserves an unknown business outcome', async () => {
  const { handles, connect } = harness()
  const request = exchangeHostFrame(address, { action: 'business' }, { createSocket: connect })
  await turn()
  assert.equal(handles[0].writes, 1)
  handles[0].read.reject(failure(5))
  await assert.rejects(request, { code: 'CONFLICT', details: { reason: 'outcome-unknown' } })
  assert.ok(handles[0].closed)
})
