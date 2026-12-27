// SPDX-License-Identifier: MIT
import { EventEmitter } from 'node:events'
import { Duplex } from 'node:stream'
import { KernelError } from './errors.mjs'
import { windowsNative } from './windows-native.mjs'

const MAX_BYTES = 1024 * 1024
const MAX_PEERS = 64
const unavailable = () => new KernelError('PRECONDITION_FAILED',
  'The Windows owner transport could not verify its OS security boundary',
  { reason: 'owner-permissions-unverified' })
const unreachable = () => new KernelError('CONFLICT', 'Host owner is unreachable',
  { reason: 'owner-unreachable' })
const disconnected = error => [109, 232, 233].includes(error?.win32)

// The native layer holds the handle and OVERLAPPED memory until each completion.
// JS tracks the same operations so close acknowledgements cannot run ahead.
class PipeSocket extends Duplex {
  constructor(native) {
    super({ allowHalfOpen: false })
    this.native = native
    this.inflight = new Set()
    this.on('error', () => {})
  }
  track(promise) {
    this.inflight.add(promise)
    return promise.finally(() => this.inflight.delete(promise))
  }
  connect(address, deadline) {
    if (this.destroyed) return
    try {
      const peer = this.native.open(address, false, false)
      this.handle = peer.handle
      this.peerSid = peer.peerSid
      this.peerPid = peer.peerPid
    } catch (error) {
      if (error.win32 === 231 && performance.now() < deadline) {
        this.retry = setTimeout(() => this.connect(address, deadline), 10)
        return
      }
      this.destroy([2, 3, 121, 231].includes(error.win32) || disconnected(error) ? unreachable() : unavailable())
      return
    }
    this.activate()
    this.emit('connect')
  }
  async accept(peer, connected) {
    this.serverSide = true
    this.handle = peer.handle
    this.peerSid = peer.peerSid
    const timer = setTimeout(() => this.destroy(), 5000)
    try {
      // read() verifies the token on the first byte before JS sees a connection.
      const { bytes, peerPid } = await this.track(this.native.read(this.handle))
      if (this.destroyed) return
      if (!peerPid || bytes.length !== 1) { this.destroy(); return }
      this.peerPid = peerPid
      this.push(bytes)
    } catch { this.destroy(); return }
    finally { clearTimeout(timer) }
    this.activate()
    connected(this)
  }
  activate() {
    this.active = true
    this._read()
    this.pending?.()
  }
  _read() {
    if (this.active && !this.reading && !this.destroyed) void this.receive()
  }
  async receive() {
    this.reading = true
    try {
      while (!this.destroyed) {
        const { bytes } = await this.track(this.native.read(this.handle))
        if (this.destroyed) return
        if (!bytes.length) break
        if (!this.push(bytes)) return
      }
    } catch (error) {
      if (!disconnected(error)) { this.destroy(unavailable()); return }
    } finally { this.reading = false }
    if (!this.destroyed) {
      this.push(null)
      if (!this.listenerCount('data') && !this.listenerCount('readable')) this.resume()
    }
  }
  write(chunk, encoding, callback) {
    const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk,
      typeof encoding === 'string' ? encoding : undefined)
    if (this.writableLength + size > 8 * MAX_BYTES) {
      const error = unavailable()
      this.destroy(error)
      const done = typeof encoding === 'function' ? encoding : callback
      done?.(error)
      return false
    }
    return super.write(chunk, encoding, callback)
  }
  _write(chunk, encoding, callback) {
    if (chunk.length > MAX_BYTES) { callback(unavailable()); return }
    if (!chunk.length) { callback(); return }
    if (!this.active) {
      this.pending = error => {
        this.pending = null
        if (error) callback(error)
        else this._write(chunk, encoding, callback)
      }
      return
    }
    this.send(chunk).then(() => callback(), () => callback(unavailable()))
  }
  async send(chunk) {
    await this.track(this.native.write(this.handle, chunk))
  }
  _final(callback) {
    // Finish only after all writes complete. CloseHandle lets the reader
    // consume queued bytes. DisconnectNamedPipe would discard unread data.
    callback()
    if (this.serverSide) this.destroy()
  }
  _destroy(error, callback) {
    clearTimeout(this.retry)
    this.pending?.(error ?? unavailable())
    try { if (this.handle) this.native.close(this.handle) }
    catch { error ??= unavailable() }
    Promise.allSettled(this.inflight).then(() => callback(error))
  }
}

class PipeServer extends EventEmitter {
  constructor(onConnection, native) {
    super()
    this.native = native
    this.peers = new Set()
    this.on('error', () => {})
    this.on('connection', onConnection)
  }
  listen(address, callback) {
    if (callback) this.once('listening', callback)
    this.listener = this.acceptLoop(address)
    return this
  }
  async acceptLoop(address) {
    // EventEmitter callers attach error/listening listeners after listen().
    await Promise.resolve()
    if (this.closing) return
    try {
      this.pending = this.native.open(address, true, true)
      this.emit('listening')
      while (!this.closing) {
        let gone = false
        try { await this.native.accept(this.pending.handle) }
        catch (error) {
          // A peer can open and close between CreateNamedPipe and ConnectNamedPipe.
          if (!disconnected(error)) throw error
          gone = true
        }
        if (this.closing) break
        const peer = this.pending
        // Maintain at least one live instance continuously, including the
        // interval between accepting a client and authenticating its token.
        this.pending = this.native.open(address, true, false)
        if (gone || this.peers.size >= MAX_PEERS) { this.native.close(peer.handle); continue }
        const socket = new PipeSocket(this.native)
        this.peers.add(socket)
        socket.once('close', () => this.peers.delete(socket))
        void socket.accept(peer, client => {
          if (!this.closing) this.emit('connection', client)
          else client.destroy()
        })
      }
    } catch {
      if (!this.closing) {
        this.close()
        this.emit('error', unavailable())
      }
    }
  }
  close(callback) {
    this.closing ??= Promise.resolve().then(async () => {
      if (this.pending) this.native.close(this.pending.handle)
      await Promise.all([this.listener, ...Array.from(this.peers, socket => new Promise(resolve => {
        socket.once('close', resolve)
        socket.destroy()
      }))])
    })
    this.closing.then(() => callback?.(), () => callback?.(unavailable()))
    return this
  }
}

// Keep injection at the adapter boundary for cross-platform fault tests.
export function windowsPipeAdapter(native) {
  return {
    listen: onConnection => new PipeServer(onConnection, native),
    connect(address) {
      const socket = new PipeSocket(native)
      const deadline = performance.now() + 5000
      queueMicrotask(() => socket.connect(address, deadline))
      return socket
    },
  }
}

export function createWindowsPipeServer(onConnection) {
  return windowsPipeAdapter(windowsNative()).listen(onConnection)
}

export function connectWindowsPipe(address) {
  return windowsPipeAdapter(windowsNative()).connect(address)
}

// A busy or inaccessible pipe is not absent. Never send a frame here.
export function windowsPipeMissing(address, native = windowsNative()) {
  let peer
  try { peer = native.open(address, false, false) }
  catch (error) { return error.win32 === 2 } // ERROR_FILE_NOT_FOUND
  native.close(peer.handle)
  return false
}
