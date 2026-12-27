import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, createConnection } from 'node:net'
import { chmod, lstat, readFile, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { hostErrorDetails } from './host-error-details.mjs'
import { ERROR_STATUSES, KernelError } from './errors.mjs'
import { assertPrivateDirectory, assertPrivateFile, createPrivateFile, ensurePrivateDirectory } from './host-permissions.mjs'

import { createWindowsPipeServer, connectWindowsPipe, windowsPipeMissing } from './host-windows-pipe.mjs'

import { hostSocketDirectory, releaseHostSocketDirectory } from './host-socket-directory.mjs'
import { acquireRegistryLockBounded } from './host-domain.mjs'

export const HOST_INTERFACE_VERSION = 'HostControl@1'
export const HOST_INTERFACE_MINOR = 0
const MAX_FRAME = 1024 * 1024
const MAX_FAILURE_DETAILS = MAX_FRAME - 256 // Fixed error envelope and terminating LF.
// Bound an entire business result independently of the one-megabyte wire frame.
const MAX_RESPONSE = 32 * 1024 * 1024
const TRANSFER_CHUNK = 512 * 1024
// Bound delivery after business completes, not the duration of business itself.
const TRANSFER_TIMEOUT_MS = 30_000
const MAX_CONNECTIONS = 64
const MAX_BUSINESS_CONNECTIONS = 56
const CONNECT_TIMEOUT_MS = 5000
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/)
const shape = fields => z.object(fields).strict()
const empty = shape({})
const binding = z.string().regex(/^[a-f0-9]{64}$/)
const installId = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
const count = z.number().int().min(0).max(0x7fffffff).nullable()
const summaryShape = shape({
  dataDomainRef: id, registrationId: id, generation: id, requestId: id,
  lifetime: z.literal('resident'), storeOwnership: z.literal('held'),
  ownerPid: z.number().int().min(1).max(0x7fffffff),
  status: z.enum(['starting', 'ready', 'draining', 'stopping', 'failed']),
  mcp: shape({ available: z.boolean(), enabled: z.boolean(), busy: z.boolean() }).nullable(),
  running: count, queued: count,
}).refine(value => value.status === 'ready' ||
  value.mcp === null && value.running === null && value.queued === null)
const shellMcpInput = shape({ enabled: z.boolean() })
const shellMcpReply = shape({ generation: id, requestId: id, enabled: z.boolean() })
const actions = {
  shellMcp: shape({ dataDomainRef: id, registrationId: id, enabled: z.boolean() }),
  summary: shape({ dataDomainRef: id, registrationId: id }),
  state: empty,
  drain: shape({ budgetMs: z.number().int().min(1).max(120_000) }),
  exit: shape({ budgetMs: z.number().int().min(1).max(120_000), maintenance: binding.optional() }),
  operation: shape({ operationId: id }),
  ownerBootstrap: empty,
  transportInfo: empty,
  prepareForceExit: shape({ operationId: id }),
  forceExit: shape({ operationId: id, challengeId: id, acknowledgeUnknownOutcome: z.literal(true) }),
  business: shape({ method: id, input: z.unknown() }),
  'mcp.describe': empty,
  'mcp.call': shape({ name: id, input: z.unknown() }),
  'mcp.read': shape({ name: id, uri: z.string().min(1).max(2048), variables: z.record(z.string(), z.string().max(2048)) }),
}
const requestShape = shape({ interfaceVersion: z.string(), minor: z.number().int(), requestId: id,
  action: z.string(), expectedGeneration: id, params: z.unknown(), capability: z.string().min(1).optional(),
  expectedProcess: id.optional(), acceptTransfer: z.literal('base64-json').optional() })
const exitAcceptance = shape({ accepted: z.literal(true), generation: id, operationId: id, requestId: id })
const finalization = shape({ type: z.literal('host.finalized'), dataDomainRef: id, generation: id,
  operationId: id, requestId: id, storeOwnership: z.literal('released') })
const attachShape = shape({ interfaceVersion: z.string(), minor: z.number().int(), requestId: id,
  action: z.literal('attach'), params: shape({ dataDomainRef: id, requiredLifetime: z.enum(['resident', 'ephemeral']),
    maintenance: shape({ binding, closed: z.boolean() }).optional() }),
  capability: z.string().min(1).optional() })
const fail = (code, reason, message = reason) => new KernelError(code, message, { reason })
const validVersion = frame => {
  if (frame.interfaceVersion !== HOST_INTERFACE_VERSION || frame.minor !== HOST_INTERFACE_MINOR)
    throw new KernelError('PRECONDITION_FAILED', 'Unsupported host control interface',
      { reason: 'interface-version-unsupported', supportedMinors: [HOST_INTERFACE_MINOR] })
}
const hashedName = domain => createHash('sha256').update(domain).digest('hex').slice(0, 24)
const recordPath = (directory, domain) => join(directory, `host-${hashedName(domain)}.json`)
const capabilityPath = (directory, domain, generation) =>
  join(directory, `host-${hashedName(domain)}-${hashedName(generation)}.cap`)

function checkRecord(value, dataDomainRef) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !['dataDomainRef', 'generation', 'lifetime', 'address', 'kind'].every(k => Object.hasOwn(value, k)) ||
    Object.keys(value).some(k => !['dataDomainRef', 'generation', 'lifetime', 'address', 'kind', 'installId'].includes(k)) ||
    (value.installId !== undefined && !installId.safeParse(value.installId).success) ||
    value.dataDomainRef !== dataDomainRef || !id.safeParse(value.generation).success ||
    !['resident', 'ephemeral'].includes(value.lifetime) ||
    (value.lifetime === 'ephemeral'
      ? value.address !== null || value.kind !== 'in-process'
      : typeof value.address !== 'string' || value.address.length > 256 ||
        value.kind !== (process.platform === 'win32' ? 'pipe-capability' : 'unix-socket')))
    throw fail('CONFLICT', 'owner-unreachable', 'Host discovery record cannot be verified')
  return value
}

