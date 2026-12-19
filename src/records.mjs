// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Service, StorageDomain, z } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { basisFor, digest, sameBasis } from './basis.mjs'
import { documentRequiresRetention, importRequiresRetention } from './retention-payload.mjs'
import { pageCursor, paginate } from './protocol.mjs'
import { ordinaryTaskId } from './ordinary-request.mjs'
import { directIndex, failurePages, isFallback, preservationReasons } from './direct-translation.mjs'
import { managedPathKey } from './managed-path.mjs'
import { canSetContext, documentWindows, termChanges } from './document-context.mjs'
import { projectTermsSnapshotSchema } from './project-terms.mjs'

const clone = value => structuredClone(value)
const now = () => new Date().toISOString()
const id = () => randomUUID().replaceAll('-', '')
const language = value => typeof value === 'string' && value !== 'auto' &&
  /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(value)
const required = (condition, message) => { if (!condition) throw new KernelError('INVALID_ARGUMENT', message) }
const missing = (kind, value) => { throw new KernelError('NOT_FOUND', `${kind} not found`, { [kind]: value }) }
const keyFor = (unitId, targetLang) => `${unitId}\u0000${targetLang}`
const sourceIdentity = (format, language, units, chapters, resources) =>
  digest({ format, language, units, chapters, resources })
const activeTask = state => ['queued', 'running', 'paused'].includes(state)
const workflowAttemptId = z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/)
const workflowAttemptSchema = z.object({
  runId: workflowAttemptId, stepId: workflowAttemptId, attemptId: workflowAttemptId,
}).strict()
function workflowAttemptFor(value) {
  if (value === undefined) return undefined
  const reference = workflowAttemptSchema.safeParse(value)
  if (!reference.success) throw new KernelError('INVALID_ARGUMENT', 'Invalid workflow attempt correlation')
  return reference.data
}
function requireUnusedWorkflowAttempt(tasks, attempt) {
  if (!attempt) return
  const matched = tasks.find(task => task.workflowAttempt?.attemptId === attempt.attemptId)
  if (matched) throw new KernelError('CONFLICT', 'Workflow attempt already admitted', { taskId: matched.id })
}
const modelAdmissionSchema = z.object({
  provider: z.string().min(1), model: z.string().min(1), configurationId: z.string().min(1),
  timeoutMs: z.number().int().positive(), timeoutSource: z.enum(['built-in', 'global', 'model', 'startup', 'run']),
  explicitModel: z.literal(true).optional(),
}).strict()
const originalReason = z.enum(preservationReasons)
const checkpointSchema = z.union([
  z.object({ unitId: z.string(), revisionId: z.string(), reused: z.boolean(),
    tokens: z.object({ input: z.number().nullable(), output: z.number().nullable() }).optional() }).strict(),
  z.object({ unitId: z.string(), reason: originalReason, basisHash: z.string(), reused: z.literal(false) }).strict(),
])
const taskSchema = z.object({
  id: z.string(), kind: z.literal('translate'), docId: z.string(), targetLang: z.string(),
  mode: z.enum(['fast', 'careful', 'direct']), unitIds: z.array(z.string()),
  state: z.enum(['queued', 'running', 'paused', 'succeeded', 'failed', 'canceled', 'abandoned']),
  progress: z.object({ stage: z.string(), done: z.number(), total: z.number() }),
  cursor: z.number(), checkpoints: z.array(checkpointSchema),
  retryFailedFrom: z.string().optional(), fillMissing: z.literal(true).optional(),
  retrySources: z.array(z.string().min(1)).nonempty().optional(),
  termRefresh: z.array(z.object({ revisionId: z.string().min(1), basisKey: z.string().length(64) })).nonempty().optional(),
  stats: z.object({ stageDurationsMs: z.record(z.string(), z.number()), llmCalls: z.number(),
    reusedUnits: z.number(), reuseRatio: z.number(), tokens: z.record(z.string(),
      z.object({ input: z.number().nullable(), output: z.number().nullable() })) }),
  artifacts: z.array(z.unknown()), createdAt: z.string(), updatedAt: z.string(),
  warnings: z.array(z.string()).optional(),
  promptTemplateId: z.string().optional(), promptSelection: z.record(z.string(), z.unknown()).optional(),
  modelAdmission: modelAdmissionSchema.nullable().optional(),
  termsSnapshot: projectTermsSnapshotSchema.optional(),
  workflowAttempt: workflowAttemptSchema.optional(),
  profileId: z.string().optional(), error: z.object({ stage: z.string(), unitId: z.string().optional(), message: z.string(), traceId: z.string().optional() }).optional(),
})
const operationTaskSchema = taskSchema.omit({ fillMissing: true, retryFailedFrom: true, retrySources: true, termRefresh: true,
  mode: true, unitIds: true, checkpoints: true, profileId: true, modelAdmission: true, termsSnapshot: true })
  .extend({ kind: z.enum(['import', 'export']), targetLang: z.string().optional(),
    adapterId: z.string().optional(), adapterVersion: z.string().optional(),
    snapshotId: z.string().optional(), outputs: z.array(z.object({ format: z.string(), adapterId: z.string().optional(),
      adapterVersion: z.string().optional(),
      out: z.string().optional(), parameters: z.record(z.string(), z.unknown()).optional() })).optional() })
const defaultTarget = () => ({ purpose: 'scientific translation', style: 'faithful' })
const defaultConstraints = (units, index) => ({
  effectiveContext: { before: units[index - 1]?.sourceText ?? null, after: units[index + 1]?.sourceText ?? null },
  effectiveTarget: defaultTarget(),
  termConstraintSetId: 'none',
})
function assertJson(value, path = '$', seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (typeof value !== 'object' || seen.has(value) ||
      (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) {
    throw new KernelError('INVALID_ARGUMENT', `Value at ${path} is not JSON data`)
  }
  seen.add(value)
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) assertJson(item, `${path}[${index}]`, seen)
  } else {
    for (const [key, item] of Object.entries(value)) assertJson(item, `${path}.${key}`, seen)
  }
  seen.delete(value)
}
const generic = z.record(z.string(), z.unknown())
const contentModeSchema = z.enum(['source', 'accepted-translation', 'direct-translation', 'current-translation'])
const recordSchema = z.object({
  document: z.object({ id: z.string(), sourceId: z.string(), format: z.string().min(1), language: z.string(),
    title: z.string(), origin: z.enum(['manual', 'zotero', 'cli', 'mcp']), externalRef: z.string().optional(), unitCount: z.number(),
    projectId: z.string().optional(),
    translatableCount: z.number(), availableOutputs: z.array(z.string()), importedAt: z.string(),
    sourceAdapterId: z.string().optional(), sourceAdapterVersion: z.string().optional(),
    bindingSchemaVersion: z.number().int().optional(),
    warnings: z.array(z.string()).optional(), sourceCoverage: generic.optional() }),
  schemaVersion: z.number().int().optional(), sourceIR: generic.optional(),
  fingerprint: z.string(), sourceBinding: generic, sourceBindingRef: z.string(),
  sourceBindingDigest: z.string().optional(),
  resourceVersions: z.record(z.string(), z.string()),
  units: z.array(z.object({ id: z.string(), docId: z.string(), order: z.number(), kind: z.enum(['heading', 'body', 'caption', 'formula', 'code', 'reference', 'other']),
    sourceText: z.string(), context: z.string().optional(), locator: generic.optional(), translatable: z.boolean() })),
  revisions: z.array(z.object({ id: z.string(), unitId: z.string(), targetLang: z.string(), text: z.string(),
    origin: z.enum(['human', 'machine', 'imported']), modelId: z.string().optional(), promptVersion: z.string().optional(),
    promptTrace: generic.optional(), directTaskId: z.string().optional(), copiedFromRevisionId: z.string().optional(),
    reuseKey: z.string(), basis: generic, createdAt: z.string() })),
  latest: z.record(z.string(), z.string()), accepted: z.record(z.string(), z.string()),
  constraints: z.record(z.string(), generic), snapshots: z.array(z.object({ id: z.string(), docId: z.string(),
    contentMode: contentModeSchema.optional(), targetLang: z.string().optional(), translationTaskId: z.string().optional(),
    sourceBindingRef: z.string(), resourceVersions: z.record(z.string(), z.string()),
    items: z.array(z.object({ unitId: z.string(), decision: z.discriminatedUnion('type', [
      z.object({ type: z.literal('revision'), revisionId: z.string(), status: z.enum(['draft', 'accepted']).optional() }),
      z.object({ type: z.literal('skip') }), z.object({ type: z.literal('keepOriginal'), reason: originalReason.optional() }),
      z.object({ type: z.literal('source') }),
    ]) })), revisionSetHash: z.string(), createdAt: z.string() })),
  artifacts: z.array(z.object({ id: z.string(), docId: z.string(), contentMode: contentModeSchema.optional(), translationTaskId: z.string().optional(),
    targetLang: z.string().optional(), format: z.string(), adapterId: z.string().optional(),
    adapterVersion: z.string().optional(),
    path: z.string(), snapshotId: z.string(), revisionSetHash: z.string(), createdAt: z.string(),
    warnings: z.array(z.string()).optional(),
    taskId: z.string().optional(), outputIndex: z.number().optional(), managedFile: z.boolean().optional(),
    fileDigest: z.string().optional() })),
  artifactCleanup: z.array(z.object({ artifactId: z.string(), snapshotId: z.string(), path: z.string(), managedFile: z.literal(true),
    fileDigest: z.string(), state: z.enum(['pending', 'failed']), createdAt: z.string(), error: z.string().optional() })).optional(),
  tasks: z.array(taskSchema).optional(),
  operationTasks: z.array(operationTaskSchema).optional(),
})
const importTaskSchema = operationTaskSchema.omit({ docId: true, workflowAttempt: true }).extend({ kind: z.literal('import'),
  docId: z.string().optional(), preparedDocId: z.string().optional(), label: z.string(), result: generic.optional(),
  projectId: z.string().optional(),
  schemaVersion: z.number().int().optional() })
const projectSchema = z.object({ id: z.string(), title: z.string(), createdAt: z.string(), updatedAt: z.string() }).strict()
const spec = version => StorageDomain.defineDomain({ name: 'ivoraige_records', version, layout: 'per-record',
  tables: { documents: StorageDomain.domainTable(recordSchema), imports: StorageDomain.domainTable(importTaskSchema),
    projects: StorageDomain.domainTable(projectSchema) } })

// Flatten retries of retries to the completed run holding the frozen settings.
// Each reference corresponds to the unit at the same position in source order.
function retryRun(record, task, index) {
  if (!task.retrySources) return task
  const source = record.tasks.find(row => row.id === task.retrySources[index])
  if (task.retrySources.length !== task.unitIds.length || !task.fillMissing || task.mode !== 'careful' ||
      !source?.fillMissing || source.mode !== 'careful' || source.state !== 'succeeded' || source.retrySources ||
      source.docId !== record.document.id || source.targetLang !== task.targetLang ||
      !source.checkpoints.some(row => row.unitId === task.unitIds[index] && isFallback(row)))
    throw new KernelError('PRECONDITION_FAILED', 'Invalid draft retry source', { taskId: task.id })
  return source
}

export class Records {
  static inject = ['storageDomain']

