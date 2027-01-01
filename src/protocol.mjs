import { z } from '../dist/dsh.mjs'
import { MAX_TRANSLATION_TIMEOUT_MS } from './request-timeout.mjs'
import { firstRunChoices } from './first-run-choices.mjs'
import { translationLanguages } from './translation-languages.mjs'
import { KernelError } from './errors.mjs'

export { API_VERSION, serialize, errorEnvelope } from './protocol-envelope.mjs'
export const canonicalInputFormats = formats => [...new Set(formats.map(format => format === 'markdown' ? 'md' : format))]
const id = z.string().min(1)
const lang = z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/).refine(value => value !== 'auto')
const document = { docId: id }
const unit = { unitId: id, targetLang: lang }
const page = { cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }
const lock = id.nullable()
const shape = fields => z.object(fields).strict()
const modelReference = shape({ connectionId: id, model: id })
const translationEntryMode = z.enum(['remember', 'fixed'])
const translationEntryReference = modelReference.nullable()
const translationEntryLanguage = z.enum(translationLanguages.map(([code]) => code))
const translationEntryLanguages = shape({ source: translationEntryLanguage, target: translationEntryLanguage })
  .refine(({ source, target }) => source !== target, { path: ['target'], message: 'Source and target must be different' })
const progressFields = Object.fromEntries(Object.entries(firstRunChoices).map(([key, choices]) => [key, z.enum(choices)]))
const progressVersion = id.max(80)
const windowId = z.string().uuid()
const firstRunResult = shape({ progress: shape({ ...progressFields, revision: progressVersion,
  busy: z.boolean(), translated: z.boolean().nullable() }) })