async function readRecord(directory, dataDomainRef) {
  await assertPrivateDirectory(directory)
  const file = recordPath(directory, dataDomainRef)
  try {
    await assertPrivateFile(file)
    if ((await lstat(file)).size > 4096) throw fail('CONFLICT', 'owner-unreachable')
    return checkRecord(JSON.parse(await readFile(file, 'utf8')), dataDomainRef)
  } catch (error) {
    if (error.code === 'ENOENT') throw fail('NOT_FOUND', 'owner-absent', 'No host owner is registered')
    if (error instanceof KernelError) throw error
    throw fail('CONFLICT', 'owner-unreachable', 'Host discovery record cannot be verified')
  }
}

export function installationBinding({ root, installId, revision }) {
  return createHash('sha256').update(JSON.stringify([resolve(root), installId, revision])).digest('hex')
}

// Consult only published markers. Do not touch another installation's store,
// attach to its owner or read its capability just to learn who started it.
export async function installedOwners({ directory, domains }, selected) {
  if (!directory) return []
  const names = new Set((await readdir(directory)).filter(name => /^host-[a-f0-9]{24}\.json$/.test(name)))
  const owners = []
  for (const domain of domains) {
    if (!names.delete(basename(recordPath(directory, domain.domainId)))) continue
    const record = await readRecord(directory, domain.domainId)
    if (record.installId !== selected) continue
    if (record.lifetime !== 'resident') throw fail('CONFLICT', 'temporary-owner')
    owners.push({ store: domain.canonicalStore, domain: domain.domainId, registration: domain.registrationId,
      generation: record.generation })
  }
  if (names.size) throw fail('CONFLICT', 'domain-registration-mismatch')
  return owners.sort((a, b) => a.domain.localeCompare(b.domain))
}

// An activation must stop for any publication, including a stale, malformed
// or temporary one. Only a missing entry in the verified registry qualifies.
export async function assertHostUnpublished(directory, dataDomainRef) {
  try { await lstat(recordPath(directory, dataDomainRef)) }
  catch (error) {
    if (error.code === 'ENOENT') return
    throw fail('CONFLICT', 'owner-unreachable')
  }
  throw fail('CONFLICT', 'maintenance-owner-published')
}

async function writeRecord(directory, record) {
  await assertPrivateDirectory(directory)
  const lease = await acquireRegistryLockBounded(directory)
  const target = recordPath(directory, record.dataDomainRef)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await createPrivateFile(temporary, `${JSON.stringify(record)}\n`)
    await rename(temporary, target)
    await assertPrivateFile(target)
  } finally {
    try { await rm(temporary, { force: true }) }
    finally { lease.release() }
  }
}

async function removeOwnedRecord(directory, record) {
  await assertPrivateDirectory(directory)
  // The store lease is already released during exit. Serialize the entire
  // read/check/unlink with publication so an old generation cannot remove a
  // replacement owner's record between the check and the unlink.
  const lease = await acquireRegistryLockBounded(directory)
  try {
    const existing = await readRecord(directory, record.dataDomainRef)
    if (existing.generation === record.generation && existing.address === record.address)
      await rm(recordPath(directory, record.dataDomainRef))
  } catch (error) { if (error.code !== 'NOT_FOUND') throw error }
  finally { lease.release() }
}

export function formatHostFailure(error, request) {
  const code = error instanceof KernelError && Object.hasOwn(ERROR_STATUSES, error.code) ? error.code : 'INTERNAL'
  const details = hostErrorDetails(code, code === 'INTERNAL' ? undefined : error.details, request, MAX_FAILURE_DETAILS)
  if (details.reason === 'interface-version-unsupported') details.supportedMinors = [HOST_INTERFACE_MINOR]
  return { ok: false, apiVersion: '2.0', error: { code, message: 'Host control request failed', details } }
}

function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const aa = Buffer.from(a), bb = Buffer.from(b)
  return aa.length === bb.length && timingSafeEqual(aa, bb)
}

