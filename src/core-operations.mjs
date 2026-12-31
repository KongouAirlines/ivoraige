import { KernelError } from './errors.mjs'
import { parameters, results, paginate, taskView, canonicalInputFormats } from './protocol.mjs'
import { pluginCatalog } from './plugin-catalog.mjs'
import { resourcePolicy } from './resource-policy.mjs'
import { ordinaryCandidate, describeOrdinaryPreview, runOrdinaryPreview } from './ordinary-tools.mjs'

function capabilityHandlers(ctx, ops) {
  const plugins = components => pluginCatalog(components, ctx.get('ivoraige.components'), ctx.get('ivoraige.parse'))
  return {
    pluginList: async () => ({ plugins: await plugins(ctx.get('ivoraige.parse')?.componentStatus() ?? {}) }),
    capabilities: async () => {
      const parser = ctx.get('ivoraige.parse')
      const settingsPages = ctx.get('ivoraige.settingsPages')?.list() ?? []
      const hasRecords = Boolean(ctx.get('ivoraige.records'))
      const hasTasks = Boolean(ctx.get('ivoraige.tasks'))
      const components = parser?.componentStatus() ?? {}
      return { features: [
        ...(hasRecords ? ['documents', 'workbench', 'current-translation'] : []),
        ...(hasRecords && hasTasks ? ['draft-segment-retry', 'draft-batch-retry', 'ordinary-text-requests'] : []),
        ...(hasRecords && hasTasks ? ['document-context'] : []),
        ...(hasRecords && hasTasks && ctx.get('ivoraige.projectTerms') ? ['document-term-refresh'] : []),
        ...(hasRecords ? ['projects'] : []),
        ...(hasTasks ? ['tasks'] : []),
        ...(hasTasks && typeof ctx.get('ivoraige.translationModel')?.selectReference === 'function'
          ? ['translation-run-overrides'] : []),
        ...(ctx.get('ivoraige.components') ? ['component-installation'] : []),
        ...(settingsPages.length ? ['settings'] : []),
      ], settingsPages, plugins: await plugins(components),
      inputFormats: canonicalInputFormats(parser?.listFormats() ?? []),
      outputFormats: ctx.get('ivoraige.outputs').listFormats(), components,
      capabilities: ctx.get('ivoraige.capabilities')?.list() ?? [],
      operations: ctx.get('ivoraige.operationCatalog').list().map(({ id, requires, longRunning, cancellable }) =>
        ({ id, requires, longRunning, cancellable, available: ctx.get('ivoraige.operationCatalog').available({ id, requires }) })),
      resourceLimits: { ...resourcePolicy, maxArtifactBytes: ctx.get('ivoraige.resources')?.maxArtifactBytes ?? null },
      ...(ops.dataDirectory ? { dataDirectory: ops.dataDirectory } : {}) }
    },
  }
}

