import './runtime.mjs'
import { desktopPreferences, shellKey } from './desktop-preferences.mjs'
import { randomUUID, createHash } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { KernelError } from './errors.mjs'
import { createHostDomain, findHostDomain, hostRegistryDirectory } from './host-domain.mjs'
import { HostControl } from './host-control.mjs'
import { createHostTransport, connectHostTransport } from './host-transport.mjs'
import { createHostSession } from './host-session.mjs'
import { inspectRetentionDomain } from './retention-domain.mjs'

// Retain ambiguous leases even when construction never returned an app.
// Garbage collection must not accidentally admit a second writer.
const unconfirmedLeases = new Set()
const fail = (code, reason, details = {}) => new KernelError(code, reason, { reason, ...details })

async function canonicalDirectory(path) {
  if (path === undefined) return null
  const absolute = resolve(path)
  try {
    const canonical = await realpath(absolute)
    if (!(await stat(canonical)).isDirectory()) throw new KernelError('INVALID_ARGUMENT', 'Expected a directory path')
    return canonical
  }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    // A missing leaf must still bind to the real parent. macOS commonly
    // resolves /var to /private/var after a settings directory is created;
    // comparing the unresolved spelling before creation would reject the
    // same composition on the next start. Do not treat dangling links as
    // missing leaves, since their future target could change the binding.
    try { await lstat(absolute); throw new KernelError('INVALID_ARGUMENT', 'Directory path is a dangling link') }
    catch (cause) { if (cause.code !== 'ENOENT') throw cause }
    const parent = dirname(absolute)
    if (parent === absolute) throw error
    return join(await canonicalDirectory(parent), basename(absolute))
  }
}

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

export async function attachHost({ store, registryRoot, binding } = {}) {
  const found = await findHostDomain({ store, registryRoot, verifyOwner: async candidate => {
    const verified = await connectHostTransport({ directory: hostRegistryDirectory(registryRoot),
      dataDomainRef: candidate.dataDomainRef, expectedRegistrationId: candidate.registrationId,
      signal: candidate.signal })
    try { return { dataDomainRef: verified.attached.dataDomainRef,
      registrationId: verified.attached.registrationId } }
    finally { verified.close() }
  } })
  if (!found) throw fail('NOT_FOUND', 'owner-absent')
  // The registry reader checks path/file identity; a successful socket alone
  // cannot make an unrelated database the selected domain.
  const client = await connectHostTransport({ directory: hostRegistryDirectory(registryRoot),
    dataDomainRef: found.domainId ?? found.dataDomainRef, expectedRegistrationId: found.registrationId })
  if (binding !== undefined) {
    const info = await client.request('transportInfo')
    if (JSON.stringify(info.ownerConfigBinding) !== JSON.stringify(binding)) {
      client.close()
      throw fail('CONFLICT', 'owner-config-mismatch', { fields: bindingDifferences(info.ownerConfigBinding, binding) })
    }
  }
  return facade(client)
}

