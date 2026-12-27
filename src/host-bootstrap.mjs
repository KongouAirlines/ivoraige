import './runtime.mjs'
import { basename, dirname, relative } from 'node:path'
import { desktopPreferences } from './desktop-preferences.mjs'
import { randomUUID } from 'node:crypto'
import { attachHost, hostConfigBinding, persistentHostBinding } from './host-client.mjs'
export { attachHost, hostConfigBinding, persistentHostBinding }
import { KernelError } from './errors.mjs'
import { createHostDomain, hostRegistryDirectory, readHostCandidate } from './host-domain.mjs'
import { trayNotifications } from './host-notification.mjs'
import { HostControl } from './host-control.mjs'
import { createHostTransport } from './host-transport.mjs'
import { createHostSession } from './host-session.mjs'
import { inspectRetentionDomain } from './retention-domain.mjs'

// Retain ambiguous leases even when construction never returned an app.
// Garbage collection must not accidentally admit a second writer.
const unconfirmedLeases = new Set()
const fail = (code, reason, details = {}) => new KernelError(code, reason, { reason, ...details })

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
      // A crashed one-shot command can leave a marker. Only the real store
      // lease, acquired below, can distinguish it from a live temporary writer.
      if (!['owner-absent', 'owner-unreachable', 'temporary-owner', 'registry-intent-pending'].includes(error.details?.reason) &&
          !['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error
    }
  }
  // Runtime/output configuration is not durable domain identity.
  // A stopped owner can reopen with changed runtime options; live attach still
  // compares the full binding and cannot silently switch the existing writer.
  const persistentBinding = persistentHostBinding(binding)
  // Only defer contention on the initial ownership transaction. Nothing
  // after opening DSH, taking a migration lease, or composing may be replayed.
  const claim = () => createHostDomain({ store, ownerConfigBinding: persistentBinding, registryRoot },
    { prepareStore: inspectRetentionDomain, deferBusy: attach })
  let domain = await claim()
  if (!domain) {
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      await new Promise(done => setTimeout(done, 50))
      const timeoutMs = Math.ceil(deadline - performance.now())
      if (timeoutMs <= 0) break
      try { return await attachHost({ ...attachment, timeoutMs }) }
      catch (cause) {
        if (!['owner-absent', 'owner-unreachable', 'registry-intent-pending'].includes(cause.details?.reason) &&
            !['ENOENT', 'ECONNREFUSED'].includes(cause.code)) throw cause
        // A release probe, an interrupted creator, or a maintenance lease
        // publishes no endpoint. Explicit starts can compete for the actual
        // lock again. A failed attach is never proof that the lock is free.
        if (performance.now() < deadline && (domain = await claim())) break
      }
    }
    if (!domain) throw fail('CONFLICT', 'owner-unreachable')
  }
  let app, transport, session, entryControl, httpInfo = null, control
  const directory = hostRegistryDirectory(registryRoot)
  let shutdownEntries = false, closed = false
  let notifications
  let entryRevision = 0
  const signalTray = () => notifications?.signal()
  let resolveClosed
  const whenClosed = new Promise(done => { resolveClosed = done })
  const closeEntries = async () => {
    if (shutdownEntries) return
    await app?.ctx.get('ivoraige.httpEntry')?.close()
    await app?.ctx.get('ivoraige.mcpEntry')?.close()
    await app?.ctx.get('ivoraige.cliEntry')?.close()
    shutdownEntries = true
  }
  try {
    app = await compose({ ...options, store: domain.canonicalStore }, { storeLease: domain.storeLease, generation, lifetime })
    control = new HostControl({ dataDomainRef: domain.dataDomainRef, generation, lifetime,
      getStateRevision: () => app.events && !app.events.closed ? app.events.stateRevision : null,
      onChange: () => {
        if (control && !control.accepting) {
          app.operationCatalog?.stopAccepting()
          app.tasks?.stopAccepting()
          app.components?.stopAccepting()
          app.resources?.stopAccepting()
        }
        if (lifetime === 'resident') signalTray()
        app.events?.publish('host.changed', { ownerOnly: true })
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
          notifications?.close()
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
    async function assertPublishedOwner() {
      // Confirm the resident identity and pending source/target intents in
      // the owner, even when a native client already checked discovery.
      const candidate = await readHostCandidate({ store: domain.canonicalStore, registryRoot })
      if (!candidate || candidate.record.domainId !== domain.dataDomainRef ||
          candidate.record.registrationId !== domain.registrationId ||
          candidate.record.fileIdentity.dev !== domain.fileIdentity.dev ||
          candidate.record.fileIdentity.ino !== domain.fileIdentity.ino)
        throw fail('CONFLICT', 'domain-registration-mismatch')
    }
    async function changeShellMcp(params, signal) {
      if (params.dataDomainRef !== domain.dataDomainRef || params.registrationId !== domain.registrationId)
        throw fail('CONFLICT', 'stale-generation')
      await assertPublishedOwner()
      control.assertAcceptingBusiness()
      if (!entryControl?.entryStatus()?.mcp || !entryControl.setMcpEnabled)
        throw fail('PRECONDITION_FAILED', 'entry-not-ready')
      await entryControl.setMcpEnabled(params.enabled, signal)
      return { enabled: params.enabled, generation }
    }
    const handleControl = (action, params = {}, { signal } = {}) => {
      const checked = { ...params, expectedGeneration: generation }
      if (action === 'state') return control.state(checked)
      if (action === 'shellMcp') return changeShellMcp(params, signal)
      if (action === 'operation') return control.operation(params.operationId, checked)
      if (action === 'drain' || action === 'exit') return control[action](checked)
      throw fail('INVALID_ARGUMENT', 'invalid-request')
    }
    const host = {
      async mcpConfiguration() {
        const { mcpConfiguration } = await import('./mcp-configuration.mjs')
        return mcpConfiguration(domain.canonicalStore, { registryRoot: dirname(directory) })
      },
      desktopPreferences: basename(domain.canonicalStore) === 'store.sqlite'
        ? command => desktopPreferences(dirname(domain.canonicalStore), command) : undefined,
      generation, dataDomainRef: domain.dataDomainRef, lifetime, control, whenClosed,
      get closed() { return closed },
      get session() { return session },
      get info() { return httpInfo },
      handleControl, signalTray,
      signalEntryChange() {
        ++entryRevision
        signalTray()
        // The paired window reads the current state via /api/entries. Neither
        // the address nor the setting belongs in ordinary business events.
        app.events?.publish('entries.changed', { ownerOnly: true })
      },
      bindHttp(origin, entry) {
        if (lifetime !== 'resident') throw fail('CONFLICT', 'temporary-owner')
        if (!app.events) throw fail('PRECONDITION_FAILED', 'event-bridge-required')
        if (session) throw fail('CONFLICT', 'owner-http-already-bound')
        session = createHostSession({ dataDomainRef: domain.dataDomainRef, generation, lifetime, origin,
          isOwnerHeld: () => control.storeOwnership === 'held' })
        entryControl = entry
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
    if (app.events) {
      app.events.registerOwnerState?.('host', () => control.state())
      app.events.registerOwnerState?.('entries', () => ({ revision: entryRevision }))
    }
    // Bind only the running app and its own bundled Node, never a launcher
    // that happened to attach later to the same user's data directory.
    const installation = process.env.IVORAIGE_INSTALL_STATE &&
      await (await import('./windows-installation.mjs')).installedWindowsApp()
    transport = createHostTransport({ directory, dataDomainRef: domain.dataDomainRef,
      installation: installation && !relative(installation.runtime, process.execPath) ? installation : null,
      assertIdle(closed) {
        control.assertAcceptingBusiness()
        const counts = app.records.activeTaskCounts()
        if (counts.running !== 0 || counts.queued !== 0 || control.admissions.size ||
            app.tasks.hasActivity() || app.operationCatalog.hasActivity() || app.components?.hasActivity() ||
            app.resources.hasActivity() || app.ctx.get('ivoraige.projectWorkflow').hasActivity())
          throw fail('CONFLICT', 'maintenance-owner-busy')
        if (entryControl?.hasActivity(closed)) throw fail('CONFLICT', 'maintenance-views')
      },
      registrationId: domain.registrationId, generation, lifetime,
      getState: () => control.state(), getSession: () => session,
      getInfo: () => ({ ...httpInfo, ownerConfigBinding: binding }), handleControl,
      async getSummary() {
        await assertPublishedOwner()
        const counts = control.accepting ? app.records?.activeTaskCounts() : null
        return { mcp: entryControl?.entryStatus()?.mcp,
          running: counts?.running ?? null, queued: counts?.queued ?? null }
      },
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
    notifications = trayNotifications(app, domain.canonicalStore, lifetime)
    if (lifetime === 'ephemeral') signalTray()
    control.ready()
    return app
  } catch (error) {
    let cleanupFailure
    try {
      notifications?.close()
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