  constructor(ctx, { storageVersion = 2, activateRetention, activatePromptTrace, activateProjects, activateDirectTranslation,
    activateProjectTerms, activateDirectRecovery, activateCurrentTranslation, activateDraftBatchRetry, activateTermRefresh } = {}) {
    if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 10].includes(storageVersion) ||
        (storageVersion === 1 && typeof activateRetention !== 'function') ||
        (activateRetention !== undefined && typeof activateRetention !== 'function') ||
        (activatePromptTrace !== undefined && typeof activatePromptTrace !== 'function') ||
        (activateProjects !== undefined && typeof activateProjects !== 'function') ||
        (activateDirectTranslation !== undefined && typeof activateDirectTranslation !== 'function') ||
        (activateDirectRecovery !== undefined && typeof activateDirectRecovery !== 'function') ||
        (activateCurrentTranslation !== undefined && typeof activateCurrentTranslation !== 'function') ||
        (activateTermRefresh !== undefined && typeof activateTermRefresh !== 'function') ||
        (activateDraftBatchRetry !== undefined && typeof activateDraftBatchRetry !== 'function') ||
        (activateProjectTerms !== undefined && typeof activateProjectTerms !== 'function')) {
      throw new KernelError('INVALID_ARGUMENT', 'Records storage version and retention activation are invalid')
    }
    this.ctx = ctx
    this.activateRetention = activateRetention ?? (() => {})
    this.activatePromptTrace = activatePromptTrace ?? (storageVersion >= 3 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Prompt trace requires a Records storage gate')
    })
    this.activateProjects = activateProjects ?? (storageVersion >= 4 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Projects require a Records storage gate')
    })
    this.activateDirectTranslation = activateDirectTranslation ?? (storageVersion >= 5 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Direct translation requires a Records storage gate')
    })
    this.activateProjectTerms = activateProjectTerms ?? (storageVersion >= 6 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Project terms require a Records storage gate')
    })
    this.activateDirectRecovery = activateDirectRecovery ?? (storageVersion >= 7 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Direct recovery requires a Records storage gate')
    })
    this.activateCurrentTranslation = activateCurrentTranslation ?? (storageVersion >= 8 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Current translation requires a Records storage gate')
    })
    this.activateDraftBatchRetry = activateDraftBatchRetry ?? (storageVersion >= 9 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Batch draft retries require a Records storage gate')
    })
    this.activateTermRefresh = activateTermRefresh ?? (storageVersion >= 10 ? () => {} : () => {
      throw new KernelError('PRECONDITION_FAILED', 'Term refresh requires a Records storage gate')
    })
    this.directCheckpointIndexes = new WeakMap()
    this.warningIndexes = new WeakMap()
    this.leases = new Map()
    this.artifactLeases = new Map()
    this.deletingArtifacts = new Set()
    this.deletingPaths = new Set()
    this.pendingArtifactPaths = new Map()
    this.reuse = new Map()
    this.reuseByDocument = new Map()
    this.pendingTextRequests = new Set()
    this.ownership = Object.fromEntries(['units', 'revisions', 'tasks', 'artifacts'].map(key => [key, new Map()]))
    this.indexedDocuments = new Map()
    this.indexedImports = new Map()
    this.activeCounts = { running: 0, queued: 0 }
    this.imports = new Map()
    this.ready = ctx.get('storageDomain').open(spec(storageVersion)).then(domain => {
      this.domain = domain
      this.table = domain.table('documents')
      this.importTable = domain.table('imports')
      this.projectTable = domain.table('projects')
      this.assertProjectLinks()
      for (const [docId, record] of this.table.entries()) this.indexDocument(docId, record)
      for (const [taskId, task] of this.importTable.entries()) this.indexImport(taskId, task)
      // DSH emits synchronously after durable storage and its in-memory table
      // have both committed. Prepend so state observers see matching indexes,
      // including when Records is mounted after the event bridge.
      ctx.on('domain/changed', change => {
        if (change.domain !== 'ivoraige_records') return
        const value = change.operation === 'deleted' ? undefined : change.value
        if (change.table === 'documents') this.indexDocument(change.key, value)
        else if (change.table === 'imports') this.indexImport(change.key, value)
      }, { prepend: true })
    })
  }

  async [Service.init]() {
    await this.ready
    // Unregistering the service awaits injected dependents before the domain closes.
    // Both disposers belong to one effect because Cordis unloads sibling effects concurrently.
    this.ctx.effect(function* () {
      yield () => this.domain.close()
      yield this.ctx.reflect.provide('ivoraige.records', this)
    }.bind(this), 'ivoraige.records lifecycle')
  }

  requireReady() { if (!this.table) throw new KernelError('INTERNAL', 'Records service is not ready') }
  assertProjectLinks() {
    for (const [projectId, project] of this.projectTable.entries())
      if (project.id !== projectId) throw new KernelError('PRECONDITION_FAILED', 'Project identity mismatch', { projectId })
    for (const [docId, record] of this.table.entries())
      if (record.document.projectId && !this.projectTable.get(record.document.projectId))
        throw new KernelError('PRECONDITION_FAILED', 'Document project is missing', { docId })
    for (const [taskId, task] of this.importTable.entries()) {
      if (task.projectId && !this.projectTable.get(task.projectId))
        throw new KernelError('PRECONDITION_FAILED', 'Import task project is missing', { taskId })
      if (task.docId && task.projectId && task.projectId !== this.table.get(task.docId)?.document.projectId)
        throw new KernelError('PRECONDITION_FAILED', 'Import task project does not match its document', { taskId })
    }
  }
  getProject(projectId) { this.requireReady(); return clone(this.projectTable.get(projectId) ?? missing('projectId', projectId)) }
  listProjects() { this.requireReady(); return [...this.projectTable.entries()].map(([, project]) => clone(project)) }
  async createProject(title) {
    required(typeof title === 'string' && title.trim() && title.trim().length <= 160, 'Project title must be 1 to 160 characters')
    this.activateProjects()
    const stamp = now()
    const project = { id: `project.${id()}`, title: title.trim(), createdAt: stamp, updatedAt: stamp }
    await this.projectTable.put(project.id, project)
    return clone(project)
  }
  async #touchProjectRecency(projectId) {
    try {
      await this.projectTable.update(projectId, current => ({ ...current, updatedAt: now() }))
    } catch {
      // Recency only sorts the project list. Ownership or admission is already
      // durable; do not report a failed mutation or prevent scheduler admission.
    }
  }
  listProjectDocuments(projectId) {
    this.getProject(projectId)
    return this.listDocuments().filter(document => document.projectId === projectId)
  }
  #taskBelongsToProject(task, projectId) {
    const owner = task.projectId ?? (task.docId ? this.table.get(task.docId)?.document.projectId : undefined)
    return owner === projectId
  }
  listProjectTasks(projectId) {
    this.getProject(projectId)
    return this.listTasks().filter(task => this.#taskBelongsToProject(task, projectId))
  }
  getProjectTask(projectId, taskId) {
    this.getProject(projectId)
    const task = this.getTask(taskId)
    if (!this.#taskBelongsToProject(task, projectId)) missing('taskId', taskId)
    return task
  }
  async addDocumentToProject(projectId, docId) {
    this.getProject(projectId)
    const document = this.getDocument(docId)
    if (document.projectId && document.projectId !== projectId)
      throw new KernelError('CONFLICT', 'Document belongs to another project', { docId })
    this.activateProjects()
    if (document.projectId !== projectId) await this.update(docId, current => {
      if (current.document.projectId && current.document.projectId !== projectId)
        throw new KernelError('CONFLICT', 'Document belongs to another project', { docId })
      return { ...current, document: { ...current.document, projectId } }
    })
    if (document.projectId !== projectId) await this.#touchProjectRecency(projectId)
    return this.getDocument(docId)
  }
  validateTranslation(record, unit, text, options) {
    const parse = this.ctx.get('ivoraige.parse')
    if (!parse) throw new KernelError('COMPONENT_MISSING', 'Source validation adapter is unavailable')
    return parse.validateTranslation(record.sourceBinding, unit, text, record.document, options)
  }
  record(docId) { this.requireReady(); return this.table.get(docId) ?? missing('docId', docId) }
  // A process-local cache key that changes only when DSH commits this record.
  recordVersion(docId) { this.requireReady(); return this.indexedDocuments.get(docId)?.version }
  async update(docId, transform, { directTranslation = false } = {}) {
    this.record(docId)
    return this.table.update(docId, current => {
      if (![1, 2, 3].includes(current.schemaVersion ?? 1) ||
          (current.sourceIR && current.sourceIR.version !== 1)) throw new KernelError('PRECONDITION_FAILED',
        'Record schema or source IR version is unsupported',
        { schemaVersion: current.schemaVersion, sourceIRVersion: current.sourceIR?.version })
      let next = transform(current)
      if ((current.schemaVersion ?? 1) === 1) {
        const units = current.units.map(({ id: unitId, docId: owner, ...unit }) => unit)
        const binding = current.sourceBinding
        const reconstructable = (current.document.format === 'txt' && binding?.adapterId === 'txt' &&
          Object.keys(binding).length === 1) ||
          (current.document.format === 'md' && binding?.adapterId === 'markdown' &&
            typeof binding.raw === 'string' && Array.isArray(binding.spans))
        next = { ...next, schemaVersion: next.schemaVersion === 3 ? 3 : 2, sourceIR: next.sourceIR ?? { version: 1, legacy: true,
          identityScope: reconstructable ? 'reconstructed-text' : 'approximate-legacy',
          identity: reconstructable
            ? sourceIdentity(current.document.format, current.document.language, units, [], [])
            : digest({ format: current.document.format, language: current.document.language, units }) } }
      }
      assertJson(next)
      recordSchema.parse(next)
      // A v9 reader could resume a refresh as an unrestricted rewrite.
      if (next.tasks?.some(task => task.termRefresh)) this.activateTermRefresh()
      // A v8 reader would drop the per-unit model, prompt and terms lineage.
      if (next.tasks?.some(task => task.retrySources)) this.activateDraftBatchRetry()
      if (next.tasks?.some(task => task.fillMissing) || next.revisions.some(row => row.copiedFromRevisionId) ||
          next.snapshots.some(snapshot => snapshot.contentMode === 'current-translation'))
        this.activateCurrentTranslation()
      if (directTranslation) this.activateDirectTranslation()
      // Older builds would strip v6-only metadata on read and could
      // then overwrite a pending workflow or lose the exact PDF tool options.
      if (next.tasks?.some(task => task.termsSnapshot || task.workflowAttempt) ||
          next.operationTasks?.some(task => task.workflowAttempt ||
            task.outputs?.some(output => output.parameters !== undefined)) ||
          next.revisions.some(revision => revision.basis.termConstraintSetId?.startsWith('termset.')))
        this.activateProjectTerms()
      // A v6 reader cannot preserve original-text checkpoints or retry lineage.
      if (next.tasks?.some(task => task.retryFailedFrom || task.checkpoints.some(item => item.reason)))
        this.activateDirectRecovery()
      if (documentRequiresRetention(next)) this.activateRetention()
      if (next.revisions.some(revision => revision.promptTrace) ||
          next.tasks?.some(task => task.promptTemplateId || task.promptSelection)) this.activatePromptTrace()
      return next
    })
  }
  replaceOwnership(collection, previous, docId, items = []) {
    const index = this.ownership[collection === 'operationTasks' || collection === 'imports' ? 'tasks' : collection]
    for (const entry of previous ?? []) {
      if (entry.activeState) this.activeCounts[entry.activeState]--
      const matches = index.get(entry.id)
      matches.delete(entry)
      if (!matches.size) index.delete(entry.id)
    }
    return items.map((item, position) => {
      const entry = { id: item.id, docId, collection, position }
      if (index === this.ownership.tasks && (item.state === 'running' || item.state === 'queued')) {
        entry.activeState = item.state
        this.activeCounts[item.state]++
      }
      if (!index.has(item.id)) index.set(item.id, new Set())
      index.get(item.id).add(entry)
      return entry
    })
  }
  indexDocument(docId, record) {
    const previous = this.indexedDocuments.get(docId)
    const entries = { ...previous?.entries }
    for (const collection of ['units', 'revisions', 'tasks', 'operationTasks', 'artifacts']) {
      if (previous && previous.record[collection] === record?.[collection]) continue
      entries[collection] = this.replaceOwnership(collection, entries[collection], docId, record?.[collection])
    }
    if (!previous || previous.record.accepted !== record?.accepted || previous.record.revisions !== record?.revisions)
      this.indexAccepted(docId, record)
    if (record) this.indexedDocuments.set(docId, { record, entries, version: {} })
    else this.indexedDocuments.delete(docId)
  }
  indexImport(taskId, task) {
    const entries = this.replaceOwnership('imports', this.indexedImports.get(taskId), task?.docId, task ? [task] : [])
    if (task) this.indexedImports.set(taskId, entries)
    else this.indexedImports.delete(taskId)
  }
  ownedEntry(collection, key, value, expectedDocId) {
    this.requireReady()
    const matches = this.ownership[collection].get(value)
    if (matches?.size > 1) throw new KernelError('CONFLICT', 'Resource identity is ambiguous', { [key]: value })
    const entry = matches?.values().next().value
    if (!entry || (expectedDocId !== undefined && entry.docId !== expectedDocId)) missing(key, value)
    return entry
  }
  locateOwned(collection, key, value, expectedDocId) {
    const entry = this.ownedEntry(collection, key, value, expectedDocId)
    const record = this.record(entry.docId)
    return { docId: entry.docId, record, item: record[entry.collection][entry.position] }
  }
  locateUnit(unitId, { docId: expectedDocId } = {}) {
    const { docId, record, item: unit } = this.locateOwned('units', 'unitId', unitId, expectedDocId)
    return { docId, record, unit }
  }
  locateRevision(revisionId) {
    const { docId, record, item: revision } = this.locateOwned('revisions', 'revisionId', revisionId)
    return { docId, record, revision }
  }
  locateTask(taskId) {
    const entry = this.ownedEntry('tasks', 'taskId', taskId)
    if (entry.collection === 'imports') {
      const task = this.importTable.get(taskId)
      return { docId: task.docId, task, importTask: true }
    }
    const record = this.record(entry.docId)
    return { docId: entry.docId, record, task: record[entry.collection][entry.position], importTask: false }
  }
  locateArtifact(artifactId, { docId: expectedDocId } = {}) {
    const { docId, record, item: artifact } = this.locateOwned('artifacts', 'artifactId', artifactId, expectedDocId)
    return { docId, record, artifact }
  }
  constraintsFor(record, unit, targetLang) {
    return record.constraints[keyFor(unit.id, targetLang)] ?? defaultConstraints(record.units, unit.order)
  }
  termBasis(record, unit, targetLang, frozen, { rejectConflicts = false } = {}) {
    const constraints = this.constraintsFor(record, unit, targetLang)
    if (!record.document.projectId || !unit.translatable || frozen === null) return constraints
    const terms = this.ctx.get('ivoraige.projectTerms')
    if (!terms) {
      if (frozen?.libraries.length)
        throw new KernelError('COMPONENT_MISSING', 'Install project terms before resuming this translation')
      return constraints
    }
    const selected = frozen ?? terms.freezeProject({ projectId: record.document.projectId })
    if (selected.projectId !== record.document.projectId)
      throw new KernelError('PRECONDITION_FAILED', 'Frozen terms belong to another project')
    if (!selected.libraries.length) return constraints
    // Existing explicitly assembled constraints cannot be silently replaced.
    if (constraints.termConstraintSetId !== 'none') {
      if (rejectConflicts) throw new KernelError('PRECONDITION_FAILED', 'Existing term constraints cannot be combined with project terms')
      return { ...constraints, termConstraintSetId: `termset.conflict.${digest({
        existing: constraints.termConstraintSetId, libraries: selected.libraries,
      })}` }
    }
    const { terms: matches, conflicts, termConstraintSetId } = terms.resolveTerms({
      frozen: selected, sourceLanguage: record.document.language, targetLanguage: targetLang,
      sourceId: record.document.sourceId, text: unit.sourceText,
      ...(typeof unit.locator?.sectionId === 'string' ? { sectionId: unit.locator.sectionId } : {}),
    })
    if (conflicts.length) {
      if (rejectConflicts) throw new KernelError('PRECONDITION_FAILED',
        'Resolve project terminology conflicts before translating', { unitId: unit.id, conflicts })
      // Historical and manually edited content stays visible; old choices
      // become inapplicable for current review. Never send conflicts as terms.
      return { ...constraints, termConstraintSetId: `termset.conflict.${digest(conflicts.map(
        ({ source, alternatives }) => ({ source, alternatives: alternatives.map(({ revisionId: _version, ...v }) => v) }))) }` }
    }
    if (termConstraintSetId === 'none') return constraints
    return { ...constraints, termConstraintSetId, effectiveTerms: matches.map(({ source, target }) => ({ source, target })) }
  }
  basis(record, unit, targetLang, options = {}) {
    return basisFor({ ...record.document, sourceBinding: record.sourceBinding,
      sourceBindingDigest: record.sourceBindingDigest }, unit, targetLang,
      this.termBasis(record, unit, targetLang, options.termsSnapshot, options))
  }
  applicable(record, unit, revision, options) {
    return sameBasis(revision.basis, this.basis(record, unit, revision.targetLang, options))
  }
  viewRevision(record, revision) {
    const accepted = record.accepted[keyFor(revision.unitId, revision.targetLang)]
    const latest = record.latest[keyFor(revision.unitId, revision.targetLang)]
    const { basis, ...publicRevision } = revision
    return clone({ ...publicRevision, status: revision.directTaskId ? 'direct' : accepted === revision.id ? 'accepted' :
      latest === revision.id ? 'draft' : 'superseded' })
  }
  viewUnit(record, unit, targetLang) {
    const key = keyFor(unit.id, targetLang)
    return clone({ ...unit, targetLang, ...(record.accepted[key] ? { acceptedRevisionId: record.accepted[key] } : {}),
      ...(record.latest[key] && record.latest[key] !== record.accepted[key] ? { draftRevisionId: record.latest[key] } : {}) })
  }
  indexAccepted(docId, record) {
    for (const candidate of this.reuseByDocument.get(docId) ?? []) {
      const candidates = this.reuse.get(candidate.reuseKey)
      candidates.delete(candidate)
      if (!candidates.size) this.reuse.delete(candidate.reuseKey)
    }
    this.reuseByDocument.delete(docId)
    if (!record) return
    const revisions = new Map(record.revisions.map(revision => [revision.id, revision]))
    const entries = []
    for (const revisionId of Object.values(record.accepted)) {
      const revision = revisions.get(revisionId)
      if (!revision) continue
      const candidate = { docId, revisionId, reuseKey: revision.reuseKey }
      if (!this.reuse.has(revision.reuseKey)) this.reuse.set(revision.reuseKey, new Set())
      this.reuse.get(revision.reuseKey).add(candidate)
      entries.push(candidate)
    }
    this.reuseByDocument.set(docId, entries)
  }

  importDocument(file, metadata, options) {
    const importer = this.ctx.get('ivoraige.import')
    if (!importer) throw new KernelError('COMPONENT_MISSING', 'Import coordinator is unavailable')
    return importer.importDocument(file, metadata, options)
  }
  referencesSourcePath(sourcePath) {
    this.requireReady()
    return [...this.table.keys()].some(docId => this.table.get(docId)?.sourceBinding?.sourcePath === sourcePath)
  }
  async persistParsed(file, { sourceId, language: sourceLang, origin, externalRef, projectId }, parsed, { taskId } = {}) {
    await this.ready
    if (projectId) this.getProject(projectId)
    required(typeof parsed.format === 'string' && parsed.format, 'Parsed format required')
    assertJson(parsed)
    const resources = parsed.resources ?? []
    required(Array.isArray(resources) && resources.every(resource => resource &&
      typeof resource.id === 'string' && resource.id &&
      typeof resource.contentDigest === 'string' && /^[a-f0-9]{64}$/.test(resource.contentDigest) &&
      typeof resource.version === 'string' && resource.version),
    'Resources require id, contentDigest and version')
    required(new Set(resources.map(resource => resource.id)).size === resources.length,
      'Resource ids must be unique')
    const businessSourceId = sourceId ?? (file.path ? `path:${file.path}` : `manual:${id()}`)
    const fingerprint = digest({ format: parsed.format, language: sourceLang, units: parsed.units,
      chapters: parsed.chapters, resources: parsed.resources, sourceBinding: parsed.sourceBinding })
    const legacyDocId = digest({ sourceId: businessSourceId, fingerprint }).slice(0, 32)
    // Keep the established content fingerprint unchanged. Versioned parses
    // receive a separate document namespace so replacing an implementation
    // cannot silently deduplicate against its older private binding contract.
    const docId = parsed.sourceAdapterVersion && parsed.sourceAdapterVersion !== 'unversioned'
      ? digest({ sourceId: businessSourceId, fingerprint, sourceAdapterId: parsed.sourceAdapterId,
        sourceAdapterVersion: parsed.sourceAdapterVersion,
        bindingSchemaVersion: parsed.bindingSchemaVersion }).slice(0, 32) : legacyDocId
    // A pre-P03 record has no implementation provenance; preserve its old
    // idempotent reimport identity rather than silently rewriting that record.
    const legacy = this.table.get(legacyDocId)
    const retainedLegacy = legacy && !legacy.document.sourceAdapterVersion
    const destination = retainedLegacy ? legacyDocId : docId
    const checkpoint = async () => {
      if (taskId) await this.updateTask(taskId, task => ({ ...task, preparedDocId: destination }))
      file.signal?.throwIfAborted()
    }
    const reuseDestination = async destinationId => {
      // Rejected reuse must not leave a marker that startup could mistake for
      // a committed import. A later explicit join may change document membership.
      const document = await this.importDestination(destinationId, projectId)
      await checkpoint()
      return { document, deduplicated: true }
    }
    file.signal?.throwIfAborted()
    if (retainedLegacy) return reuseDestination(legacyDocId)
    const existing = this.table.get(docId)
    if (existing) return reuseDestination(docId)
    const pending = this.imports.get(docId)
    if (pending) {
      await pending
      return reuseDestination(docId)
    }
    // Reserve creation before yielding to durable checkpoint storage. Same-source
    // waiters validate its committed owner before checkpointing their own task.
    const operation = (async () => {
      await checkpoint()
      return this.insertDocument(docId, businessSourceId, sourceLang, origin, externalRef, fingerprint, parsed, projectId)
    })()
    this.imports.set(docId, operation)
    try { return { document: clone(await operation), deduplicated: false } }
    finally { this.imports.delete(docId) }
  }
  async importDestination(docId, projectId) {
    const document = this.getDocument(docId)
    if (document.projectId !== projectId)
      throw new KernelError('CONFLICT', 'Existing document belongs to a different project context', { docId })
    return document
  }
  async insertDocument(docId, businessSourceId, sourceLang, origin, externalRef, fingerprint, parsed, projectId) {
    const units = parsed.units.map((unit, order) => ({ ...clone(unit), id: `${docId}.${order.toString(36)}`,
      docId, order }))
    const document = { id: docId, sourceId: businessSourceId, format: parsed.format, language: sourceLang,
      title: parsed.title, origin, ...(externalRef === undefined ? {} : { externalRef }),
      ...(projectId ? { projectId } : {}),
      unitCount: units.length, translatableCount: units.filter(unit => unit.translatable).length,
      availableOutputs: clone(parsed.availableOutputs), importedAt: now(),
      sourceAdapterId: parsed.sourceAdapterId, sourceAdapterVersion: parsed.sourceAdapterVersion,
      bindingSchemaVersion: parsed.bindingSchemaVersion,
      ...(parsed.warnings?.length ? { warnings: clone(parsed.warnings) } : {}),
      ...(parsed.sourceCoverage ? { sourceCoverage: clone(parsed.sourceCoverage) } : {}) }
    const resources = (parsed.resources ?? []).map(resource => Object.fromEntries(
      ['id', 'mediaType', 'contentDigest', 'version'].filter(key => resource[key] !== undefined)
        .map(key => [key, resource[key]])))
    const sourceIR = { version: 1, units: clone(parsed.units), chapters: clone(parsed.chapters ?? []),
      resources: clone(resources), identity: sourceIdentity(parsed.format, sourceLang,
        parsed.units, parsed.chapters ?? [], resources) }
    const record = { schemaVersion: 2, sourceIR, document, fingerprint, sourceBinding: clone(parsed.sourceBinding),
      sourceBindingRef: digest({ docId, fingerprint, binding: parsed.sourceBinding }),
      sourceBindingDigest: digest(parsed.sourceBinding),
      resourceVersions: Object.fromEntries(resources.map(resource => [resource.id,
        `${resource.version}:${resource.contentDigest}`])), units, revisions: [],
      latest: {}, accepted: {}, constraints: {}, snapshots: [], artifacts: [], tasks: [] }
    assertJson(record)
    recordSchema.parse(record)
    await this.table.put(docId, record)
    if (projectId) await this.#touchProjectRecency(projectId)
    return clone(this.table.get(docId).document)
  }

  getDocument(docId, { includeTranslationTargets = false } = {}) {
    const record = this.record(docId)
    // Only the opened document needs a language picker. Do not scan every
    // project's revision history during list and owner-state refreshes.
    const targets = new Set()
    if (includeTranslationTargets && record.document.projectId) {
      for (let i = record.revisions.length - 1; i >= 0; i--) {
        const revision = record.revisions[i]
        if (!revision.directTaskId) targets.add(revision.targetLang)
      }
    }
    return clone({ ...record.document, ...(targets.size ? { savedTargetLanguages: [...targets] } : {}),
      availableOutputs: this.ctx.get('ivoraige.outputs')?.availableFor(record.sourceBinding, { provenance: record.document }) ?? [] })
  }
  listDocuments() { this.requireReady(); return [...this.table.keys()].map(docId => this.getDocument(docId)) }
  listUnits(docId, { targetLang } = {}) {
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    const record = this.record(docId)
    return record.units.map(unit => this.viewUnit(record, unit, targetLang))
  }
  getUnit(unitId, { targetLang, docId, projectId, translationTaskId } = {}) {
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    const { record, unit } = this.locateUnit(unitId, { docId })
    if (projectId && record.document.projectId !== projectId) missing('unitId', unitId)
    let directSuggestion
    if (translationTaskId !== undefined) {
      required(docId && projectId, 'A direct suggestion requires its project and document')
      const direct = this.directResult(record, translationTaskId, undefined, unit)
      if (direct.targetLang !== targetLang)
        throw new KernelError('PRECONDITION_FAILED', 'Direct translation task target language mismatch', { translationTaskId })
      if (direct.items[0].decision.type === 'revision')
        directSuggestion = { translationTaskId, text: direct.items[0].text }
    }
    const key = keyFor(unitId, targetLang)
    const accepted = record.revisions.find(r => r.id === record.accepted[key])
    const draft = record.revisions.find(r => r.id === record.latest[key] && r.id !== record.accepted[key])
    return { unit: this.viewUnit(record, unit, targetLang),
      ...(accepted ? { accepted: this.viewRevision(record, accepted) } : {}),
      ...(draft ? { draft: this.viewRevision(record, draft) } : {}),
      ...(directSuggestion ? { directSuggestion } : {}) }
  }
  listRevisions(unitId, { targetLang } = {}) {
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    const { record } = this.locateUnit(unitId)
    return record.revisions.filter(r => r.unitId === unitId && r.targetLang === targetLang && !r.directTaskId)
      .map(r => this.viewRevision(record, r))
  }
  getBasis(unitId, { targetLang, termsSnapshot, rejectConflicts } = {}) {
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    const { record, unit } = this.locateUnit(unitId)
    return clone(this.basis(record, unit, targetLang, { termsSnapshot, rejectConflicts }))
  }
  findReusable(unitId, { targetLang, promptTrace, termsSnapshot } = {}) {
    const basis = this.getBasis(unitId, { targetLang, termsSnapshot, rejectConflicts: true })
    const { record: local, unit } = this.locateUnit(unitId)
    const localAccepted = local.revisions.find(revision =>
      revision.id === local.accepted[keyFor(unitId, targetLang)])
    const matchingPrompt = revision => !promptTrace || revision.origin !== 'machine' ||
      (revision.promptTrace?.contentId === promptTrace.contentId &&
        revision.promptTrace?.configurationId === promptTrace.configurationId &&
        revision.promptTrace?.pluginId === promptTrace.pluginId &&
        revision.promptTrace?.featureId === promptTrace.featureId &&
        revision.promptTrace?.protocolVersion === promptTrace.protocolVersion)
    if (localAccepted && matchingPrompt(localAccepted) && sameBasis(localAccepted.basis, basis) &&
      this.applicable(local, unit, localAccepted)) return this.viewRevision(local, localAccepted)
    const candidates = this.reuse.get(basis.reuseKey) ?? []
    for (const { docId, revisionId } of candidates) {
      const record = this.table.get(docId)
      const revision = record?.revisions.find(r => r.id === revisionId)
      const sourceUnit = record?.units.find(item => item.id === revision?.unitId)
      if (revision && sourceUnit && record.accepted[keyFor(revision.unitId, revision.targetLang)] === revisionId &&
          matchingPrompt(revision) && sameBasis(revision.basis, basis) && this.applicable(record, sourceUnit, revision)) {
        return this.viewRevision(record, revision)
      }
    }
    return null
  }

  shouldKeepOriginal(unitId) {
    const { record, unit } = this.locateUnit(unitId)
    const parser = this.ctx.get('ivoraige.parse')
    if (!parser) throw new KernelError('COMPONENT_MISSING', 'Source validation adapter is unavailable')
    return parser.shouldKeepOriginal(record.sourceBinding, unit, record.document)
  }

  draftRetryPlan(docId, { retryFailedTaskIds, retryFailedFrom, unitIds, targetLang }, record = this.record(docId)) {
    const taskIds = retryFailedTaskIds ?? [retryFailedFrom]
    required(Array.isArray(taskIds) && taskIds.length >= (retryFailedTaskIds === undefined ? 1 : 2) &&
      taskIds.every(id => typeof id === 'string' && id) && new Set(taskIds).size === taskIds.length &&
      (retryFailedTaskIds === undefined || retryFailedFrom === undefined),
    'Batch retry requires distinct draft tasks')
    const parents = new Map()
    for (const id of taskIds) {
      const parent = record.tasks?.find(task => task.id === id)
      if (!parent?.fillMissing || parent.mode !== 'careful' || parent.docId !== docId)
        throw new KernelError('NOT_FOUND', 'Translation not found')
      if (parent.state !== 'succeeded' || parent.targetLang !== targetLang)
        throw new KernelError('PRECONDITION_FAILED', 'Retry requires the original completed run and target')
      parents.set(id, parent)
    }
    const requested = unitIds === undefined ? null : new Set(unitIds)
    const plan = new Map()
    for (const { taskId, decision, unit } of this.currentTranslation(record, targetLang).items) {
      const parent = parents.get(taskId)
      if (!parent || !isFallback(decision) || requested && !requested.has(unit.id)) continue
      const source = parent.retrySources ? retryRun(record, parent, parent.unitIds.indexOf(unit.id)) : parent
      plan.set(unit.id, source.id)
    }
    if (!plan.size || requested && plan.size !== requested.size)
      throw new KernelError('PRECONDITION_FAILED', 'Only unresolved segments from this task can be retried')
    return plan
  }
  retrySettings(task, index) {
    const { promptTemplateId, promptSelection, modelAdmission, termsSnapshot } = retryRun(this.record(task.docId), task, index)
    return clone({ promptTemplateId, promptSelection, modelAdmission, termsSnapshot })
  }
  // One owner writes this domain. Check both outstanding admissions and the
  // committed index before model selection or import. Reusing a request ID
  // can only point to the original task, never requeue it or change its input.
  async withTextRequest(requestId, docId, admit) {
    if (!requestId) return admit()
    this.requireReady()
    const taskId = ordinaryTaskId(requestId, docId)
    if (this.pendingTextRequests.has(taskId) || this.ownership.tasks.has(taskId))
      throw new KernelError('CONFLICT', 'Check the original text task before starting again.',
        { reason: 'text-request-used', taskId })
    this.pendingTextRequests.add(taskId)
    try { return await admit(taskId) }
    finally { this.pendingTextRequests.delete(taskId) }
  }
  async createTranslationTask(docId, { targetLang, unitIds, mode = 'fast', fillMissing, retryFailedFrom,
    retryFailedTaskIds, checkedRetryPlan, documentContext, termPreviewKey, profileId, promptTemplateId, modelAdmission, expectedTermsSnapshot,
    workflowAttempt, workflowPromptSelection, workflowTermsSnapshot, reservedTaskId } = {}) {
    await this.ready
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    required(['fast', 'careful', 'direct'].includes(mode), 'Invalid translation mode')
    required(mode !== 'direct' || unitIds === undefined, 'Direct translation runs on the entire document')
    required(fillMissing === undefined || (fillMissing === true && mode === 'careful' &&
      (unitIds === undefined || (retryFailedFrom !== undefined || retryFailedTaskIds !== undefined) && unitIds?.length > 0)),
    'Only a draft retry can select a nonempty set of failed segments')
    if (documentContext !== undefined) required(documentContext === true && fillMissing && !retryFailedFrom &&
      !retryFailedTaskIds && !workflowAttempt, 'Document context requires a fresh project draft')
    if (termPreviewKey !== undefined) required(mode === 'careful' && typeof termPreviewKey === 'string' &&
      /^[0-9a-f]{64}$/.test(termPreviewKey) && !fillMissing && !retryFailedFrom && !retryFailedTaskIds &&
      !workflowAttempt && !unitIds && !promptTemplateId, 'Term refresh requires the previewed draft selection')
    required(profileId === undefined, 'Translation profiles are deferred')
    required(promptTemplateId === undefined || (typeof promptTemplateId === 'string' && promptTemplateId.trim()),
      'promptTemplateId must be a nonempty string')
    required(unitIds === undefined || (Array.isArray(unitIds) &&
      unitIds.every(unitId => typeof unitId === 'string') && new Set(unitIds).size === unitIds.length),
    'unitIds must be a unique string array')
    if (retryFailedTaskIds !== undefined) {
      required(fillMissing && retryFailedFrom === undefined && !workflowAttempt && !promptTemplateId &&
        !workflowPromptSelection && workflowTermsSnapshot === undefined && expectedTermsSnapshot === undefined,
      'Batch retry requires draft translation without overrides')
    }
    if (retryFailedFrom !== undefined) {
      required(typeof retryFailedFrom === 'string' && retryFailedFrom && (mode === 'direct' || fillMissing) &&
        !workflowAttempt && !promptTemplateId && !workflowPromptSelection && workflowTermsSnapshot === undefined,
      'Retry requires an existing result without overrides')
    }
    const workflow = workflowAttemptFor(workflowAttempt)
    if (!workflow && (workflowPromptSelection !== undefined || workflowTermsSnapshot !== undefined))
      throw new KernelError('INVALID_ARGUMENT', 'Only workflow tasks accept a frozen prompt or terms selection')
    const frozenTerms = workflowTermsSnapshot == null ? workflowTermsSnapshot :
      projectTermsSnapshotSchema.safeParse(workflowTermsSnapshot)
    if (frozenTerms && !frozenTerms.success)
      throw new KernelError('INVALID_ARGUMENT', 'Invalid frozen workflow terms selection')
    let created
    await this.update(docId, current => {
      if (workflow) {
        required(Boolean(current.document.projectId), 'Workflow tasks require a project document')
        requireUnusedWorkflowAttempt([...(current.tasks ?? []), ...(current.operationTasks ?? [])], workflow)
      }
      const existing = (current.tasks ?? []).find(task => task.kind === 'translate' && activeTask(task.state))
      if (existing) throw new KernelError('CONFLICT', 'Translation task already active', { taskId: existing.id })
      if (documentContext) {
        if (!canSetContext(current, targetLang))
          throw new KernelError('CONFLICT', 'A translation already exists for this language. Refresh the document.')
        const constraints = { ...current.constraints }
        for (const [unitId, effectiveContext] of documentWindows(current.units)) {
          const key = keyFor(unitId, targetLang)
          constraints[key] ??= { effectiveContext, effectiveTarget: defaultTarget(), termConstraintSetId: 'none' }
        }
        current = { ...current, constraints }
      }
      let termRefresh
      if (termPreviewKey) {
        if (!current.document.projectId || !this.ctx.get('ivoraige.projectTerms'))
          throw new KernelError('PRECONDITION_FAILED', 'Refresh requires a project with terminology enabled')
        const changes = termChanges(this, current, targetLang)
        if (changes.key !== termPreviewKey || !changes.selected.length)
          throw new KernelError('CONFLICT', 'The affected drafts changed. Refresh the term check.')
        unitIds = changes.selected.map(row => row.unitId)
        termRefresh = changes.selected.map(({ revisionId, basisKey }) => ({ revisionId, basisKey }))
      }
      let parent, failures, retrySources
      const draftRetry = fillMissing && (retryFailedFrom || retryFailedTaskIds)
      if (draftRetry) {
        // An edit during model validation may narrow the selection. Never
        // admit a replacement failure or another source that was not checked.
        const plan = this.draftRetryPlan(docId, { targetLang, retryFailedFrom, retryFailedTaskIds, unitIds }, current)
        for (const taskId of retryFailedTaskIds ?? [retryFailedFrom]) this.validateTaskCheckpoints(taskId)
        failures = [...plan.keys()]
        if (retryFailedTaskIds || current.tasks.find(task => task.id === retryFailedFrom).retrySources) {
          if (modelAdmission !== undefined || failures.some(id => checkedRetryPlan?.get(id) !== plan.get(id)))
            throw new KernelError('PRECONDITION_FAILED', 'Draft retry selection changed before admission')
          retrySources = [...plan.values()]
        }
      }
      if (retryFailedFrom && !retrySources) {
        parent = current.tasks?.find(task => task.id === retryFailedFrom) ?? missing('translationTaskId', retryFailedFrom)
        if (parent.mode !== mode || parent.fillMissing !== fillMissing || parent.state !== 'succeeded' ||
            parent.targetLang !== targetLang || !isDeepStrictEqual(parent.modelAdmission, modelAdmission))
          throw new KernelError('PRECONDITION_FAILED', 'Retry requires the original completed run and model')
        if (mode === 'direct') {
          this.validateTaskCheckpoints(parent.id)
          failures = parent.checkpoints.filter(isFallback).map(item => item.unitId)
          if (!failures.length) throw new KernelError('PRECONDITION_FAILED', 'No failed segments to retry')
        }
      }
      const draft = fillMissing && !draftRetry ? this.currentTranslation(current, targetLang) : null
      const incomplete = draft ? draft.items.filter(row => row.decision.type === 'missing' ||
        (isFallback(row.decision) && !draft.retryGroups.some(group => group.taskId === row.taskId))) : null
      if (incomplete && !incomplete.length)
        throw new KernelError('PRECONDITION_FAILED', 'There are no untranslated segments to fill')
      const selected = new Set(failures ?? incomplete?.map(row => row.unit.id) ?? unitIds ??
        current.units.filter(unit => unit.translatable).map(unit => unit.id))
      required(mode !== 'direct' || selected.size > 0, 'This document has no translatable text')
      // Source order makes a cursor meaningful even when callers supply an unordered subset.
      const ordered = current.units.filter(unit => unit.translatable && selected.has(unit.id)).map(unit => unit.id)
      required(ordered.length === selected.size, 'unitIds must identify translatable units in the document')
      const projectId = current.document.projectId
      const termsService = this.ctx.get('ivoraige.projectTerms')
      const selection = retrySources ? null : parent ? parent.termsSnapshot ?? null : workflowTermsSnapshot === undefined
        ? projectId && termsService ? termsService.freezeProject({ projectId }) : null
        : frozenTerms?.data ?? null
      if (selection && selection.projectId !== projectId)
        throw new KernelError('PRECONDITION_FAILED', 'Frozen terms belong to another project')
      const termsSnapshot = selection?.libraries.length ? selection : null
      const expectedTerms = expectedTermsSnapshot?.libraries?.length === 0 ? null : expectedTermsSnapshot
      if (workflowTermsSnapshot === undefined && expectedTerms !== undefined && !isDeepStrictEqual(termsSnapshot, expectedTerms))
        throw new KernelError('PRECONDITION_FAILED', 'Project terminology selection changed before admission',
          { reason: 'terms-snapshot-mismatch' })
      if (termsSnapshot?.libraries.length) {
        // Reject before any unit can be sent, including conflicts later in the document.
        for (const unit of current.units) {
          if (selected.has(unit.id)) this.termBasis(current, unit, targetLang, termsSnapshot, { rejectConflicts: true })
        }
      }
      const timestamp = now()
      if (reservedTaskId) required(this.pendingTextRequests.has(reservedTaskId), 'Unexpected task ID')
      created = { id: reservedTaskId ?? `${docId}.${id()}`, kind: 'translate', docId, targetLang, mode,
        ...(fillMissing ? { fillMissing: true } : {}),
        ...(retrySources ? { retrySources } : {}),
        ...(termRefresh ? { termRefresh } : {}),
        ...(retryFailedFrom ? { retryFailedFrom } : {}),
        ...(parent ? {
          ...(parent.promptSelection ? { promptSelection: parent.promptSelection } : {}),
          ...(parent.promptTemplateId ? { promptTemplateId: parent.promptTemplateId } : {}) } : {}),
        ...(promptTemplateId ? { promptTemplateId } : {}),
        ...(modelAdmission !== undefined ? { modelAdmission: modelAdmissionSchema.nullable().parse(modelAdmission) } : {}),
        ...(termsSnapshot?.libraries.length ? { termsSnapshot } : {}),
        ...(workflow ? { workflowAttempt: workflow } : {}),
        ...(workflowPromptSelection ? { promptSelection: workflowPromptSelection } : {}),
        unitIds: ordered, state: 'queued',
        progress: { stage: 'translate', done: 0, total: ordered.length }, cursor: 0,
        checkpoints: [], stats: { stageDurationsMs: {}, llmCalls: 0, reusedUnits: 0,
          reuseRatio: 0, tokens: { translation: { input: null, output: null } } },
        artifacts: [], createdAt: timestamp, updatedAt: timestamp }
      return { ...current, tasks: [...(current.tasks ?? []), created] }
    }, { directTranslation: mode === 'direct' })
    return clone(created)
  }
  getTask(taskId) {
    return clone(this.locateTask(taskId).task)
  }
  // Updated alongside the committed ownership index, including imports and exports.
  activeTaskCounts() {
    this.requireReady()
    return { ...this.activeCounts }
  }
  hasDirectTranslation() {
    this.requireReady()
    // Consult immutable task indexes, including repaired retry chains. Do not
    // clone every task or materialize source and translated text for a badge.
    for (const entry of this.indexedDocuments.values()) {
      // indexDocument replaces the entry on every durable edit.
      entry.translated ??= (entry.record.tasks ?? []).some(task => {
        if (task.mode !== 'direct' || task.state !== 'succeeded') return false
        const { coverage, entries } = this.directIndex(entry.record, task)
        if (!coverage.translated || coverage.failed) return false
        return entry.record.units.some(unit => {
          const item = entries.get(unit.id)
          const id = item?.checkpoint.revisionId
          if (!id) return false
          const matches = this.ownership.revisions.get(id)
          const ref = matches?.size === 1 ? matches.values().next().value : null
          if (ref?.docId !== task.docId) return false
          const revision = entry.record.revisions[ref.position]
          return revision.directTaskId === item.taskId && revision.unitId === unit.id &&
            revision.targetLang === task.targetLang && revision.text.trim() !== unit.sourceText.trim()
        })
      })
      if (entry.translated) return true
    }
    return false
  }
  listTasks({ docId } = {}) {
    this.requireReady()
    const records = docId === undefined ? [...this.table.entries()].map(([, record]) => record) : [this.record(docId)]
    return clone([...records.flatMap(record => [...(record.tasks ?? []), ...(record.operationTasks ?? [])]),
      ...[...this.importTable.entries()].map(([, task]) => task).filter(task => docId === undefined || task.docId === docId)])
  }
  async createImportTask(label, adapter, projectId, reservedTaskId) {
    if (reservedTaskId) required(this.pendingTextRequests.has(reservedTaskId), 'Unexpected task ID')
    if (projectId) this.getProject(projectId)
    if (projectId) this.activateProjects()
    const stamp = now()
    const task = { id: reservedTaskId ?? `import.${id()}`, kind: 'import', label, state: 'queued',
      ...(projectId ? { projectId } : {}),
      ...(adapter ? { adapterId: adapter.id, adapterVersion: adapter.version ?? 'unversioned' } : {}),
      progress: { stage: 'import', done: 0, total: 1 }, cursor: 0,
      stats: { stageDurationsMs: {}, llmCalls: 0, reusedUnits: 0, reuseRatio: 0, tokens: {} },
      artifacts: [], createdAt: stamp, updatedAt: stamp }
    importTaskSchema.parse(task)
    await this.importTable.put(task.id, task)
    if (projectId) await this.#touchProjectRecency(projectId)
    return clone(task)
  }
  async recoverImportTask(taskId) {
    const pending = this.getTask(taskId)
    const destination = pending.preparedDocId && this.table.get(pending.preparedDocId)
    // A task with no project declaration keeps that original context after its
    // committed document is explicitly joined. Explicit project constraints remain strict.
    if (destination && pending.projectId !== undefined && destination.document.projectId !== pending.projectId)
      return this.updateTask(taskId, task => ({ ...task, state: 'failed',
        error: { stage: 'import', message: 'Import ownership recovery failed: project context mismatch' } }))
    return this.updateTask(taskId, task => {
      const stored = task.preparedDocId ? this.table.get(task.preparedDocId) : null
      if (!stored) return { ...task, state: 'failed',
        error: { stage: 'import', message: 'Import interrupted; submit the source again' } }
      const document = this.getDocument(task.preparedDocId)
      return { ...task, state: 'succeeded', docId: document.id, cursor: 1,
        progress: { stage: 'complete', done: 1, total: 1 },
        result: { document, deduplicated: true, recovered: true, warnings: document.warnings ?? [] } }
    })
  }
  async createOperationTask(docId, { kind, targetLang, snapshotId, outputs, durationMs = 0,
    sourceAdapter, workflowAttempt } = {}) {
    required(['import', 'export'].includes(kind), 'Unsupported operation task')
    const workflow = workflowAttemptFor(workflowAttempt)
    required(!workflow || kind === 'export', 'Only export operation tasks support workflow correlation')
    let task
    await this.update(docId, current => {
      const tasks = current.operationTasks ?? []
      if (workflow) {
        required(Boolean(current.document.projectId), 'Workflow tasks require a project document')
        requireUnusedWorkflowAttempt([...(current.tasks ?? []), ...tasks], workflow)
      }
      const conflict = tasks.find(task => task.kind === kind && activeTask(task.state))
      if (conflict) throw new KernelError('CONFLICT', 'Operation already active', { taskId: conflict.id })
      if (kind === 'export') {
        required((targetLang === undefined || language(targetLang)) && Array.isArray(outputs) && outputs.length > 0,
          'Export parameters required')
        const snapshot = current.snapshots.find(item => item.id === snapshotId)
        required(snapshot && snapshot.targetLang === targetLang, 'Matching export snapshot required')
        if (this.leases.get(`${docId}\u0000${snapshotId}`) === -1 ||
            this.deletingArtifacts.has(`${docId}\u0000${snapshotId}`) ||
            (current.artifactCleanup ?? []).some(item => item.snapshotId === snapshotId))
          throw new KernelError('CONFLICT', 'Export snapshot is being deleted or cleaned up', { snapshotId })
      }
      const stamp = now()
      task = { id: `${docId}.${id()}`, kind, docId, state: kind === 'import' ? 'succeeded' : 'queued',
        ...(kind === 'import' && (sourceAdapter?.id ?? current.document.sourceAdapterId) ?
          { adapterId: sourceAdapter?.id ?? current.document.sourceAdapterId,
            adapterVersion: sourceAdapter?.version ?? current.document.sourceAdapterVersion ?? 'unversioned' } : {}),
        ...(targetLang ? { targetLang } : {}), ...(snapshotId ? { snapshotId, outputs: clone(outputs) } : {}),
        ...(workflow ? { workflowAttempt: workflow } : {}),
        progress: { stage: kind === 'import' ? 'complete' : 'export', done: kind === 'import' ? 1 : 0,
          total: kind === 'import' ? 1 : outputs.length }, cursor: kind === 'import' ? 1 : 0,
        stats: { stageDurationsMs: kind === 'import' ? { import: durationMs } : {}, llmCalls: 0,
          reusedUnits: 0, reuseRatio: 0, tokens: {} }, artifacts: [], createdAt: stamp, updatedAt: stamp }
      return { ...current, operationTasks: [...tasks, task] }
    })
    return clone(task)
  }
  validateTaskCheckpoints(taskId) {
    const task = this.getTask(taskId)
    const record = this.record(task.docId)
    const units = new Map(record.units.map(unit => [unit.id, unit]))
    const revisions = new Map(record.revisions.map(revision => [revision.id, revision]))
    const completed = task.mode === 'direct' && task.retryFailedFrom ?
      new Map(this.directIndex(record, record.tasks.find(row => row.id === task.retryFailedFrom)).entries) : new Map()
    for (const [index, checkpoint] of task.checkpoints.entries())
      completed.set(checkpoint.unitId, { checkpoint, taskId, index })
    for (const { checkpoint, taskId: owner, index } of completed.values()) {
      const termsSnapshot = retryRun(record, task, index).termsSnapshot ?? null
      const unit = units.get(checkpoint.unitId)
      if (checkpoint.reason) {
        if ((!task.fillMissing && task.mode !== 'direct') || !unit || digest(this.basis(record, unit, task.targetLang,
          { termsSnapshot, rejectConflicts: true })) !== checkpoint.basisHash)
          throw new KernelError('PRECONDITION_FAILED', 'Preserved unit is no longer applicable', { taskId, unitId: checkpoint.unitId })
        continue
      }
      const revision = revisions.get(checkpoint.revisionId)
      if (!unit || !revision || revision.unitId !== checkpoint.unitId ||
        revision.targetLang !== task.targetLang ||
        (task.mode === 'direct' ? revision.directTaskId !== owner : revision.directTaskId !== undefined) ||
        !this.applicable(record, unit, revision, { termsSnapshot, rejectConflicts: true })) {
        throw new KernelError('PRECONDITION_FAILED', 'Completed task unit is no longer applicable',
          { taskId, unitId: checkpoint.unitId, revisionId: checkpoint.revisionId })
      }
    }
    return true
  }
  async updateTask(taskId, transform) {
    await this.ready
    if (this.locateTask(taskId).importTask) {
      this.getTask(taskId)
      const updated = await this.importTable.update(taskId, current => {
        if (![1, 3].includes(current.schemaVersion ?? 1)) throw new KernelError('PRECONDITION_FAILED',
          'Import task schema version is unsupported', { schemaVersion: current.schemaVersion })
        const next = { ...transform(clone(current)), updatedAt: now() }
        if (next.state === 'abandoned') next.schemaVersion = 3
        required(next.id === current.id && next.kind === 'import', 'Import task identity is immutable')
        assertJson(next)
        importTaskSchema.parse(next)
        if (importRequiresRetention(next)) this.activateRetention()
        return next
      })
      return clone(updated)
    }
    await this.ready
    required(typeof transform === 'function', 'Task transform must be a function')
    const { docId } = this.locateTask(taskId)
    let updated
    await this.update(docId, current => {
      const operation = (current.operationTasks ?? []).find(task => task.id === taskId)
      if (operation) {
        updated = transform(clone(operation))
        for (const key of ['id', 'docId', 'kind', 'targetLang', 'snapshotId', 'outputs', 'cursor', 'artifacts']) {
          required(JSON.stringify(updated[key]) === JSON.stringify(operation[key]), 'Operation identity and checkpoints are immutable')
        }
        required(isDeepStrictEqual(updated.workflowAttempt, operation.workflowAttempt), 'Workflow task identity is immutable')
        updated.updatedAt = now()
        const conflict = (current.operationTasks ?? []).find(task => task.id !== taskId &&
          task.kind === operation.kind && activeTask(task.state))
        if (activeTask(updated.state) && conflict) throw new KernelError('CONFLICT', 'Operation already active', { taskId: conflict.id })
        return { ...current, ...(updated.state === 'abandoned' ? { schemaVersion: 3 } : {}),
          operationTasks: current.operationTasks.map(task => task.id === taskId ? updated : task) }
      }
      const tasks = current.tasks ?? []
      const index = tasks.findIndex(task => task.id === taskId)
      if (index < 0) missing('taskId', taskId)
      updated = transform(clone(tasks[index]))
      required(updated && updated.id === taskId && updated.docId === docId &&
        updated.kind === 'translate' && updated.targetLang === tasks[index].targetLang &&
        updated.mode === tasks[index].mode && updated.profileId === tasks[index].profileId &&
        updated.fillMissing === tasks[index].fillMissing && updated.retryFailedFrom === tasks[index].retryFailedFrom &&
        isDeepStrictEqual(updated.retrySources, tasks[index].retrySources) &&
        isDeepStrictEqual(updated.termRefresh, tasks[index].termRefresh) &&
        isDeepStrictEqual(updated.modelAdmission, tasks[index].modelAdmission) &&
        updated.promptTemplateId === tasks[index].promptTemplateId &&
        updated.cursor === tasks[index].cursor &&
        updated.unitIds.length === tasks[index].unitIds.length &&
        updated.unitIds.every((value, i) => value === tasks[index].unitIds[i]) &&
        JSON.stringify(updated.checkpoints) === JSON.stringify(tasks[index].checkpoints) &&
        isDeepStrictEqual(updated.termsSnapshot, tasks[index].termsSnapshot) &&
        isDeepStrictEqual(updated.workflowAttempt, tasks[index].workflowAttempt) &&
        (!tasks[index].promptSelection && !tasks[index].retrySources ||
          isDeepStrictEqual(updated.promptSelection, tasks[index].promptSelection)) &&
        updated.progress.done === tasks[index].cursor,
      'Task identity and cursor are immutable outside commitTaskUnit')
      if (activeTask(updated.state) && tasks.some((task, i) => i !== index && activeTask(task.state))) {
        throw new KernelError('CONFLICT', 'Translation task already active',
          { taskId: tasks.find((task, i) => i !== index && activeTask(task.state)).id })
      }
      updated.updatedAt = now()
      return { ...current, ...(updated.state === 'abandoned' ? { schemaVersion: 3 } : {}),
        tasks: tasks.map((task, i) => i === index ? updated : task) }
    })
    return clone(updated)
  }
  // Check again before dispatch and inside the write transaction. A fresher
  // applicable revision wins, including a manual edit while the model runs.
  refreshReplacement(task, index, record = this.record(task.docId)) {
    const unitId = task.unitIds[index]
    const guard = task.termRefresh?.[index]
    const unit = record.units.find(u => u.id === unitId)
    const key = keyFor(unitId, task.targetLang)
    const latestId = record.latest[key] ?? record.accepted[key]
    const row = record.revisions.find(r => r.id === latestId)
    if (!guard || !unit || !unit.translatable || task.mode !== 'careful' || task.fillMissing || task.retrySources ||
        task.termRefresh.length !== task.unitIds.length || !row || row.directTaskId ||
        row.unitId !== unitId || row.targetLang !== task.targetLang ||
        guard.basisKey !== digest(this.basis(record, unit, task.targetLang, { rejectConflicts: true })) ||
        guard.basisKey !== digest(this.basis(record, unit, task.targetLang, {
          termsSnapshot: task.termsSnapshot ?? null, rejectConflicts: true,
        })))
      throw new KernelError('CONFLICT', 'Terminology or context changed. Refresh the term check.', { unitId })
    if (latestId !== guard.revisionId && guard.basisKey === digest(row.basis)) return row
    if (latestId !== guard.revisionId || row.origin !== 'machine' || row.copiedFromRevisionId ||
        record.accepted[key] === latestId)
      throw new KernelError('CONFLICT', 'The edited segment requires review.', { unitId })
    return null
  }
  async incrementTaskCall(taskId) {
    return this.updateTask(taskId, task => {
      if (task.state !== 'running') throw new KernelError('CONFLICT', 'Task is not running', { taskId })
      const llmCalls = task.stats.llmCalls + 1
      return { ...task, stats: { ...task.stats, llmCalls,
        reuseRatio: task.stats.reusedUnits / (task.stats.reusedUnits + llmCalls),
        tokens: { ...task.stats.tokens, translation: { input: null, output: null } } } }
    })
  }
  async commitTaskUnit(taskId, { unitId, expectedBasis, baseRevisionId, expectedAcceptedRevisionId,
    result, reusedRevisionId, keepOriginal } = {}) {
    await this.ready
    required([result, reusedRevisionId, keepOriginal].filter(value => value !== undefined).length === 1,
      'Exactly one translation outcome is required')
    if (keepOriginal !== undefined) required(preservationReasons.includes(keepOriginal), 'Invalid preservation reason')
    required(baseRevisionId === null || typeof baseRevisionId === 'string', 'baseRevisionId is required')
    required(expectedAcceptedRevisionId === null || typeof expectedAcceptedRevisionId === 'string',
      'expectedAcceptedRevisionId is required')
    required(expectedBasis && typeof expectedBasis === 'object', 'expectedBasis is required')
    if (result !== undefined) {
      required(result && typeof result.text === 'string' && result.text.trim(), 'Translation text must be nonempty')
      required(result.modelId === undefined || typeof result.modelId === 'string', 'Invalid modelId')
      required(result.promptVersion === undefined || typeof result.promptVersion === 'string', 'Invalid promptVersion')
      required(result.promptTrace === undefined || (result.promptTrace && typeof result.promptTrace === 'object'), 'Invalid promptTrace')
      if (result.tokens !== undefined) required(result.tokens &&
        ['input', 'output'].every(key => result.tokens[key] === null ||
          (Number.isSafeInteger(result.tokens[key]) && result.tokens[key] >= 0)), 'Invalid token usage')
    }
    const { docId } = this.locateTask(taskId)
    let committed, revision
    const next = await this.update(docId, current => {
      const tasks = current.tasks ?? []
      const taskIndex = tasks.findIndex(task => task.id === taskId)
      if (taskIndex < 0) missing('taskId', taskId)
      const task = tasks[taskIndex]
      if (task.state !== 'running') throw new KernelError('CONFLICT', 'Task is not running', { taskId })
      if (task.unitIds[task.cursor] !== unitId) throw new KernelError('CONFLICT', 'Task cursor changed',
        { taskId, cursor: task.cursor })
      const unit = current.units.find(item => item.id === unitId) ?? missing('unitId', unitId)
      const basis = this.basis(current, unit, task.targetLang,
        { termsSnapshot: retryRun(current, task, task.cursor).termsSnapshot ?? null, rejectConflicts: true })
      if (!sameBasis(expectedBasis, basis)) throw new KernelError('PRECONDITION_FAILED',
        'Translation basis changed', { unitId })
      const key = keyFor(unitId, task.targetLang)
      const latestId = current.latest[key] ?? null
      const acceptedId = current.accepted[key] ?? null
      const direct = task.mode === 'direct'
      // A save while queued or while awaiting the model wins this segment.
      // It stays local to its unit, never becoming a reusable accepted draft.
      const saved = task.termRefresh ? this.refreshReplacement(task, task.cursor, current) :
        task.fillMissing && latestId ? current.revisions.find(row => row.id === latestId) : null
      if (task.fillMissing && latestId && (!saved || saved.directTaskId || saved.unitId !== unitId ||
          saved.targetLang !== task.targetLang || !sameBasis(saved.basis, basis)))
        throw new KernelError('CONFLICT', 'The saved translation needs review', { unitId })
      const recovery = result && !saved ?
        this.validateTranslation(current, unit, result.text, { recover: direct || task.fillMissing }) : undefined
      if (keepOriginal && !saved) {
        required(direct || task.fillMissing, 'This task cannot preserve a selected unit without a revision')
        this.validateTranslation(current, unit, unit.sourceText)
        const checkpoint = { unitId, reason: keepOriginal, basisHash: digest(basis), reused: false }
        const warning = 'Some segments were kept in the original language after translation failed'
        committed = { ...task, cursor: task.cursor + 1, updatedAt: now(),
          progress: { ...task.progress, done: task.cursor + 1 },
          checkpoints: [...task.checkpoints, checkpoint],
          ...(isFallback(checkpoint) && !task.warnings?.includes(warning) ?
            { warnings: [...(task.warnings ?? []), warning] } : {}) }
        return { ...current, tasks: tasks.map((item, index) => index === taskIndex ? committed : item) }
      }
      // A direct task freezes its own result without replacing review drafts.
      if (direct) required(reusedRevisionId === undefined, 'Direct translation cannot reuse a review revision')
      if (!direct && !saved && (latestId !== baseRevisionId || acceptedId !== expectedAcceptedRevisionId)) {
        throw new KernelError('CONFLICT', 'Revision changed during translation',
          { latestRevisionId: latestId, acceptedRevisionId: acceptedId })
      }
      let textValue, origin = 'machine', modelId, promptVersion, promptTrace, reused = false, sameUnit = false
      if (saved) {
        sameUnit = true
        reused = true
        reusedRevisionId = saved.id
      } else if (result) {
        ({ modelId, promptVersion, promptTrace } = result)
        textValue = recovery?.text ?? result.text
      } else {
        // An absent source keeps the existing applicability error; ambiguous
        // identities still fail closed instead of selecting an arbitrary owner.
        const source = this.ownership.revisions.has(reusedRevisionId) ? this.locateRevision(reusedRevisionId) : undefined
        const sourceDocId = source?.docId
        const sourceRecord = sourceDocId === docId ? current : source?.record
        const candidate = source?.revision
        if (!candidate || sourceRecord.accepted[keyFor(candidate.unitId, candidate.targetLang)] !== candidate.id ||
          !sameBasis(candidate.basis, basis) || !this.applicable(sourceRecord,
            sourceRecord.units.find(item => item.id === candidate.unitId), candidate)) {
          throw new KernelError('PRECONDITION_FAILED', 'Reusable revision is no longer applicable',
            { revisionId: reusedRevisionId })
        }
        textValue = candidate.text; origin = candidate.origin; modelId = candidate.modelId
        promptVersion = candidate.promptVersion; reused = true
        promptTrace = candidate.promptTrace
        sameUnit = sourceDocId === docId && candidate.unitId === unitId
      }
      revision = sameUnit ? current.revisions.find(item => item.id === reusedRevisionId) :
        { id: `${docId}.${unit.order.toString(36)}.${id()}`, unitId, targetLang: task.targetLang,
        text: textValue, origin, ...(direct ? { directTaskId: taskId } : {}), ...(modelId ? { modelId } : {}),
        ...(promptVersion ? { promptVersion } : {}), reuseKey: basis.reuseKey, basis, createdAt: now() }
      if (!sameUnit && promptTrace) revision.promptTrace = clone(promptTrace)
      const stats = clone(task.stats)
      if (reused) stats.reusedUnits++
      else {
        const usage = result.tokens ?? { input: null, output: null }
        const successfulCallsBefore = task.checkpoints.filter(checkpoint => checkpoint.revisionId && !checkpoint.reused).length
        const unaccountedAttempt = stats.llmCalls !== successfulCallsBefore + 1
        for (const token of ['input', 'output']) {
          const prior = task.checkpoints.filter(checkpoint => checkpoint.revisionId && !checkpoint.reused)
            .map(checkpoint => checkpoint.tokens?.[token] ?? null)
          stats.tokens.translation[token] = unaccountedAttempt || usage[token] === null ||
            prior.some(value => value === null) ? null : prior.reduce((sum, value) => sum + value, usage[token])
        }
      }
      stats.reuseRatio = stats.reusedUnits / (stats.reusedUnits + stats.llmCalls) || 0
      committed = { ...task, cursor: task.cursor + 1,
        progress: { ...task.progress, done: task.cursor + 1 },
        ...(recovery ? { warnings: [...(task.warnings ?? []), `Segment ${unit.order + 1}: ${recovery.warning}`] } : {}),
        checkpoints: [...task.checkpoints, { unitId, revisionId: revision.id, reused,
          ...(!reused ? { tokens: result.tokens ?? { input: null, output: null } } : {}) }],
        stats, updatedAt: now() }
      return { ...current, revisions: sameUnit ? current.revisions : [...current.revisions, revision],
        latest: sameUnit || direct ? current.latest : { ...current.latest, [key]: revision.id },
        accepted: sameUnit || task.mode !== 'fast' ? current.accepted :
          { ...current.accepted, [key]: revision.id },
        tasks: tasks.map((item, index) => index === taskIndex ? committed : item) }
    })
    return { task: clone(committed), ...(revision ? { revision: this.viewRevision(next, revision) } : {}), reused: committed.checkpoints.at(-1).reused }
  }

  async writeRevision(unitId, { targetLang, text, baseRevisionId, origin = 'human', modelId, promptVersion, expectedBasisKey } = {}) {
    await this.ready
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    required(typeof text === 'string' && text.trim(), 'text must be nonempty')
    required(Object.hasOwn(arguments[1] ?? {}, 'baseRevisionId') &&
      (baseRevisionId === null || typeof baseRevisionId === 'string'), 'baseRevisionId is required')
    required(['human', 'machine', 'imported'].includes(origin), 'Invalid revision origin')
    required(modelId === undefined || typeof modelId === 'string', 'modelId must be a string')
    required(promptVersion === undefined || typeof promptVersion === 'string', 'promptVersion must be a string')
    const { docId } = this.locateUnit(unitId)
    let created
    const next = await this.update(docId, current => {
      const unit = current.units.find(u => u.id === unitId) ?? missing('unitId', unitId)
      required(unit.translatable, 'Unit is not translatable')
      this.validateTranslation(current, unit, text)
      const key = keyFor(unitId, targetLang)
      const latestId = current.latest[key] ?? null
      if (baseRevisionId !== latestId) throw new KernelError('CONFLICT', 'Latest revision changed',
        { latestRevision: current.revisions.find(r => r.id === latestId) ?
          this.viewRevision(current, current.revisions.find(r => r.id === latestId)) : null })
      const basis = this.basis(current, unit, targetLang, { rejectConflicts: expectedBasisKey !== undefined })
      if (expectedBasisKey !== undefined && expectedBasisKey !== digest(basis))
        throw new KernelError('CONFLICT', 'The segment context changed. Refresh the checks.')
      created = { id: `${docId}.${unit.order.toString(36)}.${id()}`, unitId, targetLang, text,
        origin, ...(modelId ? { modelId } : {}), ...(promptVersion ? { promptVersion } : {}),
        reuseKey: basis.reuseKey, basis, createdAt: now() }
      return { ...current, revisions: [...current.revisions, created], latest: { ...current.latest, [key]: created.id } }
    })
    return this.viewRevision(next, created)
  }
  async acceptRevision(revisionId, { expectedAcceptedRevisionId } = {}) {
    await this.ready
    required(Object.hasOwn(arguments[1] ?? {}, 'expectedAcceptedRevisionId') &&
      (expectedAcceptedRevisionId === null || typeof expectedAcceptedRevisionId === 'string'),
    'expectedAcceptedRevisionId is required')
    const { docId } = this.locateRevision(revisionId)
    let acceptedRevision
    const next = await this.update(docId, current => {
      const revision = current.revisions.find(r => r.id === revisionId) ?? missing('revisionId', revisionId)
      if (revision.directTaskId) throw new KernelError('PRECONDITION_FAILED',
        'Direct translation is a separate result, not a revision for acceptance', { revisionId })
      const key = keyFor(revision.unitId, revision.targetLang)
      const actual = current.accepted[key] ?? null
      if (actual !== expectedAcceptedRevisionId) throw new KernelError('CONFLICT', 'Accepted revision changed',
        { acceptedRevision: current.revisions.find(r => r.id === actual) ?
          this.viewRevision(current, current.revisions.find(r => r.id === actual)) : null })
      const unit = current.units.find(u => u.id === revision.unitId)
      this.validateTranslation(current, unit, revision.text)
      if (!this.applicable(current, unit, revision)) throw new KernelError('PRECONDITION_FAILED',
        'Revision is no longer applicable', { revisionId })
      acceptedRevision = revision
      return { ...current, accepted: { ...current.accepted, [key]: revisionId } }
    })
    return this.viewRevision(next, acceptedRevision)
  }
  async unaccept(unitId, { targetLang, expectedAcceptedRevisionId } = {}) {
    await this.ready
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    required(Object.hasOwn(arguments[1] ?? {}, 'expectedAcceptedRevisionId') &&
      (expectedAcceptedRevisionId === null || typeof expectedAcceptedRevisionId === 'string'),
    'expectedAcceptedRevisionId is required')
    const { docId } = this.locateUnit(unitId)
    const next = await this.update(docId, current => {
      const key = keyFor(unitId, targetLang)
      const actual = current.accepted[key] ?? null
      if (actual !== expectedAcceptedRevisionId) throw new KernelError('CONFLICT', 'Accepted revision changed',
        { acceptedRevisionId: actual })
      const accepted = { ...current.accepted }; delete accepted[key]
      return { ...current, accepted }
    })
    return { accepted: null }
  }
  async setConstraints(unitId, { targetLang, effectiveContext, effectiveTarget, termConstraintSetId } = {}) {
    await this.ready
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    required(effectiveContext !== undefined && effectiveTarget !== undefined &&
      typeof termConstraintSetId === 'string' && termConstraintSetId, 'Complete effective constraints required')
    const { docId } = this.locateUnit(unitId)
    assertJson({ effectiveContext, effectiveTarget, termConstraintSetId })
    const constraints = clone({ effectiveContext, effectiveTarget, termConstraintSetId })
    await this.update(docId, current => ({ ...current,
      constraints: { ...current.constraints, [keyFor(unitId, targetLang)]: constraints } }))
    return clone(constraints)
  }

  // Historical runs stay immutable. Explicit import only adds applicable
  // machine drafts to blank units, never a fabricated human acceptance.
  async applyDirectTranslation(docId, { projectId, translationTaskId, targetLang }) {
    await this.ready
    const counts = { added: 0, existing: 0, outdated: 0, preserved: 0 }
    await this.update(docId, record => {
      if (record.document.projectId !== projectId || !projectId) missing('docId', docId)
      const result = this.directResult(record, translationTaskId)
      if (result.targetLang !== targetLang)
        throw new KernelError('PRECONDITION_FAILED', 'Direct translation task target language mismatch')
      const byId = new Map(record.revisions.map(row => [row.id, row]))
      const latest = { ...record.latest }
      const revisions = [...record.revisions]
      for (const { unit, decision } of result.items) {
        const key = keyFor(unit.id, targetLang)
        if (latest[key] || record.accepted[key]) { counts.existing++; continue }
        if (decision.type !== 'revision') { counts.preserved++; continue }
        const source = byId.get(decision.revisionId)
        if (!this.applicable(record, unit, source)) { counts.outdated++; continue }
        this.validateTranslation(record, unit, source.text)
        const { directTaskId: _run, ...metadata } = source
        const revision = { ...metadata, id: `${docId}.${unit.order.toString(36)}.${id()}`,
          copiedFromRevisionId: source.id, createdAt: now() }
        latest[key] = revision.id
        revisions.push(revision)
        counts.added++
      }
      return { ...record, latest, revisions }
    })
    return counts
  }
  // Reading, filling gaps and freezing an export must agree on one saved text.
  // Results are ordinary revisions. Only source-preservation decisions need a
  // checkpoint lookup, since a failed model response never becomes a revision.
  currentTranslation(record, targetLang, paging) {
    required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    const preserved = new Map()
    for (const task of record.tasks ?? []) {
      if (!task.fillMissing || task.targetLang !== targetLang) continue
      if (task.mode !== 'careful' || task.docId !== record.document.id)
        throw new KernelError('PRECONDITION_FAILED', 'Invalid document translation task', { taskId: task.id })
      for (const checkpoint of task.checkpoints) {
        if (checkpoint.reason) preserved.set(checkpoint.unitId, { checkpoint, task })
      }
    }
    const revisions = new Map(record.revisions.map(row => [row.id, row]))
    const { projectId } = record.document
    const termsSnapshot = projectId ? this.ctx.get('ivoraige.projectTerms')?.freezeProject({ projectId }) : null
    const coverage = { total: record.units.length, translated: 0, unchanged: 0, failed: 0, excluded: 0,
      empty: 0, missing: 0, outdated: 0 }
    // Determine source-only segments on read as well as during translation.
    // This keeps a number or formula from blocking export after a manual
    // translation or an import from a previous result. Missing optional
    // adapters leave ordinary drafts readable without assuming a safe skip.
    const parser = this.ctx.get('ivoraige.parse')
    const preserveSource = unit => {
      if (!parser) return false
      try {
        if (!parser.shouldKeepOriginal(record.sourceBinding, unit, record.document)) return false
      } catch (error) {
        if (error instanceof KernelError && ['COMPONENT_MISSING', 'PRECONDITION_FAILED'].includes(error.code)) return false
        throw error
      }
      const constraints = this.termBasis(record, unit, targetLang, termsSnapshot)
      if (constraints.termConstraintSetId !== 'none' || constraints.effectiveTerms) return false
      this.validateTranslation(record, unit, unit.sourceText)
      return true
    }
    const failures = [], retries = new Map()
    let firstOutdatedUnitId
    const rows = record.units.map((unit, index) => {
      const original = { unit, text: unit.sourceText, decision: { type: 'keepOriginal' } }
      if (!unit.translatable) {
        coverage[unit.sourceText.trim() ? 'excluded' : 'empty']++
        return original
      }
      const key = keyFor(unit.id, targetLang)
      const revisionId = record.latest[key] ?? record.accepted[key]
      if (revisionId) {
        const revision = revisions.get(revisionId)
        if (!revision || revision.unitId !== unit.id || revision.targetLang !== targetLang || revision.directTaskId)
          throw new KernelError('PRECONDITION_FAILED', 'Invalid current translation', { unitId: unit.id })
        const status = record.accepted[key] === revisionId ? 'accepted' : 'draft'
        const outdated = !this.applicable(record, unit, revision, { termsSnapshot })
        coverage[outdated ? 'outdated' : 'translated']++
        if (outdated) firstOutdatedUnitId ??= unit.id
        return { unit, text: revision.text, origin: revision.origin, decision: { type: 'revision', revisionId, status },
          ...this.revisionWarning(record, revision),
          ...(outdated ? { outdated: true } : {}) }
      }
      const saved = preserved.get(unit.id)
      if (saved && saved.checkpoint.basisHash === digest(this.basis(record, unit, targetLang, { termsSnapshot }))) {
        const { checkpoint, task } = saved
        if (isFallback(checkpoint)) {
          coverage.failed++
          failures.push(index)
          if (task.state === 'succeeded') retries.set(task.id, (retries.get(task.id) ?? 0) + 1)
        } else coverage.unchanged++
        return { ...original, decision: { type: 'keepOriginal', reason: checkpoint.reason }, taskId: task.id }
      }
      if (preserveSource(unit)) {
        coverage.unchanged++
        return { ...original, decision: { type: 'keepOriginal', reason: 'not-needed' } }
      }
      coverage.missing++
      return { unit, text: unit.sourceText, decision: { type: 'missing' } }
    })
    const limit = paging?.limit ?? 100
    if (paging?.aroundUnitId) {
      const index = record.units.findIndex(unit => unit.id === paging.aroundUnitId)
      if (index < 0) missing('unitId', paging.aroundUnitId)
      paging = { ...paging, cursor: pageCursor(Math.floor(index / limit) * limit) }
    }
    const page = paging ? paginate(rows, paging) : { items: rows }
    const first = page.items[0]?.unit.order ?? rows.length
    return { ...page, targetLang, coverage, ...(firstOutdatedUnitId ? { firstOutdatedUnitId } : {}),
      retryGroups: [...retries].map(([taskId, count]) => ({ taskId, count })),
      ...(paging ? { canSetContext: canSetContext(record, targetLang) } : {}),
      ...(paging && first > 0 ? { previousCursor: pageCursor(Math.max(0, first - limit)) } : {}),
      ...(paging ? failurePages({ failures }, first, limit) : {}) }
  }
  getCurrentTranslation(docId, { targetLang, ...paging }) {
    return clone(this.currentTranslation(this.record(docId), targetLang, paging))
  }
  // Keep v8 task warnings readable by older hosts. Index the exact producing
  // checkpoints once per immutable record, without resolving other revisions.
  revisionWarning(record, revision) {
    let index = this.warningIndexes.get(record)
    if (!index) {
      index = new Map()
      for (const task of record.tasks ?? []) {
        if (!task.warnings?.length) continue
        const notes = new Map()
        for (const warning of task.warnings) {
          const match = /^Segment (\d+): (.+)$/.exec(warning)
          const unit = match && record.units[Number(match[1]) - 1]
          if (unit) notes.set(unit.id, match[2])
        }
        if (notes.size) for (const { unitId, revisionId, reused } of task.checkpoints) {
          if (revisionId && !reused && notes.has(unitId)) index.set(revisionId, notes.get(unitId))
        }
      }
      this.warningIndexes.set(record, index)
    }
    const warning = index.get(revision.copiedFromRevisionId ?? revision.id)
    return warning ? { warning } : {}
  }
  directIndex(record, task) {
    if (!task) throw new KernelError('PRECONDITION_FAILED', 'Direct translation history is missing')
    let index = this.directCheckpointIndexes.get(task)
    if (!index) {
      index = directIndex(record, task)
      this.directCheckpointIndexes.set(task, index)
    }
    return index
  }
  directResult(record, translationTaskId, paging, selectedUnit) {
    const task = (record.tasks ?? []).find(item => item.id === translationTaskId && item.mode === 'direct')
      ?? missing('translationTaskId', translationTaskId)
    if (task.state !== 'succeeded')
      throw new KernelError('PRECONDITION_FAILED', 'Direct translation has not finished', { translationTaskId })
    // DSH returns the immutable stored task until its containing record changes.
    // Reuse its checkpoint index across page reads, and use the existing
    // Records ownership index to resolve just the revisions on this page.
    const index = this.directIndex(record, task)
    const page = selectedUnit ? { items: [selectedUnit] } : paging ? paginate(record.units, paging) : { items: record.units }
    const items = page.items.map(unit => {
      if (!unit.translatable) return { unit, decision: { type: 'keepOriginal' }, text: unit.sourceText }
      const { checkpoint, taskId } = index.entries.get(unit.id)
      if (checkpoint.reason) return { unit, decision: { type: 'keepOriginal', reason: checkpoint.reason }, text: unit.sourceText }
      const matches = this.ownership.revisions.get(checkpoint.revisionId)
      const entry = matches?.size === 1 ? matches.values().next().value : undefined
      const revision = entry?.docId === record.document.id ? record.revisions[entry.position] : undefined
      if (!revision || revision.directTaskId !== taskId || revision.unitId !== unit.id || revision.targetLang !== task.targetLang)
        throw new KernelError('PRECONDITION_FAILED', 'Direct translation result is incomplete', { translationTaskId, unitId: unit.id })
      return { unit, decision: { type: 'revision', revisionId: revision.id }, text: revision.text,
        ...this.revisionWarning(record, revision) }
    })
    return { ...page, targetLang: task.targetLang, items, coverage: index.coverage,
      ...(paging ? failurePages(index, page.items[0]?.order ?? record.units.length, paging.limit) : {}) }
  }
  getDirectTranslation(docId, translationTaskId, paging) {
    return clone(this.directResult(this.record(docId), translationTaskId, paging))
  }
  async createSnapshot(docId, { contentMode = 'accepted-translation', targetLang, onMissingAccepted = 'fail',
    translationTaskId } = {}) {
    await this.ready
    required(contentModeSchema.safeParse(contentMode).success, 'Invalid contentMode')
    const direct = contentMode === 'direct-translation'
    required(direct ? typeof translationTaskId === 'string' && translationTaskId : translationTaskId === undefined,
      'Only direct translation snapshots use translationTaskId')
    required(contentMode === 'source' ? targetLang === undefined : language(targetLang),
      contentMode === 'source' ? 'Source snapshot cannot have targetLang' : 'targetLang must be a real BCP-47 tag')
    required(contentMode === 'accepted-translation' || onMissingAccepted === 'fail', 'This snapshot cannot skip missing revisions')
    required(['fail', 'skip'].includes(onMissingAccepted), 'Invalid onMissingAccepted')
    let snapshot
    await this.update(docId, current => {
      const result = direct ? this.directResult(current, translationTaskId) :
        contentMode === 'current-translation' ? this.currentTranslation(current, targetLang) : null
      if (result?.coverage.outdated || result?.coverage.missing) {
        const unit = result.items.find(row => row.outdated || row.decision.type === 'missing').unit
        throw new KernelError('PRECONDITION_FAILED', 'Review outdated translations and finish untranslated segments before export',
          { unitId: unit.id, missing: result.coverage.missing, outdated: result.coverage.outdated })
      }
      if (result && result.targetLang !== targetLang) throw new KernelError('PRECONDITION_FAILED',
        'Direct translation task target language mismatch', { translationTaskId })
      const items = result ? result.items.map(({ unit, decision }) => ({ unitId: unit.id, decision })) : current.units.map(unit => {
        if (contentMode === 'source') return { unitId: unit.id, decision: { type: 'source' } }
        if (!unit.translatable) return { unitId: unit.id, decision: { type: 'keepOriginal' } }
        const revisionId = current.accepted[keyFor(unit.id, targetLang)]
        const revision = current.revisions.find(r => r.id === revisionId)
        if (revision && this.applicable(current, unit, revision)) {
          return { unitId: unit.id, decision: { type: 'revision', revisionId } }
        }
        if (onMissingAccepted === 'skip') return { unitId: unit.id, decision: { type: 'skip' } }
        throw new KernelError('PRECONDITION_FAILED', 'Applicable accepted revision missing',
          { unitId: unit.id, targetLang })
      })
      snapshot = { id: `${docId}.${id()}`, docId, contentMode,
        ...(direct ? { translationTaskId } : {}),
        ...(targetLang === undefined ? {} : { targetLang }), sourceBindingRef: current.sourceBindingRef,
        resourceVersions: clone(current.resourceVersions), items, revisionSetHash: digest(items), createdAt: now() }
      return { ...current, snapshots: [...current.snapshots, snapshot] }
    })
    return clone(snapshot)
  }
  getSnapshot(docId, snapshotId) {
    const snapshot = this.record(docId).snapshots.find(s => s.id === snapshotId) ?? missing('snapshotId', snapshotId)
    return clone(snapshot)
  }
  listSnapshots(docId, { targetLang } = {}) {
    const record = this.record(docId)
    if (targetLang !== undefined) required(language(targetLang), 'targetLang must be a real BCP-47 tag')
    return clone(record.snapshots.filter(s => targetLang === undefined || s.targetLang === targetLang))
  }
  retainSnapshot(docId, snapshotId) {
    this.getSnapshot(docId, snapshotId)
    const key = `${docId}\u0000${snapshotId}`
    if (this.leases.get(key) === -1 || this.deletingArtifacts.has(key) ||
        this.record(docId).artifactCleanup?.some(item => item.snapshotId === snapshotId)) {
      throw new KernelError('CONFLICT', 'Snapshot deletion is in progress', { snapshotId })
    }
    this.leases.set(key, (this.leases.get(key) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const count = this.leases.get(key) ?? 0
      if (count <= 1) this.leases.delete(key)
      else this.leases.set(key, count - 1)
    }
  }
  async deleteSnapshot(docId, snapshotId) {
    await this.ready
    this.getSnapshot(docId, snapshotId)
    const key = `${docId}\u0000${snapshotId}`
    if (this.leases.has(key)) throw new KernelError('CONFLICT', 'Snapshot is in use', { snapshotId, inUse: true })
    // Reserve deletion before the durable write yields, so export cannot pin a stale view.
    this.leases.set(key, -1)
    try { await this.update(docId, current => {
      if (!current.snapshots.some(s => s.id === snapshotId)) missing('snapshotId', snapshotId)
      const artifactIds = current.artifacts.filter(a => a.snapshotId === snapshotId).map(a => a.id)
      const cleanupIds = (current.artifactCleanup ?? []).filter(a => a.snapshotId === snapshotId).map(a => a.artifactId)
      const taskIds = (current.operationTasks ?? []).filter(task => task.snapshotId === snapshotId &&
        ['queued', 'running', 'paused', 'failed'].includes(task.state)).map(task => task.id)
      if (taskIds.length) throw new KernelError('CONFLICT', 'Snapshot is retained by a resumable task', { snapshotId, taskIds })
      if (artifactIds.length) throw new KernelError('CONFLICT', 'Snapshot is in use',
        { snapshotId, artifactIds, inUse: false })
      if (cleanupIds.length) throw new KernelError('CONFLICT', 'Artifact file cleanup is pending',
        { snapshotId, artifactIds: cleanupIds })
      return { ...current, snapshots: current.snapshots.filter(s => s.id !== snapshotId) }
    }) } finally { this.leases.delete(key) }
  }
  resolveSnapshot(docId, snapshotId) {
    const record = this.record(docId)
    const snapshot = record.snapshots.find(s => s.id === snapshotId) ?? missing('snapshotId', snapshotId)
    if (snapshot.sourceBindingRef !== record.sourceBindingRef) throw new KernelError('PRECONDITION_FAILED',
      'Pinned source binding unavailable', { snapshotId })
    if (digest(snapshot.resourceVersions) !== digest(record.resourceVersions))
      throw new KernelError('PRECONDITION_FAILED', 'Pinned resource versions unavailable', { snapshotId })
    const direct = snapshot.contentMode === 'direct-translation'
    const directEntries = direct ? this.directIndex(record, record.tasks?.find(
      task => task.id === snapshot.translationTaskId)).entries : null
    const sourceUnits = new Map(record.units.map(unit => [unit.id, unit]))
    const revisions = new Map(record.revisions.map(revision => [revision.id, revision]))
    const units = snapshot.items.map(item => {
      const unit = sourceUnits.get(item.unitId)
      if (!unit) throw new KernelError('PRECONDITION_FAILED', 'Pinned source unit unavailable', { unitId: item.unitId })
      const owner = directEntries?.get(unit.id)
      if (direct && unit.translatable && (!owner || (owner.checkpoint.reason
        ? item.decision.type !== 'keepOriginal' || item.decision.reason !== owner.checkpoint.reason
        : item.decision.type !== 'revision' || item.decision.revisionId !== owner.checkpoint.revisionId)))
        throw new KernelError('PRECONDITION_FAILED', 'Frozen decision does not match its direct run', { unitId: unit.id })
      const revision = item.decision.type === 'revision' ?
        revisions.get(item.decision.revisionId) : undefined
      if (item.decision.type === 'revision' && (!revision || revision.unitId !== unit.id || revision.targetLang !== snapshot.targetLang ||
          (direct ? revision.directTaskId !== owner?.taskId : revision.directTaskId !== undefined)))
        throw new KernelError('PRECONDITION_FAILED',
        'Pinned revision unavailable', { revisionId: item.decision.revisionId })
      const status = direct ? 'direct' : snapshot.contentMode === 'current-translation' ? item.decision.status : 'accepted'
      if (revision && !status) throw new KernelError('PRECONDITION_FAILED', 'Frozen translation status is missing')
      return { unit: { ...clone(unit), ...(snapshot.targetLang ? { targetLang: snapshot.targetLang } : {}),
        ...(revision ? { [status + 'RevisionId']: revision.id } : {}) },
        decision: clone(item.decision), text: revision?.text ?? unit.sourceText,
        ...(revision ? { revision: { ...clone((({ basis, ...publicRevision }) => publicRevision)(revision)), status } } : {}) }
    })
    return clone({ snapshot, document: record.document, sourceBinding: record.sourceBinding,
      ...(record.sourceIR ? { sourceIR: record.sourceIR } : {}), units })
  }
  async addArtifact(docId, { snapshotId, targetLang, format, adapterId, adapterVersion, path,
    warnings = [], taskId, outputIndex, managedFile = false, fileDigest } = {}) {
    await this.ready
    required((targetLang === undefined || language(targetLang)) && typeof format === 'string' && format &&
      typeof path === 'string' && path, 'Artifact requires targetLang, format and path')
    required(Array.isArray(warnings) && warnings.every(value => typeof value === 'string'),
      'Artifact warnings must be a string array')
    required(!managedFile || (typeof fileDigest === 'string' && /^[a-f0-9]{64}$/.test(fileDigest)),
      'Managed artifact requires a SHA-256 file digest')
    const pathKey = this.pathKey(path)
    if (this.deletingPaths.has(pathKey) || this.cleanupForPath(pathKey))
      throw new KernelError('CONFLICT', 'Artifact file cleanup is in progress', { path })
    this.pendingArtifactPaths.set(pathKey, (this.pendingArtifactPaths.get(pathKey) ?? 0) + 1)
    let artifact
    try { await this.update(docId, current => {
      if (this.deletingPaths.has(pathKey) || this.cleanupForPath(pathKey) ||
          this.deletingArtifacts.has(`${docId}\u0000${snapshotId}`) ||
          (current.artifactCleanup ?? []).some(item => item.snapshotId === snapshotId))
        throw new KernelError('CONFLICT', 'Artifact file cleanup is in progress', { path })
      const snapshot = current.snapshots.find(s => s.id === snapshotId) ?? missing('snapshotId', snapshotId)
      required(snapshot.targetLang === targetLang, 'Snapshot targetLang mismatch')
      artifact = { id: `${docId}.${id()}`, docId, contentMode: snapshot.contentMode ?? 'accepted-translation',
        ...(targetLang === undefined ? {} : { targetLang }), format,
        ...(adapterId ? { adapterId } : {}), ...(adapterVersion ? { adapterVersion } : {}), path, snapshotId,
        revisionSetHash: snapshot.revisionSetHash, createdAt: now(),
        ...(snapshot.translationTaskId ? { translationTaskId: snapshot.translationTaskId } : {}),
        ...(warnings.length ? { warnings: clone(warnings) } : {}),
        ...(taskId ? { taskId, outputIndex } : {}),
        ...(managedFile ? { managedFile: true, fileDigest } : {}) }
      let operationTasks = current.operationTasks
      if (taskId) {
        const task = operationTasks?.find(item => item.id === taskId)
        required(task && task.kind === 'export' && task.snapshotId === snapshotId && task.targetLang === targetLang,
          'Artifact must match its export task')
        const completed = new Set(task.artifacts.map(row => row.outputIndex))
        if (task.state !== 'running' || !Number.isSafeInteger(outputIndex) || outputIndex < task.cursor ||
            task.outputs[outputIndex]?.format !== format || completed.has(outputIndex) ||
            (outputIndex !== task.cursor && !['direct-translation', 'current-translation'].includes(snapshot.contentMode)))
          throw new KernelError('CONFLICT', 'Export checkpoint changed')
        if (outputIndex !== task.cursor) this.activateDirectRecovery()
        completed.add(outputIndex)
        let cursor = task.cursor
        while (completed.has(cursor)) cursor++
        operationTasks = operationTasks.map(item => item.id === taskId ? { ...item,
          cursor, progress: { ...item.progress, done: completed.size },
          artifacts: [...item.artifacts, artifact].sort((a, b) => a.outputIndex - b.outputIndex),
          ...(warnings.length ? { warnings: [...(item.warnings ?? []), ...warnings] } : {}),
          updatedAt: now() } : item)
      }
      return { ...current, ...(managedFile ? { schemaVersion: 3 } : {}),
        artifacts: [...current.artifacts, artifact], ...(operationTasks ? { operationTasks } : {}) }
    }) } finally {
      const count = this.pendingArtifactPaths.get(pathKey) ?? 0
      if (count <= 1) this.pendingArtifactPaths.delete(pathKey)
      else this.pendingArtifactPaths.set(pathKey, count - 1)
    }
    return clone(artifact)
  }
  listArtifacts(docId) { return clone(this.record(docId).artifacts) }
  pathKey(path) { return managedPathKey(path) }
  assertUnsharedArtifact(artifactId, key) {
    for (const [, record] of this.table.entries()) for (const item of record.artifacts) {
      if (item.id === artifactId) continue
      let otherKey
      try { otherKey = this.pathKey(item.path) }
      catch (cause) {
        throw new KernelError('CONFLICT', 'Cannot verify another artifact file identity', {
          artifactId, blockingArtifactId: item.id, blockingDocId: record.document.id,
          recovery: 'Restore access or repair the blocking symlink, then retry; alternatively remove its record with fileAction=retain.',
        }, { cause })
      }
      if (otherKey === key) throw new KernelError('CONFLICT', 'File is shared by another artifact', { artifactId })
    }
  }
  cleanupForPath(key) {
    return [...this.table.entries()].some(([, record]) => (record.artifactCleanup ?? [])
      .some(item => this.pathKey(item.path) === key))
  }
  artifactCandidate(docId, artifactId) {
    const record = this.record(docId)
    const artifact = record.artifacts.find(item => item.id === artifactId)
    const cleanup = (record.artifactCleanup ?? []).find(item => item.artifactId === artifactId)
    if (!artifact && !cleanup) missing('artifactId', artifactId)
    return clone(artifact ?? cleanup)
  }
  listArtifactCleanup(docId) { return clone(this.record(docId).artifactCleanup ?? []) }
  retainArtifact(docId, artifactId) {
    this.artifactCandidate(docId, artifactId)
    if (!this.record(docId).artifacts.some(item => item.id === artifactId) || this.deletingArtifacts.has(artifactId))
      throw new KernelError('CONFLICT', 'Artifact deletion is in progress', { artifactId })
    this.artifactLeases.set(artifactId, (this.artifactLeases.get(artifactId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const count = this.artifactLeases.get(artifactId) ?? 0
      if (count <= 1) this.artifactLeases.delete(artifactId)
      else this.artifactLeases.set(artifactId, count - 1)
    }
  }
  async abandonTask(taskId) {
    return this.updateTask(taskId, task => {
      if (task.state !== 'failed' && task.state !== 'abandoned')
        throw new KernelError('PRECONDITION_FAILED', 'Only a failed task can be abandoned', { taskId })
      return { ...task, state: 'abandoned' }
    })
  }
  async deleteArtifact(docId, artifactId, { deleteOwned = false, unlinkFile } = {}) {
    await this.ready
    const candidate = this.artifactCandidate(docId, artifactId)
    // Record-only deletion leaves bytes untouched and must remain usable even
    // when the external path cannot be inspected. Physical deletion requires
    // the identity key for shared-reference and in-flight write protection.
    const key = deleteOwned ? this.pathKey(candidate.path) : undefined
    const snapshotKey = `${docId}\u0000${candidate.snapshotId}`
    if (this.deletingArtifacts.has(artifactId) || this.deletingArtifacts.has(snapshotKey) ||
        (deleteOwned && (this.deletingPaths.has(key) || this.pendingArtifactPaths.has(key))))
      throw new KernelError('CONFLICT', 'Artifact deletion is in progress', { artifactId })
    if (this.artifactLeases.has(artifactId) || this.leases.has(snapshotKey))
      throw new KernelError('CONFLICT', 'Artifact or snapshot is in use', { artifactId })
    if (deleteOwned && !unlinkFile) throw new KernelError('INVALID_ARGUMENT', 'Owned-file deletion requires a file remover')
    if (deleteOwned) this.assertUnsharedArtifact(artifactId, key)
    this.deletingArtifacts.add(artifactId)
    this.deletingArtifacts.add(snapshotKey)
    if (deleteOwned) this.deletingPaths.add(key)
    try {
      if (candidate.state !== 'pending' && candidate.state !== 'failed') {
        await this.update(docId, current => {
          const artifact = current.artifacts.find(item => item.id === artifactId) ?? missing('artifactId', artifactId)
          if (deleteOwned) this.assertUnsharedArtifact(artifactId, key)
          const linked = (current.operationTasks ?? []).filter(task => task.snapshotId === artifact.snapshotId &&
            ['queued', 'running', 'paused', 'failed'].includes(task.state))
          if (linked.length) throw new KernelError('CONFLICT', 'Artifact is retained by an active or failed task',
            { artifactId, taskIds: linked.map(item => item.id) })
          const cleanup = deleteOwned ? [{ artifactId, snapshotId: artifact.snapshotId,
            path: artifact.path, managedFile: true, fileDigest: artifact.fileDigest,
            state: 'pending', createdAt: now() }] : []
          return { ...current, schemaVersion: 3, artifacts: current.artifacts.filter(item => item.id !== artifactId),
            artifactCleanup: [...(current.artifactCleanup ?? []), ...cleanup],
            operationTasks: (current.operationTasks ?? []).map(task => ({ ...task,
              artifacts: task.artifacts.filter(item => item.id !== artifactId) })) }
        })
      } else if (!deleteOwned) throw new KernelError('PRECONDITION_FAILED', 'File cleanup requires explicit retry', { artifactId })
      if (!deleteOwned) return { recordDeleted: true, fileDeleted: false, retainedPath: candidate.path }
      try {
        await unlinkFile(candidate.path, candidate.fileDigest)
        await this.update(docId, current => ({ ...current,
          artifactCleanup: (current.artifactCleanup ?? []).filter(item => item.artifactId !== artifactId) }))
        return { recordDeleted: true, fileDeleted: true }
      } catch (error) {
        await this.update(docId, current => ({ ...current, artifactCleanup: (current.artifactCleanup ?? [])
          .map(item => item.artifactId === artifactId ? { ...item, state: 'failed', error: error.message } : item) }))
        return { recordDeleted: true, fileDeleted: false, cleanupPending: true, retainedPath: candidate.path,
          cleanupError: error.message }
      }
    } finally {
      this.deletingArtifacts.delete(artifactId)
      this.deletingArtifacts.delete(snapshotKey)
      if (deleteOwned) this.deletingPaths.delete(key)
    }
  }
}