function frameSocket(socket, payload, { timeoutMs, timeoutReason = 'owner-unreachable', invalidFrameReason = 'invalid-request', socketErrorReason, signal,
  allowTransfer = false, checkAcceptance } = {}) {
  return new Promise((resolveFrame, reject) => {
    let buffered = Buffer.alloc(0), transfer, received = 0, accepted, receipt
    const chunks = []
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => socket.destroy(fail('CONFLICT', timeoutReason)), timeoutMs)
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); socket.off('data', data); socket.off('error', error); socket.off('end', end); socket.off('close', closed) }
    // Exit is the only action with two replies on one authenticated stream.
    // Losing the receipt cannot undo a verified acceptance.
    const rejectFrame = cause => { cleanup(); if (accepted) resolveFrame(accepted); else reject(cause) }
    // Native transport failures are KernelErrors, not necessarily network errno.
    // Once waiting for a reply, any local transport failure leaves delivery
    // uncertain. Keep received failure frames and local input errors separate.
    const error = cause => rejectFrame(socketErrorReason
      ? fail('CONFLICT', signal?.aborted ? 'request-cancelled' : socketErrorReason) : cause)
    const closed = () => error(fail('CONFLICT', timeoutReason))
    const end = () => {
      if (!accepted || receipt === undefined) return closed()
      cleanup()
      resolveFrame({ ok: true, result: { ...accepted.result, receipt } })
    }
    const abort = () => socket.destroy(fail('CONFLICT', 'request-cancelled'))
    const invalidFrame = () => fail(invalidFrameReason === 'invalid-request' ? 'INVALID_ARGUMENT' : 'CONFLICT', invalidFrameReason)
    const data = chunk => {
      if (receipt !== undefined) { rejectFrame(invalidFrame()); return }
      buffered = Buffer.concat([buffered, chunk])
      while (true) {
        const newline = buffered.indexOf(10)
        if (newline < 0) {
          if (buffered.length > MAX_FRAME) socket.destroy(invalidFrame())
          return
        }
        if (newline + 1 > MAX_FRAME) { socket.destroy(invalidFrame()); return }
        let parsed
        try { parsed = JSON.parse(buffered.subarray(0, newline).toString('utf8')) }
        catch { rejectFrame(invalidFrame()); return }
        buffered = buffered.subarray(newline + 1)
        if (accepted) {
          if (buffered.length) { rejectFrame(invalidFrame()); return }
          // Do not let packet boundaries decide whether trailing data is
          // accepted. Require an orderly EOF within the existing deadline.
          receipt = parsed
          return
        }
        if (checkAcceptance && parsed?.ok === true) {
          if (Object.keys(parsed).length !== 2 || !Object.hasOwn(parsed, 'result') || !checkAcceptance(parsed.result)) {
            rejectFrame(invalidFrame()); return
          }
          accepted = parsed
          continue // The receipt may share a read or arrive in a later read.
        }
        if (!transfer) {
          if (allowTransfer && parsed?.ok === true && parsed.transfer) {
            const info = parsed.transfer
            if (Object.keys(parsed).length !== 2 || !info || typeof info !== 'object' || Array.isArray(info) ||
              Object.keys(info).sort().join(',') !== 'bytes,chunks,encoding' || info.encoding !== 'base64-json' ||
              !Number.isSafeInteger(info.bytes) || info.bytes <= MAX_FRAME || info.bytes > MAX_RESPONSE ||
              !Number.isSafeInteger(info.chunks) || info.chunks !== Math.ceil(info.bytes / TRANSFER_CHUNK)) {
              rejectFrame(invalidFrame()); return
            }
            transfer = info
            continue
          }
          // A legacy exit client consumes only its first reply.
          if (buffered.length && !(payload?.action === 'exit' && parsed?.ok && parsed.result?.accepted === true)) {
            rejectFrame(invalidFrame()); return
          }
          cleanup(); resolveFrame(parsed); return
        }
        const expected = Math.min(TRANSFER_CHUNK, transfer.bytes - received)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          Object.keys(parsed).sort().join(',') !== 'data,index' || parsed.index !== chunks.length ||
          typeof parsed.data !== 'string' || parsed.data.length !== Math.ceil(expected / 3) * 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed.data)) {
          rejectFrame(invalidFrame()); return
        }
        const bytes = Buffer.from(parsed.data, 'base64')
        if (bytes.length !== expected) { rejectFrame(invalidFrame()); return }
        chunks.push(bytes); received += bytes.length
        if (received === transfer.bytes) {
          if (buffered.length || chunks.length !== transfer.chunks) { rejectFrame(invalidFrame()); return }
          try { parsed = JSON.parse(Buffer.concat(chunks, received).toString('utf8')) }
          catch { rejectFrame(invalidFrame()); return }
          cleanup(); resolveFrame(parsed); return
        }
      }
    }
    socket.on('data', data).once('error', error).once('end', end).once('close', closed)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) { abort(); return }
    if (payload !== undefined) {
      const bytes = Buffer.from(`${JSON.stringify(payload)}\n`)
      if (bytes.length > MAX_FRAME) { rejectFrame(fail('INVALID_ARGUMENT', 'invalid-request')); return }
      socket.write(bytes)
    }
  })
}

const guardedSockets = new WeakSet()
function guardSocket(socket) {
  if (guardedSockets.has(socket)) return
  guardedSockets.add(socket)
  socket.on('error', () => socket.destroy())
}

async function sendFrame(socket, frame, { allowTransfer = false } = {}) {
  // A handler has already run. Failure to deliver its result must never be
  // described as invalid input with no side effects.
  let bytes
  try {
    if (frame.ok === true && frame.result === undefined) throw new Error('Missing result')
    bytes = Buffer.from(`${JSON.stringify(frame)}\n`)
  } catch { throw fail('CONFLICT', 'outcome-unknown') }
  if (bytes.length > MAX_FRAME && !allowTransfer) throw fail('CONFLICT', 'outcome-unknown')
  if (bytes.length > MAX_RESPONSE) throw fail('CONFLICT', 'response-too-large')
  // One frame can exceed the kernel pipe buffer. A stalled single-frame
  // response must retain its business slot and expire just like a transfer.
  const timeout = setTimeout(() => socket.destroy(), TRANSFER_TIMEOUT_MS)
  const write = wire => new Promise((resolveWrite, rejectWrite) => {
    let settled = false
    const closed = () => done(fail('CONFLICT', 'outcome-unknown'))
    const done = error => {
      if (settled) return
      settled = true
      socket.off('close', closed)
      if (error) rejectWrite(error)
      else resolveWrite()
    }
    if (socket.destroyed) { closed(); return }
    socket.once('close', closed)
    try { socket.write(wire, done) } catch (error) { done(error) }
  })
  try {
    if (bytes.length <= MAX_FRAME) await write(bytes)
    else {
      await write(Buffer.from(`${JSON.stringify({ ok: true, transfer: { encoding: 'base64-json', bytes: bytes.length,
        chunks: Math.ceil(bytes.length / TRANSFER_CHUNK) } })}\n`))
      for (let offset = 0, index = 0; offset < bytes.length; offset += TRANSFER_CHUNK, index++) {
        const part = bytes.subarray(offset, offset + TRANSFER_CHUNK)
        const wire = Buffer.from(`${JSON.stringify({ index, data: part.toString('base64') })}\n`)
        if (wire.length > MAX_FRAME) throw fail('CONFLICT', 'outcome-unknown')
        await write(wire)
      }
    }
    socket.end()
  } catch { socket.destroy() }
  finally { clearTimeout(timeout) }
}

function writeFrame(socket, frame) {
  const bytes = Buffer.from(`${JSON.stringify(frame)}\n`)
  if (bytes.length > MAX_FRAME) throw fail('INVALID_ARGUMENT', 'invalid-request')
  socket.write(bytes)
}