export const parameters = {
  capabilities: shape({}),
  pluginList: shape({}),
  pluginChange: shape({ id: z.string().trim().min(1), action: z.enum(['install', 'disable', 'enable', 'remove', 'restore']),
    path: z.string().regex(/\S/).optional(), confirm: z.literal(true).optional() })
    .refine(p => p.action === 'install' || p.path === undefined && p.confirm === undefined,
      { message: 'Only installation accepts a local package or download confirmation' }),
  componentStatus: shape({}), componentCatalog: shape({}),
  componentInstall: shape({ id: z.literal('babeldoc') }),
  componentLocal: shape({ path: id }),
  componentTask: shape({ taskId: id }), componentCancel: shape({ taskId: id }),
  importDocument: shape({ path: id.optional(), contentBase64: z.string().optional(), format: id.optional(),
    adapterId: id.optional(), parseMode: id.optional(), background: z.boolean().optional(), requestId: z.string().uuid().toLowerCase().optional(),
    title: z.string().optional(), language: lang, sourceId: id.optional(), externalRef: z.string().optional(), projectId: id.optional(),
    origin: z.enum(['manual', 'cli', 'mcp', 'zotero']).default('manual') })
    .refine(p => !p.requestId || (p.origin === 'manual' && p.format === 'txt' && !!p.contentBase64 &&
      !p.projectId && !p.path && !p.sourceId && !p.externalRef && !p.adapterId && !p.parseMode && !p.background),
    { message: 'Request IDs apply to ordinary inline text only' }),
  createProject: shape({ title: z.string().trim().min(1).max(160) }),
  listProjects: shape({ ...page }), getProject: shape({ projectId: id }),
  listProjectDocuments: shape({ projectId: id, ...page }),
  listProjectTasks: shape({ projectId: id, ...page }),
  getProjectTask: shape({ projectId: id, taskId: id, waitSeconds: z.coerce.number().min(0).max(60).optional() }),
  addProjectDocument: shape({ projectId: id, docId: id }),
  listDocuments: shape({ ...page, origin: z.string().optional(), format: z.string().optional() }),
  getDocument: shape(document),
  applyDirectTranslation: shape({ ...document, projectId: id, translationTaskId: id, targetLang: lang }),
  listDirectTranslationUnits: shape({ ...document, translationTaskId: id, ...page }),
  listUnits: shape({ ...document, targetLang: lang, ...page, view: z.literal('current').optional(), aroundUnitId: id.optional(),
    filter: z.enum(['all', 'untranslated', 'draft', 'accepted']).default('all') })
    .refine(p => !p.view || p.filter === 'all', { message: 'The current view requires all units' })
    .refine(p => !p.aroundUnitId || p.view === 'current' && p.cursor === undefined,
      { message: 'Locating a unit requires the current view without a cursor' }),
  getUnit: shape({ ...unit, docId: id.optional(), projectId: id.optional(), translationTaskId: id.optional() })
    .refine(p => !p.translationTaskId || !!(p.docId && p.projectId),
      { path: ['translationTaskId'], message: 'A direct suggestion requires its project and document' }),
  listRevisions: shape({ ...unit, ...page }),
  writeRevision: shape({ ...unit, baseRevisionId: lock, text: z.string().min(1) }),
  acceptRevision: shape({ revisionId: id, expectedAcceptedRevisionId: lock }),
  unaccept: shape({ ...unit, expectedAcceptedRevisionId: lock }),
  translate: shape({ ...document, targetLang: lang, mode: z.enum(['fast', 'careful', 'direct']).default('fast'),
    unitIds: z.array(id).optional(), promptTemplateId: id.optional(), retryFailedFrom: id.optional(),
    fillMissing: z.literal(true).optional(), retryFailedTaskIds: z.array(id).min(2).optional(),
    documentContext: z.literal(true).optional(), termPreviewKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    requestId: z.string().uuid().toLowerCase().optional(),
    modelRef: modelReference.optional(), routesRevision: z.number().int().nonnegative().optional(),
    timeoutMs: z.number().int().positive().max(MAX_TRANSLATION_TIMEOUT_MS).optional() })
    .refine(p => !p.requestId || p.mode === 'direct', { message: 'Request IDs require direct translation' })
    .refine(p => !p.fillMissing || p.mode === 'careful' && (p.unitIds === undefined ||
      (p.retryFailedFrom || p.retryFailedTaskIds) && p.unitIds.length > 0 && new Set(p.unitIds).size === p.unitIds.length),
      { message: 'Only a draft retry can select a nonempty set of failed segments' })
    .refine(p => !p.documentContext || p.fillMissing && !p.retryFailedTaskIds && !p.retryFailedFrom,
      { message: 'Document context requires a fresh project draft' })
    .refine(p => !p.termPreviewKey || p.mode === 'careful' && !p.fillMissing && !p.unitIds &&
      !p.retryFailedTaskIds && !p.retryFailedFrom && !p.promptTemplateId,
      { message: 'Term refresh requires the previewed draft selection' })
    .refine(p => !p.retryFailedTaskIds || p.fillMissing && !p.retryFailedFrom &&
      new Set(p.retryFailedTaskIds).size === p.retryFailedTaskIds.length && !p.promptTemplateId && !p.modelRef && !p.timeoutMs,
      { message: 'Batch retry requires distinct draft tasks and no overrides' }),
  ordinaryCandidate: shape({ ...document, ...unit, baseRevisionId: lock,
    mode: z.enum(['word', 'sentence']), draftText: z.string().min(1).max(32000),
    start: z.number().int().nonnegative(), end: z.number().int().positive(),
    instruction: z.string().max(500).optional(), modelRef: modelReference.optional() }),
  getOrdinaryPreview: shape({ connectionId: id.optional(), model: id.optional() })
    .refine(value => (value.connectionId === undefined) === (value.model === undefined),
      { message: 'connectionId and model must be provided together' }),
  ordinaryPreview: shape({ confirmed: z.literal(true), revision: z.string().regex(/^[a-f0-9]{64}$/),
    sourceText: z.string().min(1).max(16000), sourceLang: lang, targetLang: lang, modelRef: modelReference.optional() }),
  getPromptLibrary: shape({}),
  copyPrompt: shape({ sourceId: id.optional(), sourceVersion: id.optional(), name: id.optional() }),
  updatePrompt: shape({ id, expectedVersion: id, name: id.optional(), style: z.string().max(12000).optional() }),
  bindPrompt: shape({ pluginId: id, featureId: id, configurationId: id, docId: id.optional(), templateId: id }),
  restorePrompt: shape({ pluginId: id, featureId: id, configurationId: id, docId: id.optional() }),
  resolvePrompt: shape({ pluginId: id, featureId: id, configurationId: id, docId: id.optional(), templateId: id.optional() }),
  exportDocument: shape({ ...document, contentMode: z.enum(['source', 'accepted-translation', 'direct-translation', 'current-translation']).optional(),
    targetLang: lang.optional(), outputs: z.array(shape({ format: z.string().regex(/^[a-z][a-z0-9-]*$/),
      adapterId: id.optional(), out: id.optional() })).min(1),
    snapshotId: id.optional(), translationTaskId: id.optional(), onMissingAccepted: z.enum(['fail', 'skip']).optional() })
    .refine(value => value.contentMode === 'source' ? value.targetLang === undefined : value.targetLang !== undefined,
      { path: ['targetLang'], message: 'targetLang is required for translation and forbidden for source' })
    .refine(value => value.contentMode === 'direct-translation'
      ? (value.snapshotId ? !value.translationTaskId : !!value.translationTaskId) && value.onMissingAccepted === undefined
      : value.translationTaskId === undefined,
      { path: ['translationTaskId'], message: 'Direct translation export requires its finished task or an existing snapshot' })
    .refine(value => value.contentMode !== 'current-translation' || value.onMissingAccepted === undefined,
      { path: ['onMissingAccepted'], message: 'A current translation cannot skip missing segments' }),
  listArtifacts: shape({ ...document, ...page }), listSnapshots: shape({ ...document, ...page, targetLang: lang.optional() }),
  listArtifactCleanup: shape({ ...document, ...page }),
  deleteArtifact: shape({ ...document, artifactId: id, fileAction: z.enum(['retain', 'delete-owned']).default('retain') }),
  getSnapshot: shape({ ...document, snapshotId: id }), deleteSnapshot: shape({ ...document, snapshotId: id }),
  listTasks: shape({ ...page, docId: id.optional(), state: z.enum(['queued', 'running', 'paused', 'succeeded', 'failed', 'canceled', 'abandoned']).optional(),
    kind: z.enum(['import', 'translate', 'export']).optional() }),
  getTask: shape({ taskId: id, waitSeconds: z.coerce.number().min(0).max(60).optional() }),
  pauseTask: shape({ taskId: id }), resumeTask: shape({ taskId: id }), cancelTask: shape({ taskId: id }),
  abandonTask: shape({ taskId: id }),
  getFirstRun: shape({}),
  updateFirstRun: z.union([
    shape({ action: z.literal('claim'), windowId, subscriptionId: z.string().uuid().optional() }),
    shape({ action: z.enum(['renew', 'release']), windowId }),
    shape({ action: z.literal('save'), revision: progressVersion, windowId: windowId.optional(),
      changes: shape(progressFields).partial().refine(value => Object.keys(value).length > 0) }),
  ]),
  getTranslationEntry: shape({}),
  getInterfaceLocale: shape({}),
  updateInterfaceLocale: shape({ preference: z.enum(['en', 'zh']).nullable(), expected: id.nullable().optional() }),
  updateTranslationEntry: shape({ mode: translationEntryMode.optional(), expectedLanguages: translationEntryLanguages.optional(),
    fixed: translationEntryReference.optional(), last: translationEntryReference.optional(), languages: translationEntryLanguages.optional() }),
  getRuntimeSettings: shape({}),
  updateRuntimeSettings: shape({
    timeoutMs: z.number().int().positive().max(MAX_TRANSLATION_TIMEOUT_MS).nullable(),
    // Older open clients may still send a numeric revision; it must conflict, not save.
    revision: z.union([z.string().min(1).max(80), z.number().int().min(0)]),
  }),
  selectModelPreset: shape({ presetId: id, confirmed: z.literal(true),
    routesRevision: z.number().int().nonnegative(), selectedRevision: z.number().int().nonnegative() }),
  getSettings: shape({}), updateSettings: shape({
    provider: id, model: id,
    api: z.string().nullable().optional(), baseURL: z.string().nullable().optional(),
    credentialRef: z.string().nullable().optional(), reasoning: z.string().nullable().optional(),
    contextWindow: z.number().int().positive().nullable().optional(),
    maxTokens: z.number().int().positive().nullable().optional(),
    compat: z.unknown().optional(), reasoningEfforts: z.unknown().optional(),
    timeoutMs: z.number().int().positive().max(MAX_TRANSLATION_TIMEOUT_MS).nullable().optional(),
    select: z.boolean().optional(), selectOnly: z.boolean().optional(), newConnection: z.boolean().optional(),
    allowCredentialDestinationChange: z.boolean().optional(),
    routesRevision: z.number().int().min(0).optional(),
    selectedRevision: z.number().int().min(0).optional(),
  }),
  getModelReferenceImpact: shape({ connectionId: id, model: id.optional(),
    candidateBaseURL: z.string().nullable().optional() }),
  updateModelConnection: shape({ connectionId: id,
    api: z.string().nullable().optional(), baseURL: z.string().nullable().optional(),
    credentialRef: z.string().nullable().optional(), reasoning: z.string().nullable().optional(),
    compat: z.unknown().optional(), allowCredentialDestinationChange: z.boolean().optional(),
    routesRevision: z.number().int().nonnegative(), selectedRevision: z.number().int().nonnegative() }),
  removeModelReference: shape({ connectionId: id, model: id.optional(),
    routesRevision: z.number().int().nonnegative(), selectedRevision: z.number().int().nonnegative() }),
  clearTranslationModel: shape({ selectedRevision: z.number().int().nonnegative() }),
  setCredential: shape({ ref: id, value: z.string().min(1),
    expectedConnection: shape({ connectionId: id, model: id, routesRevision: z.number().int().nonnegative() }).optional() }),
}