function recordHandlers(ctx, ops) {
  const records = () => ctx.get('ivoraige.records')
  const tasks = () => ctx.get('ivoraige.tasks')
  function translationPage(docId, contentMode, { targetLang, ...page }) {
    const { sourceBinding: binding, document: provenance } = records().record(docId)
    const parser = ctx.get('ivoraige.parse')
    const views = ['readable-text']
    // Preserve replayable tokens for editing. Readers see the adapter's
    // projection of the exact same text, including source-only segments.
    if (parser && !parser.outputViewError(binding, { views, provenance })) {
      const project = units => parser.projectOutputView({ sourceBinding: binding, document: provenance, units }, { views }).units
      const original = project(page.items.map(item => ({ ...item, text: item.unit.sourceText })))
      page.items = project(page.items).map((item, index) => ({ ...item, sourceText: original[index].readableText }))
    }
    const outputs = ctx.get('ivoraige.outputs')
    const options = { contentMode, targetLang, binding, provenance }
    const outputFormats = (outputs?.listFormats(options) ?? []).filter(format => {
      try { outputs.get(format, options); return true }
      catch (error) {
        if (error instanceof KernelError && ['CONFLICT', 'COMPONENT_MISSING', 'PRECONDITION_FAILED'].includes(error.code)) return false
        throw error
      }
    })
    return { ...page, targetLang, outputFormats }
  }
  return {
    importDocument: async p => {
      const { language, origin, sourceId, externalRef, projectId, background, requestId, ...file } = p
      if (projectId) records().getProject(projectId)
      return records().withTextRequest(requestId, undefined, reservedTaskId =>
        tasks().importDocument(file, { language, origin, sourceId, externalRef, projectId },
          { wait: projectId || background ? false : undefined, waitForQueued: false, legacyWire: true, reservedTaskId }))
    },
    createProject: async p => ({ project: await records().createProject(p.title) }),
    listProjects: async p => paginate(records().listProjects().sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)), p),
    getProject: async p => ({ project: records().getProject(p.projectId) }),
    listProjectDocuments: async p => paginate(records().listProjectDocuments(p.projectId)
      .sort((a, b) => b.importedAt.localeCompare(a.importedAt) || a.id.localeCompare(b.id)), p),
    listProjectTasks: async p => paginate(records().listProjectTasks(p.projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).map(taskView), p),
    getProjectTask: async (p, { signal }) => {
      records().getProjectTask(p.projectId, p.taskId)
      return { task: taskView(await ops.waitTask(p.taskId, p.waitSeconds, signal)) }
    },
    addProjectDocument: async p => ({ document: await records().addDocumentToProject(p.projectId, p.docId) }),
    listDocuments: async p => paginate(records().listDocuments().filter(item =>
      (!p.origin || item.origin === p.origin) && (!p.format || item.format === p.format)), p),
    getDocument: async p => ({ document: records().getDocument(p.docId, { includeTranslationTargets: true }) }),
    applyDirectTranslation: async p => records().applyDirectTranslation(p.docId, p),
    listDirectTranslationUnits: async p => translationPage(p.docId, 'direct-translation',
      records().getDirectTranslation(p.docId, p.translationTaskId, p)),
    listUnits: async p => p.view === 'current' ?
      translationPage(p.docId, 'current-translation', records().getCurrentTranslation(p.docId, p)) :
      paginate(records().listUnits(p.docId, p).filter(item => p.filter === 'all' ||
      (p.filter === 'accepted' && item.acceptedRevisionId) || (p.filter === 'draft' && item.draftRevisionId) ||
      (p.filter === 'untranslated' && item.translatable && !item.acceptedRevisionId && !item.draftRevisionId)), p),
    getUnit: async p => records().getUnit(p.unitId, p),
    listRevisions: async p => paginate(records().listRevisions(p.unitId, p), p),
    writeRevision: async p => ({ revision: await records().writeRevision(p.unitId, { ...p, origin: 'human' }) }),
    acceptRevision: async p => ({ accepted: await records().acceptRevision(p.revisionId, p) }),
    unaccept: async p => records().unaccept(p.unitId, p),
    translate: async ({ requestId, routesRevision, ...request }) =>
      records().withTextRequest(requestId, request.docId, reservedTaskId => ops.withModelAdmission(() => {
        // A user may have confirmed a destination before a queued import.
        // Check it under the same lock used for edits and freezeAdmission.
        if (routesRevision !== undefined && ops.settings().referenceForms().routeForm.revision !== routesRevision)
          throw new KernelError('CONFLICT', 'Translation service changed. Check the destination before translating again.',
            { reason: 'route-changed' })
        return tasks().submit(request.docId, { ...request, reservedTaskId })
      })),
    ordinaryCandidate: async (p, { signal }) => ordinaryCandidate(records(), ctx.get('ivoraige.translationModel'), p, signal),
    getOrdinaryPreview: async p => describeOrdinaryPreview(ops.settings(), p.connectionId === undefined ? undefined : p),
    ordinaryPreview: async (p, { signal }) => runOrdinaryPreview(ops.settings(), ctx.get('credentials'), p, signal),
    exportDocument: async p => tasks().exportDocument(p.docId, p),
    listArtifacts: async p => paginate(records().listArtifacts(p.docId), p),
    listArtifactCleanup: async p => paginate(records().listArtifactCleanup(p.docId), p),
    deleteArtifact: async p => {
      const candidate = records().artifactCandidate(p.docId, p.artifactId)
      if (p.fileAction === 'delete-owned') {
        if (candidate.managedFile !== true)
          throw new KernelError('PRECONDITION_FAILED', 'Artifact file is not managed')
        if (!ctx.get('ivoraige.resources') || !ctx.get('ivoraige.export'))
          throw new KernelError('COMPONENT_MISSING', 'Managed artifact deletion requires resource access and export ownership')
      }
      return records().deleteArtifact(p.docId, p.artifactId, { deleteOwned: p.fileAction === 'delete-owned',
        ...(p.fileAction === 'delete-owned' ? { unlinkFile: (path, digest) => ops.removeOwnedFile(path, digest) } : {}) })
    },
    listSnapshots: async p => paginate(records().listSnapshots(p.docId, p), p),
    getSnapshot: async p => ({ snapshot: records().getSnapshot(p.docId, p.snapshotId) }),
    deleteSnapshot: async p => { await records().deleteSnapshot(p.docId, p.snapshotId); return { deleted: true } },
    listTasks: async p => paginate(records().listTasks(p).filter(task =>
      (!p.kind || p.kind === task.kind) && (!p.state || p.state === task.state))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(taskView), p),
    getTask: async (p, { signal }) => ({ task: taskView(await ops.waitTask(p.taskId, p.waitSeconds, signal)) }),
    pauseTask: async p => ({ task: taskView(await tasks().pause(p.taskId)) }),
    resumeTask: async p => ({ task: taskView(await ops.withModelAdmission(() => tasks().resume(p.taskId))) }),
    cancelTask: async p => ({ task: taskView(await tasks().cancel(p.taskId)) }),
    abandonTask: async p => ({ task: taskView(await tasks().abandon(p.taskId)) }),
  }
}