export function validateHostRequest(value) {
  const base = requestShape.safeParse(value)
  if (!base.success || !Object.hasOwn(actions, base.data.action)) throw fail('INVALID_ARGUMENT', 'invalid-request')
  validVersion(base.data)
  const params = actions[base.data.action].safeParse(base.data.params)
  if (!params.success) throw fail('INVALID_ARGUMENT', 'invalid-request')
  const boundProcess = base.data.action === 'shellMcp' || params.data.maintenance !== undefined
  if (boundProcess ? !base.data.expectedProcess : base.data.expectedProcess && base.data.action !== 'exit')
    throw fail('INVALID_ARGUMENT', 'invalid-request')
  if (base.data.acceptTransfer && !['business', 'mcp.describe', 'mcp.call', 'mcp.read'].includes(base.data.action))
    throw fail('INVALID_ARGUMENT', 'invalid-request')
  const method = params.data.method ?? params.data.name
  if (['__proto__', 'prototype', 'constructor'].includes(method)) throw fail('INVALID_ARGUMENT', 'invalid-request')
  return { ...base.data, params: params.data }
}

export function validateHostAttach(value) {
  const parsed = attachShape.safeParse(value)
  if (!parsed.success) throw fail('INVALID_ARGUMENT', 'invalid-request')
  validVersion(parsed.data)
  return parsed.data
}

