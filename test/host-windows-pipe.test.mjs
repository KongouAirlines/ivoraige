import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dispatchHostAction, HOST_INTERFACE_MINOR, HOST_INTERFACE_VERSION } from '../src/host-transport.mjs'
import { createWindowsPipeServer, connectWindowsPipe, windowsPipeMissing } from '../src/host-windows-pipe.mjs'
import { windowsNative } from '../src/windows-native.mjs'
import { runWindowsProbe, windowsProbe } from './fixtures/windows-probe.mjs'

const windows = { skip: process.platform !== 'win32', timeout: 60_000 }
const address = () => `\\\\.\\pipe\\ivoraige-${randomBytes(16).toString('base64url')}`
const closeServer = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))

async function listen(onConnection = socket => socket.once('data', () => socket.end('accepted\n')), endpoint = address()) {
  const server = createWindowsPipeServer(onConnection)
  server.listen(endpoint, () => {})
  await once(server, 'listening')
  return { server, endpoint, close: () => closeServer(server) }
}

function startReadyProcess(t, executable, args) {
  const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal: t.signal })
  const stdout = []
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const completed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => stdout.push(line))
  const ready = Promise.race([
    once(lines, 'line').then(([line]) => assert.equal(line, 'ready')),
    completed.then(([code]) => { throw new Error(`Child exited before ready (${code}): ${stderr}`) }),
  ])
  t.after(() => { lines.close(); child.kill() })
  return { child, ready, completed, stdout, errors: () => stderr }
}

test('Windows pipe has an exact owner DACL and reports an actual same-user SID and PID', windows, async () => {
  let peer
  const host = await listen(socket => {
    peer = { sid: socket.peerSid, pid: socket.peerPid }
    socket.once('data', () => socket.end('accepted\n'))
  })
  try {
    const { stdout } = await runWindowsProbe('inspect-pipe', host.endpoint)
    const [sid, pid] = stdout.trim().split(':')
    assert.match(sid, /^S-1-/)
    assert.ok(Number(pid) > 0)
    assert.deepEqual(peer, { sid, pid: Number(pid) })
  } finally { await host.close() }
})

test('Windows native DACL rejects a different anonymous TokenUser before Node dispatch', windows, async () => {
  let calls = 0
  const host = await listen(() => calls++)
  try {
    const { stdout } = await runWindowsProbe('anonymous-denied', host.endpoint)
    assert.equal(stdout.trim(), 'S-1-5-7:ERROR_ACCESS_DENIED')
    assert.equal(calls, 0)
  } finally { await host.close() }
})

for (const descriptor of ['foreign-ace', 'unprotected']) {
  test(`Windows client rejects an invalid pipe DACL (${descriptor}) before sending any frame`, windows, async t => {
    const endpoint = address()
    const probe = startReadyProcess(t, windowsProbe, ['reject-server', endpoint, descriptor])
    await probe.ready
    const client = connectWindowsPipe(endpoint)
    t.after(() => client.destroy())
    const connected = once(client, 'connect')
    client.write('must-not-be-transmitted\n')
    await assert.rejects(connected, { code: 'PRECONDITION_FAILED' })
    assert.equal((await probe.completed)[0], 0, probe.errors())
    assert.deepEqual(probe.stdout, ['ready', 'no-data'])
  })
}

test('Windows first-instance creation refuses a preexisting native pipe', windows, async () => {
  const first = await listen()
  const duplicate = createWindowsPipeServer(() => assert.fail('Duplicate listener accepted a peer'))
  try {
    duplicate.listen(first.endpoint, () => assert.fail('Duplicate listener became ready'))
    await assert.rejects(once(duplicate, 'listening'), { code: 'PRECONDITION_FAILED' })
  } finally { await closeServer(duplicate); await first.close() }
})

test('Windows pipe preserves multiple frames through a graceful end', windows, async () => {
  const host = await listen(socket => socket.once('data', () => {
    socket.write('accepted\n')
    socket.end('finalized\n')
  }))
  const client = connectWindowsPipe(host.endpoint)
  try {
    await once(client, 'connect')
    const reply = text(client)
    client.write('synthetic\n')
    assert.equal(await reply, 'accepted\nfinalized\n')
  } finally { client.destroy(); await host.close() }
})

test('Windows pipe releases an active peer when its host process exits abruptly', windows, async t => {
  const endpoint = address()
  const runner = fileURLToPath(new URL('./fixtures/windows-pipe-host.mjs', import.meta.url))
  const host = startReadyProcess(t, process.execPath, [runner, endpoint])
  await host.ready
  const client = connectWindowsPipe(endpoint)
  t.after(() => client.destroy())
  await once(client, 'connect')
  assert.equal(client.peerPid, host.child.pid)
  const reply = once(client, 'data')
  client.write('hold-open\n')
  assert.equal((await reply)[0].toString(), 'holding\n')
  const disconnected = new Promise(resolve => client.once('close', resolve))
  client.on('error', () => {}) // A broken OS pipe may be surfaced as a socket error.
  assert.equal(host.child.kill(), true)
  await host.completed
  await disconnected
  assert.equal(client.destroyed, true)
  const replacement = await listen(undefined, endpoint)
  await replacement.close()
})