function settingsHandlers(ctx, ops) {
  const runtime = () => ctx.get('ivoraige.runtimeSettings')
  const translationEntry = () => ctx.get('ivoraige.translationEntrySettings')
  return {
    getInterfaceLocale: async () => ctx.get('ivoraige.interfaceLocale').get(),
    updateInterfaceLocale: async p => ctx.get('ivoraige.interfaceLocale').update(p),
    getRuntimeSettings: async () => ({ settings: runtime().get() }),
    // Translation admission and default edits share ordering, but editing a
    // default does not mutate the pinned settings of an active task.
    updateRuntimeSettings: async p => ({ settings: await ops.withModelAdmission(() => runtime().update(p)) }),
    getFirstRun: async () => ({ progress: ctx.get('ivoraige.firstRun').get() }),
    updateFirstRun: async p => ({ progress: await ctx.get('ivoraige.firstRun').update(p) }),
    getTranslationEntry: async () => ({ preference: translationEntry().get() }),
    updateTranslationEntry: async p => ({ preference: await translationEntry().update(p) }),
    getSettings: async () => ({ settings: await ops.settings().get() }),
    selectModelPreset: async p => ({ settings: await ops.changeModel(() => ctx.get('ivoraige.publicModels').select(p)) }),
    updateSettings: async p => ({ settings: await ops.changeModel(() => ops.settings().update(p)) }),
    getModelReferenceImpact: async p => ({ impact: await ops.settings().referenceImpact(p) }),
    updateModelConnection: async p => ({ settings: await ops.changeModel(() => ops.settings().updateConnection(p)) }),
    removeModelReference: async p => ({ settings: await ops.changeModel(() => ops.settings().removeReference(p)) }),
    clearTranslationModel: async p => ({ settings: await ops.changeModel(() => ops.settings().clearSelection(p)) }),
    setCredential: async p => ops.changeModel(() => ops.settings().setCredential(p)),
  }
}

function promptHandlers(ctx) {
  const library = () => ctx.get('ivoraige.prompts')
  return {
    getPromptLibrary: async () => ({ library: { ...await library().list(),
      selectedModel: ctx.get('ivoraige.translationModel')?.configuration?.() ?? null } }),
    copyPrompt: async p => ({ template: await library().copyTemplate(p) }),
    updatePrompt: async p => ({ template: await library().updateTemplate(p) }),
    bindPrompt: async p => {
      if (p.docId) {
        const records = ctx.get('ivoraige.records')
        if (!records) throw new KernelError('COMPONENT_MISSING', 'Document records are unavailable')
        records.getDocument(p.docId)
      }
      return { binding: await library().bind(p) }
    },
    restorePrompt: async p => library().restore(p),
    resolvePrompt: async p => ({ selection: await library().resolve(p) }),
  }
}

function componentHandlers(ops) {
  return {
    pluginChange: (p, { dispose }) => ops.components().changePlugin(p, { dispose }),
    componentStatus: async () => ops.components().status(),
    componentCatalog: async () => ({ catalog: await ops.components().catalog() }),
    componentInstall: async p => ops.components().install(p),
    componentLocal: async p => ops.components().installLocal({ manifestPath: p.path }),
    componentTask: async p => ({ task: await ops.components().getTask(p.taskId) }),
    componentCancel: async p => ({ task: await ops.components().cancel(p.taskId) }),
  }
}

