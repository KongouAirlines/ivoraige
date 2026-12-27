// The local controller must work without a storage runtime, an HTTP entry,
// a desktop or a running owner. Discovery never creates the selected store.
import './runtime.mjs'
import { createHash } from 'node:crypto'
import { canonicalDirectory } from './data-directory.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { acquireStoreLock } from './store-lock.mjs'
import { watchHostProcess } from './host-process.mjs'
import { KernelError } from './errors.mjs'
import { readHostCandidate } from './host-domain.mjs'
import { connectHostTransport, missingWindowsEndpoint, requestHostSummary } from './host-transport.mjs'

const fail = (code, reason, details = {}) => new KernelError(code, reason, { reason, ...details })

function fingerprint(value) {
  const sorted = input => Array.isArray(input) ? input.map(sorted) : input && typeof input === 'object' ?
    Object.fromEntries(Object.keys(input).sort().map(key => [key, sorted(input[key])])) : input
  return createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex')
}

// This binds assembly choices, never authentication material. Ports and view
// lifetime are deliberately absent. Effective settings stay owned by DSH.
export async function hostConfigBinding(options) {
  return {
    settingsDir: await canonicalDirectory(options.settingsDir),
    componentDir: await canonicalDirectory(options.components?.directory),
    componentRepository: options.components?.repository ?? null,
    componentRelease: options.components?.releaseTag ?? null,
    exportDir: await canonicalDirectory(options.exportDir),
    pdf: options.pdf ? fingerprint(options.pdf) : null,
    ...(options.pdfTools ? { pdfTools: fingerprint(options.pdfTools) } : {}),
    translation: options.translation ? fingerprint(options.translation) : null,
  }
}

export function persistentHostBinding(binding) {
  return { settingsDir: binding.settingsDir, componentDir: binding.componentDir }
}

function bindingDifferences(actual, expected) {
  return [...new Set([...Object.keys(actual ?? {}), ...Object.keys(expected ?? {})])]
    .filter(key => JSON.stringify(actual?.[key]) !== JSON.stringify(expected?.[key])).sort()
}

function facade(client) {
  const invoke = (method, input = {}, { signal } = {}) => client.request('business', { method, input }, { signal })
  return { reused: true, attached: client.attached, generation: client.generation,
    dataDomainRef: client.attached.dataDomainRef, client,
    cli: { invoke: (operation, input = {}, { signal } = {}) =>
      client.request('business', { method: 'cli.invoke', input: { operation, input } }, { signal }) },
    operations: { invoke },
    dispose: async () => client.close(),
  }
}

// Bound the *whole* read-only proof, including filesystem work. Only reads may
// run to completion after this deadline. No lease or write is detached here.
export async function withDiscoveryDeadline({ signal, timeoutMs = 5000 }, work) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647 ||
      signal !== undefined && !(signal instanceof AbortSignal)) throw fail('INVALID_ARGUMENT', 'invalid-request')
  if (signal?.aborted) throw fail('CONFLICT', 'request-cancelled')
  const deadline = performance.now() + timeoutMs
  const stop = new AbortController()
  const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  const timer = setTimeout(() => stop.abort(), timeoutMs)
  let rejectAbort
  const cancelled = new Promise((resolve, reject) => {
    rejectAbort = () => reject(fail('CONFLICT', signal?.aborted ? 'request-cancelled' : 'owner-unreachable'))
    combined.addEventListener('abort', rejectAbort, { once: true })
  })
  try {
    const value = await Promise.race([cancelled, work(combined)])
    // An already queued microtask can win before a delayed timer runs.
    if (signal?.aborted) throw fail('CONFLICT', 'request-cancelled')
    if (performance.now() >= deadline) throw fail('CONFLICT', 'owner-unreachable')
    return value
  }
  finally {
    clearTimeout(timer)
    combined.removeEventListener('abort', rejectAbort)
  }
}