test('Windows pipe exchanges independent frames over concurrent connections', windows, async () => {
  const host = await listen(socket => {
    let frame = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      frame += chunk
      if (frame.endsWith('\n')) socket.end(frame)
    })
  })
  const clients = Array.from({ length: 24 }, () => connectWindowsPipe(host.endpoint))
  try {
    await Promise.all(clients.map(async (client, i) => {
      await once(client, 'connect')
      const reply = text(client)
      const frame = `peer-${i}:${'x'.repeat(1024)}\n`
      client.write(frame)
      assert.equal(await reply, frame)
    }))
  } finally { for (const client of clients) client.destroy(); await host.close() }
})

test('Windows native pipe streams more than 8 MiB with write backpressure', windows, async () => {
  const payload = Buffer.alloc(9 * 1024 * 1024, 0x61)
  const host = await listen(socket => socket.once('data', async () => {
    try {
      for (let offset = 0; offset < payload.length; offset += 512 * 1024)
        await new Promise((resolve, reject) => socket.write(payload.subarray(offset, offset + 512 * 1024),
          error => error ? reject(error) : resolve()))
      socket.end()
    } catch (error) { socket.destroy(error) }
  }))
  const client = connectWindowsPipe(host.endpoint)
  let received = 0
  client.on('data', chunk => { received += chunk.length; assert.ok(chunk.every(byte => byte === 0x61)) })
  try {
    await once(client, 'connect')
    const ended = once(client, 'end')
    client.write('go\n')
    await ended
    assert.equal(received, payload.length)
  } finally { client.destroy(); await host.close() }
})

test('only a missing pipe permits the Windows launch probe to proceed', () => {
  for (const win32 of [2, 3, 5, 109, 121, 231, 232, 233]) {
    const native = { open() { throw Object.assign(new Error(), { win32 }) } }
    assert.equal(windowsPipeMissing(address(), native), win32 === 2)
  }
  const handle = {}
  let released
  assert.equal(windowsPipeMissing(address(), {
    open: () => ({ handle }), close: peer => { released = peer },
  }), false)
  assert.equal(released, handle)
})

test('Windows retired pipe reports owner-unreachable rather than a permission failure', windows, async () => {
  const host = await listen()
  await host.close()
  const client = connectWindowsPipe(host.endpoint)
  try {
    await assert.rejects(once(client, 'connect'),
      { code: 'CONFLICT', details: { reason: 'owner-unreachable' } })
  } finally { client.destroy() }
})

test('Windows native close promptly drains peers while accepts race with shutdown', windows, async () => {
  const host = await listen(socket => socket.once('data', () => {}))
  const accepted = once(host.server, 'connection')
  const first = connectWindowsPipe(host.endpoint)
  await once(first, 'connect')
  first.write('established\n')
  const [peer] = await accepted
  const sockets = [first, ...Array.from({ length: 24 }, () => connectWindowsPipe(host.endpoint))]
  const connected = new Set([first])
  const closed = sockets.map(socket => new Promise(resolve => {
    socket.on('error', () => {}) // A racing connect may lose to listener shutdown.
    socket.once('connect', () => { connected.add(socket); socket.write('racing\n') })
    socket.once('close', resolve)
  }))
  let deadline
  try {
    await host.close()
    assert.equal(peer.destroyed, true)
    // Only OS connections made by the close callback can hold an accepted handle.
    const liveAtClose = closed.filter((_, i) => connected.has(sockets[i]))
    for (const socket of sockets) if (!connected.has(socket)) socket.destroy()
    await Promise.race([
      Promise.all(liveAtClose),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('A native peer survived close acknowledgment')), 1000) }),
    ])
    await Promise.all(closed)
    assert.ok(sockets.every(socket => socket.destroyed))
    const replacement = await listen(undefined, host.endpoint)
    await replacement.close()
  } finally { clearTimeout(deadline); for (const socket of sockets) socket.destroy(); await host.close() }
})

test('Windows same-SID native transport works without SeImpersonatePrivilege', windows, async () => {
  const runner = fileURLToPath(new URL('./fixtures/windows-pipe-unprivileged.mjs', import.meta.url))
  const { stdout } = await runWindowsProbe('without-impersonation-privilege', process.execPath, runner)
  assert.match(stdout, /same-SID-without-SeImpersonatePrivilege/)
})

test('Windows preconnect write queue is bounded before native traffic', windows, async () => {
  const client = connectWindowsPipe(address())
  const failure = once(client, 'error')
  for (let i = 0; i < 10 && !client.destroyed; i++) client.write(Buffer.alloc(1024 * 1024, 120))
  assert.equal((await failure)[0].code, 'PRECONDITION_FAILED')
  assert.equal(client.destroyed, true)
})