// Result checks protect the shared entry boundary without changing the
// existing payloads. The catalog additionally rejects non-JSON values.
const result = fields => z.object(fields).passthrough()
const anyObject = result({})
const pageResult = result({ items: z.array(z.unknown()), nextCursor: z.string().optional() })
const segmentCount = z.number().int().nonnegative()
const directCoverage = shape({ total: segmentCount, translated: segmentCount, unchanged: segmentCount,
  failed: segmentCount, excluded: segmentCount, empty: segmentCount })
const taskResult = result({ task: z.object({ id: id, state: z.string() }).passthrough() })
const translationEntryResult = result({ preference: shape({ mode: translationEntryMode,
  fixed: translationEntryReference, last: translationEntryReference, languages: translationEntryLanguages }) })
const componentTaskResult = result({ task: z.object({ taskId: id, state: z.string() }).passthrough() })
export const results = {
  capabilities: result({ features: z.array(z.string()), settingsPages: z.array(z.unknown()),
    inputFormats: z.array(z.string()), outputFormats: z.array(z.string()) }),
  pluginList: result({ plugins: z.array(result({ id })) }), pluginChange: result({ taskId: id }),
  componentStatus: result({ installed: anyObject.nullable() }),
  componentCatalog: result({ catalog: result({ components: z.array(z.unknown()) }) }),
  componentInstall: result({ taskId: id }), componentLocal: result({ taskId: id }),
  componentTask: componentTaskResult, componentCancel: componentTaskResult,
  importDocument: result({ taskId: id }),
  createProject: result({ project: result({ id, title: id, createdAt: id, updatedAt: id }) }),
  listProjects: pageResult, getProject: result({ project: result({ id, title: id }) }),
  listProjectDocuments: pageResult, listProjectTasks: pageResult, getProjectTask: taskResult,
  addProjectDocument: result({ document: result({ id }) }),
  applyDirectTranslation: result({ added: segmentCount, existing: segmentCount, outdated: segmentCount, preserved: segmentCount }),
  listDirectTranslationUnits: pageResult.extend({ targetLang: lang, outputFormats: z.array(z.string()),
    coverage: directCoverage, firstFailureCursor: id.optional(), nextFailureCursor: id.optional() }),
  listDocuments: pageResult, getDocument: result({ document: result({ id }) }),
  listUnits: pageResult.extend({
    targetLang: lang.optional(), outputFormats: z.array(z.string()).optional(),
    coverage: directCoverage.extend({ missing: segmentCount, outdated: segmentCount }).optional(),
    retryGroups: z.array(shape({ taskId: id, count: segmentCount })).optional(),
    canSetContext: z.boolean().optional(),
    firstOutdatedUnitId: id.optional(), firstFailureCursor: id.optional(), nextFailureCursor: id.optional(), previousCursor: id.optional(),
  }), getUnit: result({ unit: z.object({ id }).passthrough(),
    directSuggestion: shape({ translationTaskId: id, text: z.string() }).optional() }), listRevisions: pageResult,
  writeRevision: result({ revision: result({ id }) }), acceptRevision: result({ accepted: result({ id }) }),
  unaccept: result({ accepted: z.null() }), translate: result({ taskId: id }),
  ordinaryCandidate: result({ text: id }),
  getOrdinaryPreview: result({ preview: anyObject.nullable() }),
  ordinaryPreview: result({ text: id }),
  getPromptLibrary: result({ library: anyObject }), copyPrompt: result({ template: anyObject }),
  updatePrompt: result({ template: anyObject }), bindPrompt: result({ binding: anyObject }),
  restorePrompt: result({ restored: z.literal(true) }), resolvePrompt: result({ selection: anyObject }),
  exportDocument: result({ taskId: id, snapshotId: id }),
  listArtifacts: pageResult, listArtifactCleanup: pageResult,
  deleteArtifact: result({ recordDeleted: z.boolean(), fileDeleted: z.boolean() }),
  listSnapshots: pageResult,
  getSnapshot: result({ snapshot: result({ id }) }), deleteSnapshot: result({ deleted: z.literal(true) }),
  listTasks: pageResult, getTask: taskResult, pauseTask: taskResult,
  resumeTask: taskResult, cancelTask: taskResult, abandonTask: taskResult,
  selectModelPreset: result({ settings: anyObject }),
  getSettings: result({ settings: anyObject }), updateSettings: result({ settings: anyObject }),
  getFirstRun: firstRunResult, updateFirstRun: firstRunResult,
  getTranslationEntry: translationEntryResult,
  getInterfaceLocale: result({ preference: z.string().min(1).nullable() }),
  updateInterfaceLocale: result({ preference: z.string().min(1).nullable() }),
  updateTranslationEntry: translationEntryResult,
  getRuntimeSettings: result({ settings: anyObject }),
  updateRuntimeSettings: result({ settings: anyObject }),
  getModelReferenceImpact: result({ impact: anyObject }),
  updateModelConnection: result({ settings: anyObject }),
  removeModelReference: result({ settings: anyObject }),
  clearTranslationModel: result({ settings: anyObject }),
  setCredential: result({ configured: z.boolean() }),
}

export function validate(name, value) {
  if (!parameters[name]) throw new KernelError('NOT_FOUND', 'Operation not found', { operation: name })
  const result = parameters[name].safeParse(value)
  if (!result.success) throw new KernelError('INVALID_ARGUMENT', 'Invalid operation parameters', {
    issues: result.error.issues.map(issue => ({ path: issue.path, message: issue.message })),
  })
  return result.data
}
export const pageCursor = offset => Buffer.from(JSON.stringify({ offset })).toString('base64url')

export function paginate(items, { cursor, limit = 100 }) {
  let start = 0
  if (cursor !== undefined) {
    try {
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
      if (!Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error()
      start = value.offset
    } catch { throw new KernelError('INVALID_ARGUMENT', 'Invalid pagination cursor') }
  }
  const next = start + limit
  return { items: items.slice(start, next), ...(next < items.length ?
    { nextCursor: pageCursor(next) } : {}) }
}

export function taskView(task) {
  const { mode, unitIds, checkpoints, retrySources, termRefresh, profileId, outputs, preparedDocId, ...view } = task
  if (termRefresh) view.termRefresh = true
  if (retrySources) view.batchRetry = true
  return mode === 'direct' || task.fillMissing || termRefresh ? { ...view, mode } : view
}