// A protected owner transport is deliberately separate from HTTP and MCP.
// The host bootstrap must already own the canonical store lock before start().
// POSIX uses kernel-enforced private directory/socket DAC; Windows uses a
// current-SID native pipe DACL plus verified server/client token identities.
// The per-generation 256-bit capability remains a second, generation-bound check.
// Ephemeral owners publish only a protected marker, never a connectable IPC.
export function createHostTransport({ directory, dataDomainRef, registrationId, generation, lifetime,
  getState, handleControl, handleBusiness, session, getSession = () => session,
  getInfo = () => ({}), getSummary, waitForAttempt, installation, assertIdle } = {}) {
  if (!id.safeParse(dataDomainRef).success || (registrationId !== undefined && !id.safeParse(registrationId).success) || !id.safeParse(generation).success ||
    !['resident', 'ephemeral'].includes(lifetime) || typeof getState !== 'function' ||
    (lifetime === 'resident' && typeof handleControl !== 'function'))
    throw fail('INVALID_ARGUMENT', 'invalid-request')
  directory = resolve(directory)
  let server, record, capability, closing, socketDirectory, closed = false
  const ownerProcess = { pid: process.pid, runtimeStartTimeMs: Math.floor(performance.timeOrigin), nonce: randomUUID() }
  const sockets = new Set()
  const exitWaiters = new Map()
  const finalizedSockets = new Set()
  const removeExitWaiter = socket => {
    for (const [operationId, peers] of exitWaiters) {
      peers.delete(socket)
      if (!peers.size) exitWaiters.delete(operationId)
    }
  }
  let activeBusiness = 0
  const acquireBusiness = () => {
    if (activeBusiness >= MAX_BUSINESS_CONNECTIONS) throw fail('PRECONDITION_FAILED', 'host-busy')
    activeBusiness++
    let released = false
    return () => { if (!released) { released = true; activeBusiness-- } }
  }

  const publication = installation ? { installId: installation.installId } : {}
  const checkMaintenance = (identity, closed) => {
    if (!installation || installationBinding(installation) !== identity || lifetime !== 'resident' ||
        activeBusiness || !assertIdle) throw fail('CONFLICT', 'maintenance-owner-busy')
    assertIdle(closed)
  }

  async function handle(socket) {
    try {
      const hello = await frameSocket(socket, undefined, { timeoutMs: 5000 })
      if (hello?.action !== 'attach') {
        await dispatchHostAction(socket, hello, { dataDomainRef, generation, capability,
          getState, handleControl, handleBusiness, getSession, getInfo, onAcceptedExit, acquireBusiness,
          ownerProcess, registrationId, getSummary, checkMaintenance })
        return
      }
      const parsed = validateHostAttach(hello)
      if (parsed.params.dataDomainRef !== dataDomainRef) throw fail('CONFLICT', 'stale-generation')
      if (parsed.params.requiredLifetime !== 'resident') throw fail('CONFLICT', 'temporary-owner')
      if (process.platform === 'win32' && !equalSecret(parsed.capability, capability))
        throw fail('UNAUTHORIZED', 'owner-authentication-required')
      const state = await getState()
      if (state.dataDomainRef !== dataDomainRef || state.generation !== generation ||
        state.storeOwnership !== 'held') throw fail('CONFLICT', 'owner-unreachable')
      const { maintenance } = parsed.params
      if (maintenance) checkMaintenance(maintenance.binding, maintenance.closed)
      await sendFrame(socket, { ok: true, result: { reused: true, dataDomainRef, generation,
        ...(maintenance && { idle: true }),
        supportedMinors: [HOST_INTERFACE_MINOR], supportedTransfers: ['base64-json'], state, ownerProcess, exitObservation: 1,
        ...(registrationId === undefined ? {} : { registrationId }) } })
    } catch (error) {
      try { await sendFrame(socket, formatHostFailure(error)) } catch { socket.destroy() }
    }
  }

  function onAcceptedExit(socket, result, requestId) {
    let peers = exitWaiters.get(result.operationId)
    if (!peers) exitWaiters.set(result.operationId, peers = new Map())
    peers.set(socket, requestId)
    writeFrame(socket, { ok: true, result: requestId ? { ...result, requestId } : result })
    // Preserve the finalization channel until this attempt settles; a blocked
    // attempt closes without a receipt instead of waiting for a later retry.
    if (typeof waitForAttempt === 'function') Promise.resolve().then(() => waitForAttempt()).finally(() => {
      if (peers.has(socket) && !finalizedSockets.has(socket)) socket.end()
    }).catch(() => { socket.destroy() })
  }

  async function start() {
    if (server) return record
    if (record) return record
    if (closed) throw fail('PRECONDITION_FAILED', 'owner-unavailable')
    await assertPrivateDirectory(directory)
    if ((await getState()).storeOwnership !== 'held') throw fail('CONFLICT', 'owner-unreachable')
    if (lifetime === 'ephemeral') {
      record = { ...publication, dataDomainRef, generation, lifetime, address: null, kind: 'in-process' }
      await writeRecord(directory, record)
      return record
    }
    const nonce = randomBytes(16).toString('base64url')
    socketDirectory = process.platform === 'win32' ? null : await hostSocketDirectory(directory)
    if (socketDirectory) await ensurePrivateDirectory(socketDirectory)
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\ivoraige-${nonce}` : join(socketDirectory, `host-${nonce}.sock`)
    if (process.platform !== 'win32' && Buffer.byteLength(address) > 100)
      throw fail('PRECONDITION_FAILED', 'owner-unavailable', 'Host control path is too long')
    capability = process.platform === 'win32' ? randomBytes(32).toString('base64url') : undefined
    record = { ...publication, dataDomainRef, generation, lifetime, address,
      kind: process.platform === 'win32' ? 'pipe-capability' : 'unix-socket' }
    if (capability) await createPrivateFile(capabilityPath(directory, dataDomainRef, generation), `${capability}\n`)
    server = (process.platform === 'win32' ? createWindowsPipeServer : createServer)(socket => {
      // frameSocket removes its per-frame observer after parsing. Keep this
      // observer for the entire duplex lifetime, including queued writes.
      guardSocket(socket)
      if (sockets.size >= MAX_CONNECTIONS) { socket.destroy(); return }
      sockets.add(socket)
      socket.once('close', () => { sockets.delete(socket); finalizedSockets.delete(socket); removeExitWaiter(socket) })
      void handle(socket)
    })
    try {
      await new Promise((resolveListen, reject) => {
        server.once('error', reject)
        server.listen(address, () => { server.off('error', reject); resolveListen() })
      })
      if (process.platform !== 'win32') {
        await chmod(address, 0o600)
        const info = await lstat(address)
        if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600) throw fail('PRECONDITION_FAILED', 'owner-permissions-unverified')
      }
      await writeRecord(directory, record)
      return record
    } catch (error) { await cleanupDiscovery(); await close(); throw error }
  }

  async function cleanupDiscovery() {
    if (record) {
      await removeOwnedRecord(directory, record)
    }
  }

  async function finalize(receipt) {
    if (!receipt || receipt.type !== 'host.finalized' || receipt.dataDomainRef !== dataDomainRef ||
        receipt.generation !== generation || receipt.storeOwnership !== 'released' ||
        !id.safeParse(receipt.operationId).success || (await getState()).storeOwnership !== 'released')
      throw fail('PRECONDITION_FAILED', 'finalization-unavailable')
    const peers = exitWaiters.get(receipt.operationId)
    if (!peers) return
    for (const [socket, requestId] of peers) {
      if (socket.destroyed) continue
      finalizedSockets.add(socket)
      try { await sendFrame(socket, requestId ? { ...receipt, requestId } : receipt) } catch { socket.destroy() }
    }
  }

  async function close() {
    if (closed) return
    if (closing) return closing
    closing = (async () => {
      // Permit a queued finalization frame to leave the host before tearing
      // down its authenticated channel. A client that never reads is bounded.
      if (finalizedSockets.size) {
        let timer
        try {
          await Promise.race([
            Promise.all([...finalizedSockets].map(socket => socket.closed ? undefined :
              new Promise(resolveClose => socket.once('close', resolveClose)))),
            new Promise(resolveTimeout => { timer = setTimeout(resolveTimeout, 500) }),
          ])
        } finally { clearTimeout(timer) }
      }
      for (const socket of sockets) socket.destroy()
      if (server) await new Promise((resolveClose, reject) => server.close(error => {
        // Failed POSIX listen never owned a socket. Do not mask its original
        // EPERM/EACCES with net.Server's already-stopped cleanup diagnostic.
        if (error && !(process.platform !== 'win32' && error.code === 'ERR_SERVER_NOT_RUNNING')) reject(error)
        else resolveClose()
      }))
      if (record) {
        if (record.address && process.platform !== 'win32') await rm(record.address, { force: true })
        else if (record.address) await rm(capabilityPath(directory, dataDomainRef, generation), { force: true })
      }
      if (socketDirectory) await releaseHostSocketDirectory(socketDirectory)
      getSession()?.revokeAll()
      closed = true
    })()
    try { await closing } finally { closing = undefined }
  }

  return { start, cleanupDiscovery, finalize, close, get record() { return record } }
}

export async function dispatchHostAction(socket, frame, { dataDomainRef, generation, capability,
  getState, handleControl, handleBusiness, getSession, getInfo, onAcceptedExit, acquireBusiness, ownerProcess, registrationId, getSummary,
  checkMaintenance } = {}) {
  let businessController, cancelBusiness, releaseBusiness, businessRequest
  guardSocket(socket)
  try {
    // Each connection is one authenticated action. The protected socket
    // path/capability is checked again rather than trusting a prior attach.
    const parsed = validateHostRequest(frame)
    if (process.platform === 'win32' && !equalSecret(frame.capability, capability))
      throw fail('UNAUTHORIZED', 'owner-authentication-required')
    if (parsed.expectedGeneration !== generation || parsed.expectedProcess && parsed.expectedProcess !== ownerProcess?.nonce)
      throw fail('CONFLICT', 'stale-generation')
    if (parsed.action === 'shellMcp' || parsed.action === 'business' || parsed.action.startsWith('mcp.')) {
      businessController = new AbortController()
      cancelBusiness = () => businessController.abort()
      socket.once('close', cancelBusiness)
      if (socket.destroyed) cancelBusiness()
    }
    const state = await getState()
    if (businessController?.signal.aborted) return
    if (state.dataDomainRef !== dataDomainRef || state.generation !== generation)
      throw fail('CONFLICT', 'stale-generation')
    if (state.storeOwnership !== 'held' && !['state', 'operation', 'exit'].includes(parsed.action))
      throw fail('CONFLICT', 'owner-unreachable')
    if (parsed.action === 'prepareForceExit' || parsed.action === 'forceExit')
      throw fail('PRECONDITION_FAILED', 'force-unavailable')
    let result
    if (parsed.action === 'summary') {
      if (parsed.params.dataDomainRef !== dataDomainRef || parsed.params.registrationId !== registrationId)
        throw fail('CONFLICT', 'stale-generation')
      if (typeof getSummary !== 'function') throw fail('PRECONDITION_FAILED', 'owner-unavailable')
      const { mcp, running, queued } = await getSummary()
      const current = await getState()
      if (current.dataDomainRef !== dataDomainRef || current.generation !== generation ||
          current.storeOwnership !== 'held' || current.lifetime !== 'resident')
        throw fail('CONFLICT', 'owner-unreachable')
      const ready = current.state === 'ready' && current.acceptingBusiness
      // Explicit projection on both sides. Never forward a state, entry,
      // capability, path, application object or operation blocker here.
      result = summaryShape.parse({ dataDomainRef, registrationId, generation,
        requestId: parsed.requestId, lifetime: 'resident', storeOwnership: 'held',
        status: current.state, ownerPid: process.pid,
        mcp: ready && mcp ? { available: mcp.available, enabled: mcp.enabled, busy: mcp.busy } : null,
        running: ready ? running : null, queued: ready ? queued : null })
    } else if (parsed.action === 'shellMcp') {
      if (parsed.params.dataDomainRef !== dataDomainRef || parsed.params.registrationId !== registrationId)
        throw fail('CONFLICT', 'stale-generation')
      if (state.lifetime !== 'resident' || state.state !== 'ready' || !state.acceptingBusiness)
        throw fail('PRECONDITION_FAILED', 'host-draining')
      releaseBusiness = acquireBusiness?.()
      const reply = await handleControl(parsed.action, parsed.params, { signal: businessController.signal })
      result = shellMcpReply.parse({ requestId: parsed.requestId, generation: reply.generation, enabled: reply.enabled })
    } else if (parsed.action === 'ownerBootstrap') {
      const currentSession = getSession()
      if (!currentSession) throw fail('PRECONDITION_FAILED', 'owner-unavailable')
      result = currentSession.issueBootstrap()
    } else if (parsed.action === 'transportInfo') {
      result = await getInfo()
    } else if (parsed.action === 'business' || parsed.action.startsWith('mcp.')) {
      if (state.storeOwnership !== 'held' || !state.acceptingBusiness || typeof handleBusiness !== 'function')
        throw fail('PRECONDITION_FAILED', 'host-draining')
      releaseBusiness = acquireBusiness?.()
      businessRequest = parsed
      result = parsed.action === 'business'
        ? await handleBusiness(parsed.params.method, parsed.params.input, { signal: businessController.signal })
        : await handleBusiness(parsed.action, parsed.params, { signal: businessController.signal })
    } else {
      // No yield between the final activity check and HostControl closing admission.
      if (parsed.action === 'exit' && parsed.params.maintenance) checkMaintenance(parsed.params.maintenance, true)
      result = await handleControl(parsed.action, parsed.params, parsed)
    }
    if (!socket.destroyed) {
      if (parsed.action === 'exit' && result?.accepted === true &&
          id.safeParse(result.operationId).success && typeof onAcceptedExit === 'function')
        onAcceptedExit(socket, result, parsed.expectedProcess ? parsed.requestId : undefined)
      else await sendFrame(socket, { ok: true, result },
        { allowTransfer: parsed.acceptTransfer === 'base64-json' &&
          (parsed.action === 'business' || parsed.action.startsWith('mcp.')) })
    }
  } catch (error) {
    if (!socket.destroyed) try { await sendFrame(socket, formatHostFailure(error, businessRequest)) } catch { socket.destroy() }
  } finally {
    if (cancelBusiness) socket.off('close', cancelBusiness)
    releaseBusiness?.()
  }
}


export async function exchangeHostFrame(address, frame, { timeoutMs, signal, peer, checkAcceptance,
  createSocket = process.platform === 'win32' ? connectWindowsPipe : createConnection } = {}) {
  if ((timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)) ||
    (signal !== undefined && (typeof signal?.addEventListener !== 'function' ||
      typeof signal?.removeEventListener !== 'function' || typeof signal?.aborted !== 'boolean')))
    throw fail('INVALID_ARGUMENT', 'invalid-request')
  if (signal?.aborted) throw fail('CONFLICT', 'request-cancelled')
  const deadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs
  const socket = createSocket(address)
  let connected = false
  try {
    if (signal?.aborted) throw fail('CONFLICT', 'request-cancelled')
    await new Promise((resolveConnect, reject) => {
      const timer = setTimeout(() => socket.destroy(fail('CONFLICT', 'owner-unreachable')),
        Math.min(CONNECT_TIMEOUT_MS, timeoutMs ?? CONNECT_TIMEOUT_MS))
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); socket.off('connect', connect); socket.off('error', error); socket.off('close', close) }
      const connect = () => { cleanup(); connected = true; resolveConnect() }
      const error = cause => { cleanup(); reject(cause) }
      const close = () => error(fail('CONFLICT', 'owner-unreachable'))
      const abort = () => socket.destroy(fail('CONFLICT', 'request-cancelled'))
      socket.once('connect', connect).once('error', error).once('close', close)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
    peer?.(socket.peerPid)
    const remaining = deadline === undefined ? undefined : Math.ceil(deadline - performance.now())
    if (remaining !== undefined && remaining < 1) throw fail('CONFLICT', 'owner-unreachable')
    const response = await frameSocket(socket, frame, { timeoutMs: remaining, checkAcceptance,
      timeoutReason: frame.action === 'attach' ? 'owner-unreachable' : 'outcome-unknown',
      invalidFrameReason: frame.action === 'attach' ? 'owner-unreachable' : 'outcome-unknown',
      socketErrorReason: frame.action === 'attach' ? 'owner-unreachable' : 'outcome-unknown', signal,
      allowTransfer: frame.acceptTransfer === 'base64-json' &&
        ['business', 'mcp.describe', 'mcp.call', 'mcp.read'].includes(frame.action) })
    const validResponse = response?.ok === true ? Object.hasOwn(response, 'result')
      : response?.ok === false && response.apiVersion === '2.0' &&
        Object.hasOwn(ERROR_STATUSES, response.error?.code) && typeof response.error?.message === 'string' &&
        id.safeParse(response.error?.details?.reason).success
    if (!validResponse || frame.action === 'summary' && response.ok &&
        (Object.keys(response).length !== 2 || !summaryShape.safeParse(response.result).success))
      throw fail('CONFLICT', frame.action === 'attach' ? 'owner-unreachable' : 'outcome-unknown')
    if (!response.ok) throw new KernelError(response.error.code, 'Host control request failed',
      hostErrorDetails(response.error.code, response.error.details, frame, MAX_FAILURE_DETAILS))
    if (frame.action === 'shellMcp') {
      const reply = response.result
      if (Object.keys(response).length !== 2 || !shellMcpReply.safeParse(reply).success ||
          reply.requestId !== frame.requestId || reply.generation !== frame.expectedGeneration ||
          reply.enabled !== frame.params.enabled) throw fail('CONFLICT', 'outcome-unknown')
      return { generation: reply.generation, enabled: reply.enabled }
    }
    return response.result
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code))
      throw fail('CONFLICT', connected && frame.action !== 'attach' ? 'outcome-unknown' : 'owner-unreachable')
    throw error
  } finally { socket.destroy() }
}

// Validate both replies against this exact request, even when another caller
// has joined the same operation or a receipt arrives after a retry.
export async function exchangeExitFrame(address, frame, { dataDomainRef, serverPid, timeoutMs, signal, createSocket } = {}) {
  const { requestId, expectedGeneration: generation } = frame
  const result = await exchangeHostFrame(address, frame, {
    timeoutMs, signal, createSocket,
    peer: pid => { if (pid !== serverPid) throw fail('CONFLICT', 'stale-generation') },
    checkAcceptance: ack => exitAcceptance.safeParse(ack).success &&
      ack.requestId === requestId && ack.generation === generation,
  })
  const receipt = result?.receipt
  const confirmed = finalization.safeParse(receipt).success && receipt.dataDomainRef === dataDomainRef &&
    receipt.generation === generation && receipt.requestId === requestId && receipt.operationId === result.operationId
  return { operationId: result.operationId, generation, dataDomainRef, cleanupOutcome: confirmed ? 'confirmed' : 'unknown' }
}

async function readEndpoint(directory, dataDomainRef) {
  const record = await readRecord(directory, dataDomainRef)
  if (record.lifetime === 'ephemeral') throw fail('CONFLICT', 'temporary-owner')
  let capability
  if (process.platform === 'win32') {
    const prefix = '\\\\.\\pipe\\ivoraige-'
    if (!record.address.startsWith(prefix) ||
      !/^[A-Za-z0-9_-]{22}$/.test(record.address.slice(prefix.length)))
      throw fail('CONFLICT', 'owner-unreachable')
    const file = capabilityPath(directory, dataDomainRef, record.generation)
    await assertPrivateFile(file)
    if ((await lstat(file)).size > 128) throw fail('CONFLICT', 'owner-unreachable')
    capability = (await readFile(file, 'utf8')).trim()
    if (!/^[A-Za-z0-9_-]{43}$/.test(capability)) throw fail('CONFLICT', 'owner-unreachable')
  } else {
    let info
    try { info = await lstat(record.address) }
    catch { throw fail('CONFLICT', 'owner-unreachable') }
    const socketDirectory = dirname(record.address)
    await assertPrivateDirectory(socketDirectory)
    if (!/^host-[A-Za-z0-9_-]{22}\.sock$/.test(basename(record.address)) ||
      resolve(record.address) !== record.address || !info.isSocket() ||
      info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600)
      throw fail('CONFLICT', 'owner-unreachable')
  }
  return { record, capability }
}

async function confirmEndpoint(directory, record) {
  const current = await readRecord(directory, record.dataDomainRef).catch(() => {
    throw fail('CONFLICT', 'owner-unreachable')
  })
  if (current.generation !== record.generation || current.address !== record.address ||
      current.lifetime !== record.lifetime || current.installId !== record.installId) throw fail('CONFLICT', 'owner-unreachable')
}

// A new Windows login has no previous tray process handle. Only consider a
// valid, private resident publication whose exact pipe no longer exists.
export async function missingWindowsEndpoint(directory, dataDomainRef) {
  const { record, capability } = await readEndpoint(directory, dataDomainRef)
  if (!windowsPipeMissing(record.address)) return null
  return async () => {
    const next = await readEndpoint(directory, dataDomainRef)
    return next.record.generation === record.generation && next.record.address === record.address &&
      next.capability === capability && windowsPipeMissing(record.address)
  }
}

// One bounded exchange can verify this precise publication and read a
// limited projection. It cannot issue a browser bootstrap or change state.
export async function requestHostSummary({ directory, dataDomainRef, registrationId, signal }) {
  const { record, capability } = await readEndpoint(directory, dataDomainRef)
  const requestId = randomUUID()
  let serverPid
  try {
    const summary = await exchangeHostFrame(record.address, {
      interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR, requestId,
      action: 'summary', expectedGeneration: record.generation,
      params: { dataDomainRef, registrationId }, ...(capability ? { capability } : {}),
    }, { timeoutMs: 5000, signal, peer: pid => { serverPid = pid } })
    if (summary.requestId !== requestId || summary.generation !== record.generation ||
        summary.dataDomainRef !== dataDomainRef || summary.registrationId !== registrationId ||
        process.platform === 'win32' && summary.ownerPid !== serverPid)
      throw fail('CONFLICT', 'owner-unreachable')
    await confirmEndpoint(directory, record)
    const { status, generation, mcp, running, queued, ownerPid } = summary
    return { status, generation, mcp, running, queued, ownerPid }
  } catch {
    // Once a resident was discovered, neither a retired publication nor an
    // old peer's invalid-request is evidence of absence or bad CLI input.
    throw fail('CONFLICT', signal?.aborted ? 'request-cancelled' : 'owner-unreachable')
  }
}

export async function connectHostTransport({ directory, dataDomainRef, expectedRegistrationId, signal, maintenance, requiredLifetime = 'resident' } = {}) {
  if (!id.safeParse(dataDomainRef).success || (expectedRegistrationId !== undefined && !id.safeParse(expectedRegistrationId).success) || requiredLifetime !== 'resident')
    throw fail('INVALID_ARGUMENT', 'invalid-request')
  directory = resolve(directory)
  const { record, capability } = await readEndpoint(directory, dataDomainRef)
  let serverPid
  const attached = await exchangeHostFrame(record.address, { interfaceVersion: HOST_INTERFACE_VERSION,
    minor: HOST_INTERFACE_MINOR, requestId: randomUUID(), action: 'attach',
    params: { dataDomainRef, requiredLifetime, maintenance }, ...(capability ? { capability } : {}) }, { timeoutMs: 5000, signal,
    peer: pid => { serverPid = pid } })
  if (process.platform === 'win32' && attached?.ownerProcess && attached.ownerProcess.pid !== serverPid)
    throw fail('CONFLICT', 'owner-unreachable')
  if (!attached || (maintenance && attached.idle !== true) ||
      (expectedRegistrationId !== undefined && attached.registrationId !== expectedRegistrationId) ||
    attached.generation !== record.generation || attached.dataDomainRef !== dataDomainRef ||
    attached.state?.generation !== record.generation || attached.state?.dataDomainRef !== dataDomainRef ||
    attached.state?.storeOwnership !== 'held') throw fail('CONFLICT', 'owner-unreachable')
  if (expectedRegistrationId !== undefined) {
    // An owner can release and be replaced during a delayed attach. A stale
    // reply must not be published as the current generation.
    await confirmEndpoint(directory, record)
  }
  async function requestExit({ budgetMs, signal, timeoutMs }) {
    if (attached.exitObservation !== 1 || !id.safeParse(attached.ownerProcess?.nonce).success)
      throw fail('PRECONDITION_FAILED', 'exit-observation-unavailable')
    const requestId = randomUUID()
    const generation = record.generation
    return exchangeExitFrame(record.address, {
      interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR, requestId,
      action: 'exit', expectedGeneration: generation, expectedProcess: attached.ownerProcess.nonce,
      params: { budgetMs, maintenance: maintenance?.binding }, ...(capability ? { capability } : {}),
    }, { dataDomainRef, serverPid, timeoutMs, signal })
  }
  return { attached, generation: record.generation, requestExit, async request(action, params = {}, options = {}) {
    if (!Object.hasOwn(actions, action)) throw fail('INVALID_ARGUMENT', 'invalid-request')
    if (options === null || typeof options !== 'object' || Array.isArray(options) ||
      (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) ||
        options.timeoutMs < 1 || options.timeoutMs > 2_147_483_647)) ||
      (options.signal !== undefined && (typeof options.signal?.addEventListener !== 'function' ||
        typeof options.signal?.removeEventListener !== 'function' || typeof options.signal?.aborted !== 'boolean')))
      throw fail('INVALID_ARGUMENT', 'invalid-request')
    if (options.signal?.aborted) throw fail('CONFLICT', 'request-cancelled')
    if (action === 'shellMcp') {
      if (!shellMcpInput.safeParse(params).success) throw fail('INVALID_ARGUMENT', 'invalid-request')
      if (!id.safeParse(attached.registrationId).success || !id.safeParse(attached.ownerProcess?.nonce).success)
        throw fail('PRECONDITION_FAILED', 'entry-not-ready')
      return exchangeHostFrame(record.address, {
        interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR, requestId: randomUUID(),
        action, expectedGeneration: record.generation, expectedProcess: attached.ownerProcess.nonce,
        params: { enabled: params.enabled, dataDomainRef, registrationId: attached.registrationId },
        ...(capability ? { capability } : {}),
      }, { timeoutMs: options.timeoutMs ?? 5000, signal: options.signal, peer: pid => {
        if (process.platform === 'win32' && pid !== serverPid) throw fail('CONFLICT', 'owner-unreachable')
      } })
    }
    const timeoutMs = options.timeoutMs ?? (['business', 'mcp.describe', 'mcp.call', 'mcp.read'].includes(action)
      ? undefined : ['drain', 'exit'].includes(action) ? params.budgetMs + 5000 : 5000)
    return exchangeHostFrame(record.address, { interfaceVersion: HOST_INTERFACE_VERSION,
      minor: HOST_INTERFACE_MINOR, requestId: randomUUID(), action,
      expectedGeneration: record.generation, params, ...(capability ? { capability } : {}),
      ...(Array.isArray(attached.supportedTransfers) && attached.supportedTransfers.includes('base64-json') &&
        ['business', 'mcp.describe', 'mcp.call', 'mcp.read'].includes(action)
        ? { acceptTransfer: 'base64-json' } : {}) },
    { timeoutMs, signal: options.signal })
  }, close() {} }
}