const documentOps = new Set(['listDirectTranslationUnits', 'listDocuments', 'getDocument', 'listUnits', 'getUnit', 'listRevisions',
  'writeRevision', 'acceptRevision', 'unaccept', 'listArtifacts', 'listArtifactCleanup',
  'deleteArtifact', 'listSnapshots', 'getSnapshot',
  'deleteSnapshot', 'listTasks', 'createProject', 'listProjects', 'getProject', 'listProjectDocuments',
  'listProjectTasks', 'addProjectDocument'])
const taskOps = new Set(['importDocument', 'translate', 'exportDocument', 'getTask', 'getProjectTask', 'pauseTask',
  'resumeTask', 'cancelTask', 'abandonTask'])
const taskAdmissions = new Set(['importDocument', 'translate', 'exportDocument', 'resumeTask',
  'componentInstall', 'componentLocal', 'pluginChange'])
const requestWaits = new Set(['getTask', 'getProjectTask', 'ordinaryCandidate', 'ordinaryPreview'])

export const inject = ['ivoraige.operationCatalog', 'ivoraige.operations']
export function apply(ctx) {
    const catalog = ctx.get('ivoraige.operationCatalog')
    const ops = ctx.get('ivoraige.operations')
    const handlers = { ...capabilityHandlers(ctx, ops), ...recordHandlers(ctx, ops),
      ...settingsHandlers(ctx, ops), ...promptHandlers(ctx), ...componentHandlers(ops) }
    for (const [id, handler] of Object.entries(handlers)) {
      const requires = id === 'capabilities' ? ['ivoraige.outputs'] :
        id === 'ordinaryCandidate' ? ['ivoraige.records', 'ivoraige.translationModel'] :
        ['getOrdinaryPreview', 'ordinaryPreview'].includes(id) ? ['ivoraige.modelSettings'] :
        ['getPromptLibrary', 'copyPrompt', 'updatePrompt', 'bindPrompt', 'restorePrompt', 'resolvePrompt'].includes(id) ? ['ivoraige.prompts'] :
        id.startsWith('component') || id === 'pluginChange' ? ['ivoraige.components'] :
          ['getRuntimeSettings', 'updateRuntimeSettings'].includes(id) ? ['ivoraige.runtimeSettings'] :
          ['getFirstRun', 'updateFirstRun'].includes(id) ? ['ivoraige.firstRun'] :
          ['getTranslationEntry', 'updateTranslationEntry'].includes(id) ? ['ivoraige.translationEntrySettings'] :
          ['getInterfaceLocale', 'updateInterfaceLocale'].includes(id) ? ['ivoraige.interfaceLocale'] :
          id === 'selectModelPreset' ? ['ivoraige.publicModels'] :
          ['getSettings', 'updateSettings', 'getModelReferenceImpact', 'updateModelConnection', 'removeModelReference',
            'clearTranslationModel', 'setCredential'].includes(id) ? ['ivoraige.modelSettings'] :
            id === 'importDocument' ? ['ivoraige.records', 'ivoraige.tasks', 'ivoraige.parse', 'ivoraige.import'] :
            ['writeRevision', 'acceptRevision', 'applyDirectTranslation'].includes(id) ? ['ivoraige.records', 'ivoraige.parse'] :
            id === 'exportDocument' ? ['ivoraige.records', 'ivoraige.tasks', 'ivoraige.export', 'ivoraige.outputs'] :
            taskOps.has(id) ? ['ivoraige.records', 'ivoraige.tasks'] :
              documentOps.has(id) ? ['ivoraige.records'] : []
      ctx.effect(() => catalog.register({ id, inputSchema: parameters[id], resultSchema: results[id],
        requires, handler, longRunning: taskAdmissions.has(id),
        ownerOnly: ['getFirstRun', 'updateFirstRun', 'pluginChange', 'componentInstall', 'componentLocal', 'componentCancel'].includes(id),
        ...(id === 'ordinaryCandidate' ? { isAvailable: () =>
          typeof ctx.get('ivoraige.translationModel')?.rewrite === 'function' } : {}),
        ...(id === 'exportDocument' ? { isAvailable: () =>
          ['source', 'accepted-translation', 'direct-translation', 'current-translation'].some(contentMode =>
            ctx.get('ivoraige.outputs').listFormats({ contentMode }).length > 0) } : {}),
        ...(['updateSettings', 'selectModelPreset', 'setCredential'].includes(id) ? { preflight: () => ops.assertNoActiveTranslations() } : {}),
        cancellable: requestWaits.has(id) ? 'request' : taskAdmissions.has(id) ? 'task' : 'none' }))
    }
}
export const CoreOperations = { inject, apply }