function discover({ store, registryRoot, binding, signal, timeoutMs, maintenance } = {}) {
  return withDiscoveryDeadline({ signal, timeoutMs }, async active => {
    const candidate = await readHostCandidate({ store, registryRoot })
    if (active.aborted) throw fail('CONFLICT', 'request-cancelled')
    if (!candidate) throw fail('NOT_FOUND', 'owner-absent')
    const { directory, record } = candidate
    // One live authenticated handshake supplies both the DSH registration
    // proof and the client. Never open or snapshot a store to observe it.
    const client = await connectHostTransport({ directory, dataDomainRef: record.domainId,
      expectedRegistrationId: record.registrationId, signal: active, maintenance })
    try {
      if (binding !== undefined) {
        const info = await client.request('transportInfo', {}, { signal: active })
        if (JSON.stringify(info.ownerConfigBinding) !== JSON.stringify(binding))
          throw fail('CONFLICT', 'owner-config-mismatch', { fields: bindingDifferences(info.ownerConfigBinding, binding) })
      }
      await candidate.confirm()
      if (active.aborted) throw fail('CONFLICT', 'request-cancelled')
      return { candidate, client }
    } catch (error) { client.close(); throw error }
  })
}

export async function attachHost(options) {
  return facade((await discover(options)).client)
}

// The resident publishes its transport before the chosen HTTP entry binds.
// A racing launcher may wait briefly for that entry, but never changes owner.
export async function residentHttp(client, { signal, timeoutMs = 2000 } = {}) {
  const deadline = performance.now() + timeoutMs
  while (true) {
    const remaining = Math.ceil(deadline - performance.now())
    if (remaining <= 0) throw fail('CONFLICT', 'owner-http-unavailable')
    const info = await client.request('transportInfo', {}, { signal, timeoutMs: remaining })
    if (info?.url) return info
    await delay(Math.min(50, remaining), undefined, { signal })
  }
}

// An absent discovery record is a snapshot, never authority to write or to
// activate an update. Unknown or inaccessible owners must remain distinct.
export async function observeHost(options) {
  let app
  try {
    app = await attachHost(options)
    const { state } = app.attached
    if (!['starting', 'ready', 'draining', 'stopping', 'failed'].includes(state.state) ||
        state.lifetime !== 'resident') throw fail('CONFLICT', 'owner-unreachable')
    return { status: state.state, generation: app.generation }
  } catch (error) { return observationFailure(error) }
  finally { await app?.dispose() }
}

function observationFailure(error) {
  if (error.details?.reason === 'owner-absent') return { status: 'absent' }
  if (error.details?.reason === 'temporary-owner') return { status: 'temporary' }
  if (['request-cancelled', 'invalid-request', 'invalid-registry-root'].includes(error.details?.reason)) throw error
  return { status: 'unknown' }
}

export async function observeHostSummary({ store, registryRoot, signal, timeoutMs } = {}) {
  try {
    return await withDiscoveryDeadline({ signal, timeoutMs }, async active => {
      const candidate = await readHostCandidate({ store, registryRoot })
      if (active.aborted) throw fail('CONFLICT', 'request-cancelled')
      if (!candidate) return { status: 'absent' }
      const { directory, record } = candidate
      const summary = await requestHostSummary({ directory, dataDomainRef: record.domainId,
        registrationId: record.registrationId, signal: active })
      await candidate.confirm()
      return summary
    })
  } catch (error) { return observationFailure(error) }
}

// Only an explicit or preselected launch may probe the writer lease. This does
// not change observation, claim a successful exit or remove a publication.
// Normal startup must still claim ownership and verify the DSH identity.
export async function canRestartWindowsHost({ store, registryRoot }) {
  if (process.platform !== 'win32') return false
  try {
    const candidate = await readHostCandidate({ store, registryRoot })
    if (!candidate) return false
    const confirmMissing = await missingWindowsEndpoint(candidate.directory, candidate.record.domainId)
    if (!confirmMissing) return false
    const lease = await acquireStoreLock(candidate.record.canonicalStore, { deferBusy: true })
    if (!lease) return false
    try {
      if (lease.path !== candidate.record.canonicalStore) return false
      await candidate.confirm()
      return await confirmMissing()
    } finally { lease.release() }
  } catch { return false }
}