test('Windows native transport uses literal installation paths without spawning a helper', windows, async () => {
  const root = await mkdtemp(join(tmpdir(), "ivoraige [pipe]' 目录-"))
  try {
    for (const relative of ['src/host-windows-pipe.mjs', 'src/windows-native.mjs', 'src/host-artifacts.mjs', 'src/errors.mjs', 'src/host-permissions.mjs', 'src/host-windows-acl.mjs',
      `dist/host/win32-${process.arch}/ivoraige.node`, 'test/fixtures/windows-pipe-shell-free.mjs']) {
      const target = join(root, relative)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(fileURLToPath(new URL(`../${relative}`, import.meta.url)), target)
    }
    const runner = join(root, 'test/fixtures/windows-pipe-shell-free.mjs')
    const { stdout } = await promisify(execFile)(process.execPath, [runner],
      { cwd: root, windowsHide: true, timeout: 15_000, maxBuffer: 8192 })
    assert.equal(stdout.trim(), 'literal-path-without-subprocesses')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a slow native reader can consume the queued last frame after server close', windows, async () => {
  const payload = Buffer.alloc(48 * 1024, 0x61)
  const finished = Promise.withResolvers()
  const host = await listen(socket => socket.once('data', () => {
    socket.on('close', finished.resolve)
    socket.end(payload)
  }))
  // Deliberately keep the peer's first read out of the kernel until close.
  const native = windowsNative()
  const { handle } = native.open(host.endpoint, false, false)
  try {
    await native.write(handle, Buffer.from('start\n'))
    await finished.promise
    const { bytes } = await native.read(handle)
    assert.deepEqual(bytes, payload)
  } finally { native.close(handle); await host.close() }
})

for (const outcome of ['write completion', 'delivery timeout']) {
  test(`Windows single-frame business reply holds its slot until ${outcome}`, { ...windows, timeout: 10_000 }, async t => {
    const native = windowsNative()
    const capability = randomBytes(32).toString('base64url')
    const state = { dataDomainRef: 'test-domain', generation: 'test-generation', storeOwnership: 'held', acceptingBusiness: true }
    const result = { text: 'x'.repeat(512 * 1024) }
    const expected = Buffer.from(`${JSON.stringify({ ok: true, result })}\n`)
    const handled = Promise.withResolvers()
    let occupied = 0
    let dispatch
    const host = await listen(socket => {
      const request = createInterface({ input: socket })
      request.once('line', line => {
        request.close()
        dispatch = dispatchHostAction(socket, JSON.parse(line), {
          dataDomainRef: state.dataDomainRef, generation: state.generation, capability, getState: () => state,
          handleBusiness: () => { handled.resolve(socket); return result },
          acquireBusiness: () => { occupied++; return () => { occupied-- } },
        })
      })
    })
    let handle
    try {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      handle = native.open(host.endpoint, false, false).handle
      await native.write(handle, Buffer.from(`${JSON.stringify({
        interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR, requestId: 'single-frame',
        expectedGeneration: state.generation, capability, action: 'business', params: { method: 'test', input: {} },
      })}\n`))
      const socket = await handled.promise
      const closed = once(socket, 'close', { signal: t.signal })
      // Leave the kernel's inbound queue unread. The reply exceeds the 64 KiB pipe buffer.
      await nextTurn()
      assert.equal(socket.writableLength, expected.length)
      assert.equal(occupied, 1, 'The pending Win32 write still owns a business slot')
      t.mock.timers.tick(29_999)
      assert.equal(occupied, 1)
      assert.equal(socket.destroyed, false)
      if (outcome === 'write completion') {
        const chunks = []
        for (let remaining = expected.length; remaining > 0;) {
          const { bytes } = await native.read(handle)
          assert.ok(bytes.length > 0, 'The pipe closed before delivering the complete reply')
          chunks.push(bytes)
          remaining -= bytes.length
        }
        assert.deepEqual(Buffer.concat(chunks), expected)
      } else t.mock.timers.tick(1)
      await dispatch
      await closed
      assert.equal(occupied, 0)
    } finally {
      if (handle) native.close(handle)
      await host.close()
      await dispatch
      t.mock.timers.reset()
    }
    const replacement = await listen(undefined, host.endpoint)
    await replacement.close()
  })
}

test('terminating a Worker with a pending listener, read and write releases the pipe', windows, async t => {
  const endpoint = address()
  for (const withClient of [false, true, true]) {
    const worker = new Worker(new URL('./fixtures/windows-pipe-worker.mjs', import.meta.url), { workerData: endpoint })
    let client
    try {
      assert.deepEqual(await once(worker, 'message', { signal: t.signal }), ['ready'])
      if (withClient) {
        const pending = once(worker, 'message', { signal: t.signal })
        client = connectWindowsPipe(endpoint)
        client.write('hold\n')
        assert.deepEqual(await pending, ['pending'])
      }
    } finally {
      await worker.terminate()
      client?.destroy()
    }
    const replacement = await listen(undefined, endpoint)
    await replacement.close()
  }
})