// compose is supplied only by app.mjs, never by a public option or wire DTO.
export async function createOwnedApp(options, { compose, lifetime, attach, useResidentConfig = false }) {
  const { store, registryRoot } = options
  if (store !== undefined && (typeof store !== 'string' || !store.trim()))
    throw new KernelError('INVALID_ARGUMENT', 'store must be an explicit SQLite file path')
  const generation = randomUUID()
  if (store === undefined) {
    const app = await compose(options, { generation })
    let disposing
    app.dispose = () => disposing ??= (async () => {
      let entryFailure
      const closeEntry = async entry => {
        try { await entry?.close() } catch (error) { entryFailure ??= error }
      }
      await closeEntry(app.ctx.get('ivoraige.httpEntry'))
      await closeEntry(app.ctx.get('ivoraige.mcpEntry'))
      await closeEntry(app.ctx.get('ivoraige.cliEntry'))
      await app.operationCatalog?.close()
      await app.resources?.close()
      await app.tasks?.close()
      await app.components?.close()
      await app.events?.close()
      await app.disposeStorage()
      if (entryFailure) throw entryFailure
    })().catch(error => { disposing = undefined; throw error })
    return app
  }
  const binding = await hostConfigBinding(options)
  // A view may adopt the verified resident's configuration. Its defaults are
  // only used to create an owner when the selected store has none.
  const attachment = { store, registryRoot, binding: useResidentConfig ? undefined : binding }
  if (attach) {
    try { return await attachHost(attachment) }
    catch (error) {
      if (!['owner-absent', 'owner-unreachable'].includes(error.details?.reason) &&
          !['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error
    }
  }
  // Runtime/output configuration is not durable domain identity.
  // A stopped owner can reopen with changed runtime options; live attach still
  // compares the full binding and cannot silently switch the existing writer.
  const persistentBinding = persistentHostBinding(binding)
  let domain
  try { domain = await createHostDomain({ store, ownerConfigBinding: persistentBinding, registryRoot },
    { prepareStore: inspectRetentionDomain }) }
  catch (error) {
    if (!attach || error.code !== 'CONFLICT' || error.details?.reason) throw error
    // A racing creator may hold the store before it publishes discovery.
    // Never create a second context while waiting for its authenticated IPC.
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      await new Promise(done => setTimeout(done, 50))
      try { return await attachHost(attachment) }
      catch (cause) {
        if (cause.details?.reason === 'temporary-owner' || cause.details?.reason === 'owner-config-mismatch') throw cause
        if (!['owner-absent', 'owner-unreachable'].includes(cause.details?.reason) &&
            !['ENOENT', 'ECONNREFUSED'].includes(cause.code)) throw cause
      }
    }
    throw fail('CONFLICT', 'owner-unreachable')
  }
  let app, transport, session, entryControl, httpInfo = null, control
  const directory = hostRegistryDirectory(registryRoot)
  let shutdownEntries = false, closed = false
  let trayKey, detachCounts
  const signalTray = () => {
    // A notification failure must not change the result of a service action.
    if (trayKey) try { transport?.signalTray(trayKey) } catch { /* refresh on demand */ }
  }
  let resolveClosed
  const whenClosed = new Promise(done => { resolveClosed = done })
  const closeEntries = async () => {
    if (shutdownEntries) return
    detachCounts?.()
    await app?.ctx.get('ivoraige.httpEntry')?.close()
    await app?.ctx.get('ivoraige.mcpEntry')?.close()
    await app?.ctx.get('ivoraige.cliEntry')?.close()
    shutdownEntries = true
  }
  try {
    app = await compose({ ...options, store: domain.canonicalStore }, { storeLease: domain.storeLease, generation })
    control = new HostControl({ dataDomainRef: domain.dataDomainRef, generation, lifetime,
      getStateRevision: () => app.events && !app.events.closed ? app.events.stateRevision : null,
      onChange: () => {
        if (control && !control.accepting) {
          app.operationCatalog?.stopAccepting()
          app.tasks?.stopAccepting()
          app.components?.stopAccepting()
          app.resources?.stopAccepting()
        }
        app.events?.publish('host.changed', { ownerOnly: true })
        signalTray()
      },
      stages: {
        gate() {
          app.operationCatalog?.stopAccepting()
          app.tasks?.stopAccepting()
          app.components?.stopAccepting()
          app.resources?.stopAccepting()
        },
        admissions: deadline => app.operationCatalog?.close({ deadline }),
        async work(deadline) {
          await app.tasks?.close({ deadline })
          await app.components?.close({ deadline })
        },
        resources: deadline => app.resources?.close({ deadline }),
        async storage() {
          await closeEntries()
          await app.events?.close()
          await app.disposeStorage()
        },
        releaseStore: () => domain.storeLease.release(),
        async cleanupDiscovery() {
          await transport?.cleanupDiscovery()
          signalTray()
        },
        async closeControl() {
          await transport?.finalize(control.finalizationReceipt())
          await transport?.close()
          session?.revokeAll()
          closed = true
          resolveClosed()
        },
      },
    })
    app.operationCatalog.setHostControl(control)
    const handleControl = (action, params = {}) => {
      const checked = { ...params, expectedGeneration: generation }
      if (action === 'shellStatus' || action === 'shellMcp') {
        const state = control.state(checked)
        if (!state.acceptingBusiness || !entryControl) throw fail('PRECONDITION_FAILED', 'entry-not-ready')
        const service = () => {
          const { available, busy, enabled } = entryControl.entryStatus().mcp
          return { available, busy, enabled }
        }
        if (action === 'shellStatus') {
          const counts = app.records?.activeTaskCounts()
          return { generation, mcp: service(), running: counts?.running ?? null, queued: counts?.queued ?? null }
        }
        return entryControl.setMcpEnabled(params.enabled).then(() => ({ mcp: service() }))
      }
      if (action === 'state') return control.state(checked)
      if (action === 'operation') return control.operation(params.operationId, checked)
      if (action === 'drain' || action === 'exit') return control[action](checked)
      throw fail('INVALID_ARGUMENT', 'invalid-request')
    }
    const host = {
      desktopPreferences: basename(domain.canonicalStore) === 'store.sqlite'
        ? command => desktopPreferences(dirname(domain.canonicalStore), command) : undefined,
      generation, dataDomainRef: domain.dataDomainRef, lifetime, control, whenClosed,
      get closed() { return closed },
      get session() { return session },
      get info() { return httpInfo },
      handleControl,
      signalTray,
      bindHttp(origin, entries) {
        if (lifetime !== 'resident') throw fail('CONFLICT', 'temporary-owner')
        if (!app.events) throw fail('PRECONDITION_FAILED', 'event-bridge-required')
        if (session) throw fail('CONFLICT', 'owner-http-already-bound')
        session = createHostSession({ dataDomainRef: domain.dataDomainRef, generation, lifetime, origin,
          isOwnerHeld: () => control.storeOwnership === 'held' })
        entryControl = entries
        httpInfo = { url: origin }
        signalTray()
        return session
      },
      browserBootstrap() {
        if (!session) throw fail('PRECONDITION_FAILED', 'owner-http-unavailable')
        return session.issueBootstrap()
      },
    }
    app.host = host
    app.reused = false
    app.generation = generation
    app.dataDomainRef = domain.dataDomainRef
    app.dispose = async ({ budgetMs = 30_000 } = {}) => {
      if (closed) return
      const accepted = control.exit({ expectedGeneration: generation, budgetMs })
      await control.waitForAttempt()
      if (!closed) {
        const operation = control.operation(accepted.operationId, { expectedGeneration: generation })
        throw new KernelError('PRECONDITION_FAILED', 'Host shutdown is incomplete', { reason: operation.reason,
          generation, operationId: operation.operationId, phase: operation.phase })
      }
    }
    // Host projection is owner-only and is not part of the ordinary business
    // event reader set. HTTP passes an owner capability after authentication.
    if (app.events) app.events.registerOwnerState?.('host', () => control.state())
    transport = createHostTransport({ directory, dataDomainRef: domain.dataDomainRef,
      registrationId: domain.registrationId, generation, lifetime,
      getState: () => control.state(), getSession: () => session,
      getInfo: () => ({ ...httpInfo, ownerConfigBinding: binding }), handleControl,
      waitForAttempt: () => control.waitForAttempt(),
      handleBusiness: async (method, input, { signal } = {}) => {
        if (method === 'cli.invoke') {
          const { ownerCli } = await import('./cli-entry.mjs')
          return ownerCli(app, input.operation, input.input, { signal })
        }
        if (!method.startsWith('mcp.')) return app.operations.invoke(method, input, { signal })
        const { ownerMcp } = await import('./mcp.mjs')
        return ownerMcp(app, method, input, { signal })
      },
    })
    await transport.start()
    if (process.platform === 'win32' && lifetime === 'resident' && basename(domain.canonicalStore) === 'store.sqlite') {
      try { trayKey = shellKey(dirname(domain.canonicalStore)) } catch { /* optional session identity */ }
      if (trayKey && app.records) {
        let last = app.records.activeTaskCounts()
        detachCounts = app.ctx.on('domain/changed', change => {
          if (change.domain !== 'ivoraige_records' || !['documents', 'imports'].includes(change.table)) return
          const counts = app.records.activeTaskCounts()
          if (counts.running !== last.running || counts.queued !== last.queued) signalTray()
          last = counts
        })
      }
    }
    control.ready()
    return app
  } catch (error) {
    let cleanupFailure
    try {
      await closeEntries()
      await app?.operationCatalog?.close()
      await app?.resources?.close()
      await app?.tasks?.close()
      await app?.components?.close()
      await app?.events?.close()
      await app?.disposeStorage()
    } catch (cleanupError) { cleanupFailure = cleanupError }
    if (error.cleanupIncomplete || cleanupFailure) unconfirmedLeases.add(domain.storeLease)
    if (!error.cleanupIncomplete && !cleanupFailure) {
      domain.storeLease.release()
      await transport?.cleanupDiscovery()
      await transport?.close()
    }
    throw error
  }
}