// A timeout can stop observation. It can never complete a write or a release.
const unconfirmed = new Set()
async function releasedAfterExit({ candidate, client, registryRoot, signal, remaining }) {
  const store = candidate.record.canonicalStore
  const beforeAcquire = () => {
    if (signal?.aborted || !remaining()) throw fail('CONFLICT', 'owner-unreachable')
  }
  const confirm = () => {
    beforeAcquire()
    return withDiscoveryDeadline({ signal, timeoutMs: remaining() }, () => candidate.confirm())
  }
  await confirm()
  beforeAcquire()
  let lease
  try { lease = await acquireStoreLock(store, { beforeAcquire }) }
  catch (error) {
    if (error.code !== 'CONFLICT' || remaining() <= 0 || signal?.aborted) return false
    // A replacement can legitimately have acquired the lease first.
    const next = await attachHost({ store, registryRoot, signal, timeoutMs: remaining() })
    try {
      return next.generation !== client.generation && next.dataDomainRef === candidate.record.domainId &&
        next.attached.registrationId === candidate.record.registrationId
    } finally { await next.dispose() }
  }
  // The completed acquisition is the proof. Do not hold the lock across
  // another asynchronous read, and never detach an unfinished release.
  try { lease.release() }
  catch (error) { unconfirmed.add(lease); throw error }
  if (lease.path !== store) return false
  await confirm()
  return true
}

// Issue exactly one exit. A lost acceptance remains an unknown request
// outcome. After acceptance, failed observation can only return unknown.
export async function exitAndObserve({ store, registryRoot, expectedGeneration, expectedDomain, expectedPid,
  maintenance, budgetMs = 15_000, timeoutMs = budgetMs + 5000, signal } = {}) {
  if (!Number.isInteger(budgetMs) || budgetMs < 1 || budgetMs > 120_000 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw fail('INVALID_ARGUMENT', 'invalid-request')
  const deadline = performance.now() + timeoutMs
  const remaining = () => Math.max(0, Math.ceil(deadline - performance.now()))
  const { candidate, client } = await discover({ store, registryRoot, signal, timeoutMs: Math.min(timeoutMs, 5000), maintenance })
  let processWatch
  try {
    if ((expectedGeneration !== undefined && expectedGeneration !== client.generation) ||
        (expectedDomain !== undefined && expectedDomain !== client.attached.dataDomainRef) ||
        (expectedPid !== undefined && expectedPid !== client.attached.ownerProcess?.pid))
      throw fail('CONFLICT', 'stale-generation')
    if (!remaining()) throw fail('CONFLICT', 'owner-unreachable')
    if (client.attached.exitObservation !== 1) throw fail('PRECONDITION_FAILED', 'exit-observation-unavailable')
    processWatch = watchHostProcess(client.attached.ownerProcess)
    const accepted = await client.requestExit({ budgetMs, timeoutMs: remaining(), signal })
    const observation = { ...accepted, observation: 'unknown', processExited: false, ownerReleased: false }
    let blocked = false
    try {
      if (accepted.cleanupOutcome === 'unknown' && remaining() && !signal?.aborted && !processWatch.exited()) {
        try {
          const operation = await client.request('operation', { operationId: accepted.operationId },
            { timeoutMs: Math.min(500, remaining()), signal })
          blocked = operation.generation === accepted.generation && operation.operationId === accepted.operationId &&
            operation.status === 'blocked'
        } catch { /* A closing endpoint cannot confirm process death. */ }
      }
      while (!blocked && remaining() && !signal?.aborted) {
        if (processWatch.exited()) {
          observation.processExited = true
          const released = await releasedAfterExit({ candidate, client, registryRoot, signal, remaining })
          if (released && remaining() && !signal?.aborted) {
            observation.ownerReleased = true
            observation.observation = 'stopped'
          }
          break
        }
        await delay(Math.min(40, remaining()), undefined, { signal })
      }
    } catch { /* The acceptance is still valid. Keep unconfirmed facts unknown. */ }
    return { accepted: true, generation: accepted.generation, operationId: accepted.operationId,
      exitObservation: observation, ...(blocked ? { operationStatus: 'blocked' } : {}) }
  } finally { processWatch?.close(); client.close() }
}
