// SPDX-License-Identifier: MIT
// Local bootstrap only. This is not a host command or an updater. The caller
// owns package verification, immutable releases and the channel transaction.
import { lstat, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { KernelError } from './errors.mjs'
import { defaultHostRegistryRoot, hostRegistryDirectory, readHostCandidate, verifyRetiredStore } from './host-domain.mjs'
import { assertHostUnpublished } from './host-transport.mjs'
import { acquireStoreLock, canonicalStorePath } from './store-lock.mjs'

const fail = (reason, code = 'CONFLICT') => new KernelError(code, reason, { reason })
const unconfirmed = new Set()

function admission(signal, timeoutMs) {
  const deadline = performance.now() + timeoutMs
  return () => {
    if (signal?.aborted) throw fail('request-cancelled')
    if (performance.now() >= deadline) throw fail('maintenance-admission-expired')
  }
}

async function parentIdentity(path) {
  const info = await stat(dirname(path), { bigint: true })
  if (!info.isDirectory() || !info.ino) throw fail('maintenance-selection-changed')
  return [info.dev, info.ino, info.birthtimeNs].join('/')
}

async function requireMissing(path) {
  try { await lstat(path) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  // This includes an unregistered database, a dangling link, or a copy in a
  // different user's registry. Maintenance must not adopt or repair a store.
  throw fail('domain-registration-mismatch')
}

// Capture the exact local selection before expensive, reversible staging.
// No lock survives this call. The returned function is single-use, including
// failed admission, and must wrap the real commit (or compensating rollback).
export async function prepareHostMaintenance({ store, registryRoot = defaultHostRegistryRoot(),
  signal, timeoutMs = 30_000, expectedRegistration } = {}) {
  if (typeof store !== 'string' || !store.trim() || signal !== undefined && !(signal instanceof AbortSignal) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw fail('invalid-request', 'INVALID_ARGUMENT')
  hostRegistryDirectory(registryRoot)
  const check = admission(signal, timeoutMs)
  check()
  const selected = resolve(store)
  const path = await canonicalStorePath(selected)
  const parent = await parentIdentity(path)
  const location = { store: selected, registryRoot }
  const candidate = await readHostCandidate(location)
  if (expectedRegistration !== undefined && expectedRegistration !== candidate?.record.registrationId)
    throw fail('maintenance-selection-changed')
  async function confirm() {
    if (await canonicalStorePath(selected) !== path || await parentIdentity(path) !== parent)
      throw fail('maintenance-selection-changed')
    if (candidate) {
      if (candidate.record.canonicalStore !== path) throw fail('maintenance-selection-changed')
      await candidate.confirm()
      await assertHostUnpublished(candidate.directory, candidate.record.domainId)
    } else {
      if (await readHostCandidate(location)) throw fail('maintenance-selection-changed')
      await requireMissing(selected)
    }
  }
  await confirm()
  check()
  let used = false
  return async function commit(apply) {
    if (used) throw fail('maintenance-already-attempted')
    used = true
    if (typeof apply !== 'function') throw fail('invalid-request', 'INVALID_ARGUMENT')
    const check = admission(signal, timeoutMs)
    check()
    await confirm()
    check()
    const lease = await acquireStoreLock(path, { deferBusy: true, beforeAcquire: check })
    if (!lease) throw fail('maintenance-owner-busy')
    let failure, committed = false
    try {
      check()
      if (lease.path !== path) throw fail('maintenance-selection-changed')
      await confirm()
      if (candidate) {
        // Read the DSH authority only under exclusion, never during ordinary
        // observation or on an active store. Recheck identity after the read.
        await verifyRetiredStore(candidate.record)
        await confirm()
      }
      check()
      // Cancellation can prevent dispatch. After dispatch an abandoned race
      // could release the lease during rename, pointer commit, or rollback.
      const result = await apply()
      committed = true
      return result
    } catch (error) { failure = error; throw error }
    finally {
      try { await lease.release() }
      catch (cause) {
        unconfirmed.add(lease)
        throw new KernelError('PRECONDITION_FAILED', 'Maintenance lease release is unconfirmed',
          { reason: 'maintenance-release-unconfirmed', committed },
          { cause: failure === undefined ? cause : new AggregateError([failure, cause]) })
      }
    }
  }
}

export async function withHostMaintenance(options, apply) {
  if (typeof apply !== 'function') throw fail('invalid-request', 'INVALID_ARGUMENT')
  const commit = await prepareHostMaintenance(options)
  return commit(apply)
}
