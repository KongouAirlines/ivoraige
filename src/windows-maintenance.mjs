// SPDX-License-Identifier: MIT
// Private child of the Windows maintenance worker, running as the original user.
// This process never boots a host. Only authenticated owners can admit an exit.
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { attachHost, exitAndObserve } from './host-client.mjs'
import { hostRegistrations } from './host-domain.mjs'
import { withHostMaintenance } from './host-maintenance.mjs'
import { isHostUuid } from './host-shell.mjs'
import { installationBinding, installedOwners } from './host-transport.mjs'

function requireIdle(condition) {
  if (!condition) throw new Error('Maintenance not confirmed')
}

async function owners(installation) {
  const { root, installId, revision } = installation
  const state = JSON.parse(await readFile(join(root, 'maintenance', 'installation.json'), 'utf8'))
  requireIdle(state.product === 'ivoraige' && state.format === 2 &&
    state.installId === installId && state.revision === revision)
  return installedOwners(await hostRegistrations(), installId)
}

async function inspect(installation, binding, closed, signal) {
  const selected = await owners(installation)
  const deadline = performance.now() + 1500
  for (const owner of selected) {
    let peer
    for (;;) {
      try {
        peer = await attachHost({ store: owner.store, signal, maintenance: { binding, closed } })
        break
      } catch (error) {
        // A closing WebView may briefly retain its HTTP stream.
        if (!closed || error.details?.reason !== 'maintenance-views' || performance.now() >= deadline) throw error
        await delay(75, undefined, { signal })
      }
    }
    try {
      const { ownerProcess, registrationId } = peer.attached
      requireIdle(peer.dataDomainRef === owner.domain && registrationId === owner.registration &&
        peer.generation === owner.generation && Number.isInteger(ownerProcess?.pid) && ownerProcess.pid > 0)
      owner.pid = ownerProcess.pid
    } finally { await peer.dispose() }
  }
  return selected
}

async function coordinate([root, installId, revision, ...extra], signal, exchange) {
  requireIdle(!extra.length && isAbsolute(root) && isHostUuid(installId) && isHostUuid(revision))
  const installation = { root: await realpath(root), installId, revision }
  const binding = installationBinding(installation)
  const initial = await inspect(installation, binding, false, signal)
  await exchange('IDLE', 'CLOSE')
  requireIdle(isDeepStrictEqual(initial, await inspect(installation, binding, true, signal)))

  for (const owner of initial) {
    const { exitObservation: proof } = await exitAndObserve({ store: owner.store, signal,
      expectedGeneration: owner.generation, expectedDomain: owner.domain, expectedPid: owner.pid,
      maintenance: { binding, closed: true } })
    requireIdle(proof.observation === 'stopped' && proof.processExited && proof.ownerReleased &&
      proof.cleanupOutcome === 'confirmed')
  }

  // Retiring a generation does not exclude a successor. Acquire the actual
  // leases in stable domain order and keep all of them across commit/rollback.
  async function hold(index) {
    if (index === initial.length) {
      requireIdle((await owners(installation)).length === 0)
      return exchange('LOCKED', 'RELEASE')
    }
    const { store, registration } = initial[index]
    await withHostMaintenance({ store, expectedRegistration: registration, signal }, () => hold(index + 1))
  }
  await hold(0)
}

// Accept one bounded ASCII command only at its matching protocol step. Loss
// of the worker cancels admission and unwinds any acquired leases in reverse.
if (import.meta.main) {
  const controller = new AbortController()
  const { signal } = controller
  let pending, text = ''
  function cancel() {
    controller.abort()
    pending?.reject(signal.reason)
  }
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  process.stdin.once('error', cancel).once('end', cancel).once('close', cancel)
  process.stdout.on('error', cancel)
  process.stdin.on('data', chunk => {
    if (!pending || text.length + chunk.length > 9) return cancel()
    text += chunk.toString('latin1')
    if (!text.includes('\n')) return
    if (text !== pending.command + '\n' && text !== pending.command + '\r\n') return cancel()
    pending.resolve()
    pending = undefined
    text = ''
  })
  try {
    await coordinate(process.argv.slice(2), signal, (status, command) => {
      signal.throwIfAborted()
      pending = { command, ...Promise.withResolvers() }
      process.stdout.write(status + '\n')
      return pending.promise
    })
    process.stdout.write('RELEASED\n')
  } catch {
    process.exitCode = 1
    process.stdout.write('BUSY\n')
  } finally {
    process.stdin.destroy()
  }
}
