// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

import { Service } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { waitForDeadline } from './host-deadline.mjs'
import { TRANSLATION_FEATURE } from './prompt-library.mjs'
import { reportFailure } from './diagnostics.mjs'
import { waitForJob } from './job-wait.mjs'
import { basename, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

// Only a known rejected candidate may be retried automatically. Network
// interruptions, auth failures and source-binding errors have no such proof.
function rejectedCandidate(error) {
  if (!(error instanceof KernelError) || error.details?.canceled) return
  const { diagnostic, stage } = error.details
  if (error.code === 'PRECONDITION_FAILED' && diagnostic === 'placeholder-mismatch') return diagnostic
  if (error.code === 'UPSTREAM_FAILURE' && stage === 'model' &&
      ['request-envelope', 'context-echo', 'model-failure'].includes(diagnostic)) return diagnostic
}

const terminal = new Set(['succeeded', 'failed', 'canceled', 'abandoned'])
const active = new Set(['queued', 'running'])
function safeMessage(error, kind = 'translate') {
  if (kind === 'translate' && error instanceof KernelError && error.code === 'UPSTREAM_FAILURE' &&
      error.details?.reason === 'rate-limited') return 'Translation service rate limit reached. Retry later.'
  if (kind === 'translate' && error instanceof KernelError && error.code === 'UPSTREAM_FAILURE' &&
      error.details?.reason === 'upstream-timeout') return 'Translation service timed out. Resume to continue from this segment.'
  if (kind === 'translate' && error instanceof KernelError && error.code === 'UPSTREAM_FAILURE' &&
      error.details?.diagnostic === 'request-envelope') {
    return 'Model returned request fields instead of a translation; check the model before retrying'
  }
  if (error instanceof KernelError &&
      ['CONFLICT', 'PRECONDITION_FAILED', 'INVALID_ARGUMENT', 'NOT_FOUND', 'COMPONENT_MISSING'].includes(error.code)) {
    return error.message
  }
  return kind === 'translate' ? 'Translation failed; check the configured model and retry' :
    `${kind === 'import' ? 'Import' : 'Export'} failed; check the source and configured components, then retry`
}

export class Tasks extends Service {
  static inject = ['ivoraige.records', 'jobs']

  constructor(ctx) {
    super(ctx, 'ivoraige.tasks')
    this.records = ctx.get('ivoraige.records')
    this.jobs = ctx.get('jobs')
    this.detachController = this.jobs.attachController('ivoraige translation tasks')
    this.listeners = new Set()
    this.running = null
    this.queue = []
    this.closing = false
    this.tearingDown = false
    this.lastProgressAt = new Map()
    this.waiters = new Map()
    this.scheduling = false
    this.admissions = new Set()
    this.importControllers = new Set()
    this.pendingImports = new Map()
    this.quotaBlocked = false
    this.jobWaitTimeoutMs = 30_000
    this.detachJobEvents = this.jobs.events.subscribe({ owner: undefined }, event => {
      if (event.type !== 'settled' || !this.quotaBlocked) return
      this.quotaBlocked = false
      this.schedule()
    })
    this.ready = this.recover()
    ctx.effect(() => () => this.shutdown(), 'ivoraige.tasks teardown')
  }

  async recover() {
    await this.records.ready
    for (const task of this.records.listTasks()) {
      if (active.has(task.state) && task.kind === 'import') {
        await this.records.recoverImportTask(task.id)
        continue
      }
      if (active.has(task.state)) await this.records.updateTask(task.id, current => ({
        ...current, state: current.kind === 'import' ? 'failed' : 'paused',
        ...(current.kind === 'import' ? { error: { stage: 'import', message: 'Import interrupted; submit the source again' } } : {}),
        updatedAt: new Date().toISOString(),
      }))
    }
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new KernelError('INVALID_ARGUMENT', 'listener must be a function')
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(type, data) {
    this.ctx.emit('ivoraige/task-event', { type, data })
    for (const listener of this.listeners) {
      try {
        const result = listener({ type, data: structuredClone(data) })
        if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {})
      } catch { /* listeners cannot stop work */ }
    }
  }

  async checkRetryModels(docId, model, sources) {
    // Verify all selected routes before starting work. Each segment also
    // checks its own frozen selection immediately before translation.
    for (const source of sources) {
      const { modelAdmission, promptSelection } = source
      const pinned = modelAdmission || promptSelection
      if (!model || modelAdmission === null || pinned && typeof model.resolvePromptSelection !== 'function')
        throw new KernelError('COMPONENT_MISSING', 'The original translation service is unavailable')
      if (pinned) await model.resolvePromptSelection({ docId, pinned: { ...promptSelection, ...modelAdmission } })
    }
  }

  async submit(docId, options = {}) {
    await this.ready
    if (this.closing) throw new KernelError('PRECONDITION_FAILED', 'Host is draining', { reason: 'host-draining' })
    if (options.profileId !== undefined) throw new KernelError('INVALID_ARGUMENT',
      'Translation profiles are not implemented')
    const admission = (async () => {
      const model = this.ctx.get('ivoraige.translationModel')
      // Record a known absence; a mounted provider without freezing keeps its existing contract.
      const { modelRef, timeoutMs, expectedModelAdmission, workflowAttempt, workflowPromptSelection } = options
      const retry = options.retryFailedFrom !== undefined || options.retryFailedTaskIds !== undefined
      if (!retry && (modelRef || timeoutMs !== undefined) && typeof model?.selectReference !== 'function')
        throw new KernelError('PRECONDITION_FAILED', 'This translation service does not support run overrides')
      let modelAdmission, checkedRetryPlan
      if (retry) {
        const batch = options.retryFailedTaskIds !== undefined
        if (!(options.mode === 'direct' || options.mode === 'careful' && options.fillMissing) ||
            batch && (!options.fillMissing || options.retryFailedFrom !== undefined) ||
            modelRef !== undefined || timeoutMs !== undefined || (options.unitIds !== undefined && !options.fillMissing) ||
            options.promptTemplateId !== undefined || workflowAttempt !== undefined)
          throw new KernelError('INVALID_ARGUMENT', 'Retry uses the original run without overrides')
        const parent = batch ? null : this.records.getTask(options.retryFailedFrom)
        if (parent && (parent.docId !== docId || parent.mode !== options.mode || parent.fillMissing !== options.fillMissing))
          throw new KernelError('NOT_FOUND', 'Translation not found')
        if (parent && (parent.state !== 'succeeded' || parent.targetLang !== options.targetLang))
          throw new KernelError('PRECONDITION_FAILED', 'Retry requires the original completed run and target')
        if (options.fillMissing) {
          checkedRetryPlan = this.records.draftRetryPlan(docId, options)
          if (!batch && !parent.retrySources) modelAdmission = parent.modelAdmission
          const blocked = [], availableUnitIds = []
          const orders = new Map(this.records.record(docId).units.map(unit => [unit.id, unit.order + 1]))
          const sources = new Map()
          for (const id of new Set(checkedRetryPlan.values())) {
            const source = this.records.getTask(id)
            try { await this.checkRetryModels(docId, model, [source]); sources.set(id, null) }
            catch (error) {
              if (!['COMPONENT_MISSING', 'PRECONDITION_FAILED'].includes(error.code)) throw error
              const pinned = source.modelAdmission || source.promptSelection
              const group = { taskId: id, provider: pinned?.provider ?? null, model: pinned?.model ?? null,
                ...(typeof pinned?.configurationId === 'string' && /^[a-f\d]{64}$/.test(pinned.configurationId)
                  ? { configurationTag: pinned.configurationId.slice(0, 8) } : {}), segments: [] }
              sources.set(id, group)
              blocked.push(group)
            }
          }
          for (const [unitId, id] of checkedRetryPlan) {
            const group = sources.get(id)
            if (group) group.segments.push({ unitId, number: orders.get(unitId) })
            else availableUnitIds.push(unitId)
          }
          if (blocked.length) throw new KernelError('PRECONDITION_FAILED', 'Some segments cannot use their original translation service',
            { reason: 'blocked-retry-segments', blocked, availableUnitIds })
        } else {
          modelAdmission = parent.modelAdmission
          await this.checkRetryModels(docId, model, [parent])
        }
      } else modelAdmission = model ? model.freezeAdmission?.({ modelRef, timeoutMs }) : null
      if (expectedModelAdmission !== undefined && !isDeepStrictEqual(modelAdmission, expectedModelAdmission))
        throw new KernelError('PRECONDITION_FAILED', 'Translation model configuration changed before admission',
          { reason: 'model-admission-mismatch' })
      let verifiedWorkflowPrompt
      if (workflowPromptSelection !== undefined) {
        const { selection: pinned, docId: frozenDocId } = structuredClone(workflowPromptSelection ?? {})
        if (!workflowAttempt || !expectedModelAdmission || !modelAdmission || frozenDocId !== docId ||
            !pinned?.prompt || !pinned.promptTrace || typeof model.resolvePromptSelection !== 'function' ||
            Object.entries(modelAdmission).some(([key, value]) => !isDeepStrictEqual(pinned[key], value)))
          throw new KernelError('PRECONDITION_FAILED', 'Frozen workflow prompt does not match this admission',
            { reason: 'workflow-prompt-mismatch' })
        // Revalidate the pinned template's content/version and model route
        // without consulting the mutable document binding.
        verifiedWorkflowPrompt = await model.resolvePromptSelection({ docId,
          pinned: { ...pinned, ...modelAdmission } })
        if (!isDeepStrictEqual(verifiedWorkflowPrompt, pinned))
          throw new KernelError('PRECONDITION_FAILED', 'Frozen workflow prompt changed before admission',
            { reason: 'workflow-prompt-mismatch' })
      }
      const task = await this.records.createTranslationTask(docId,
        { ...options, modelAdmission, checkedRetryPlan, workflowPromptSelection: verifiedWorkflowPrompt })
      if (this.closing) {
        await this.records.updateTask(task.id, current => ({ ...current, state: 'paused' }))
      } else {
        this.queue.push(task.id)
        this.emit('task.queued', { taskId: task.id, kind: 'translate' })
        this.schedule()
      }
      return { taskId: task.id }
    })()
    this.admissions.add(admission)
    try { return await admission } finally { this.admissions.delete(admission) }
  }

  async get(taskId) { await this.ready; return this.records.getTask(taskId) }
  async list(filter = {}) { await this.ready; return this.records.listTasks(filter) }
  importCoordinator() {
    const importer = this.ctx.get('ivoraige.import')
    if (!importer) throw new KernelError('COMPONENT_MISSING', 'Import coordinator is unavailable')
    return importer
  }

  async importDocument(file, metadata, { wait, waitForQueued = true, reservedTaskId, deferSelection = false, legacyWire = false } = {}) {
    await this.ready
    if (this.closing) throw new KernelError('PRECONDITION_FAILED', 'Host is draining', { reason: 'host-draining' })
    metadata = metadata && typeof metadata === 'object' ? Object.freeze({ ...metadata }) : metadata
    if (metadata?.projectId !== undefined) {
      if (typeof metadata.projectId !== 'string' || !metadata.projectId.trim())
        throw new KernelError('INVALID_ARGUMENT', 'Invalid projectId')
      this.records.getProject(metadata.projectId)
    }
    const selection = this.importCoordinator().prepare({ ...file,
      ...(metadata?.language !== undefined ? { language: metadata.language } : {}) }, { legacyWire, deferSelection })
    const adapter = selection.descriptor
    const pinnedFile = selection.file
    const adapterVersion = selection.adapterVersion
    const queued = selection.importMode === 'queued' || !adapter
    const shouldWait = metadata?.projectId ? false : wait ?? (!queued || waitForQueued)
    // Commit a recoverable task before parsing an identified TXT request,
    // including the normal synchronous reply path.
    if (queued || !shouldWait || reservedTaskId) {
      const admission = (async () => {
        const task = await this.records.createImportTask(file.title ?? (file.path ? basename(file.path) : 'Import'),
          adapter, metadata?.projectId, reservedTaskId)
        if (this.closing) await this.records.updateTask(task.id, current => ({ ...current, state: 'canceled' }))
        else {
          this.pendingImports.set(task.id, { file: pinnedFile, metadata, selection })
          this.queue.push(task.id)
          this.emit('task.queued', { taskId: task.id, kind: 'import' })
          this.schedule()
        }
        return task
      })()
      this.admissions.add(admission)
      let task
      try { task = await admission } finally { this.admissions.delete(admission) }
      if (!shouldWait) return { taskId: task.id }
      const result = await this.wait(task.id)
      if (result.state !== 'succeeded') throw new KernelError('UPSTREAM_FAILURE', result.error?.message ?? 'Import canceled',
        { taskId: task.id, ...(result.state === 'canceled' ? { canceled: true } : {}) })
      return { ...result.result, taskId: task.id }
    }
    const controller = new AbortController()
    this.importControllers.add(controller)
    const admission = (async () => {
      const start = Date.now()
      const result = await this.importCoordinator().importDocument({ ...pinnedFile, signal: file.signal
        ? AbortSignal.any([controller.signal, file.signal]) : controller.signal }, metadata, { adapterVersion, selection })
      const task = await this.records.createOperationTask(result.document.id,
        { kind: 'import', durationMs: Date.now() - start, sourceAdapter: adapter })
      this.emit('task.succeeded', { taskId: task.id, artifacts: [], stats: task.stats })
      return { ...result, taskId: task.id, warnings: result.document.warnings ?? [] }
    })()
    this.admissions.add(admission)
    try { return await admission } finally { this.admissions.delete(admission); this.importControllers.delete(controller) }
  }

  async runImport(task, file, metadata, controller, job, selection) {
    const started = Date.now()
    try {
      controller.signal.throwIfAborted()
      const result = await this.importCoordinator().importDocument({ ...file, signal: file.signal
        ? AbortSignal.any([controller.signal, file.signal]) : controller.signal,
        onProgress: progress => {
          job.updateProgress(progress.stage)
          this.emit('task.progress', { taskId: task.id, ...progress })
        } }, metadata, { taskId: task.id, adapterVersion: task.adapterVersion, selection })
      // Once the document has committed, report success even if cancellation
      // races that commit; otherwise a canceled task could hide an imported document.
      if (this.tearingDown) return { state: 'canceled' }
      const completed = await this.records.updateTask(task.id, current => ({ ...current,
        state: 'succeeded', docId: result.document.id, cursor: 1,
        progress: { stage: 'complete', done: 1, total: 1 },
        stats: { ...current.stats, stageDurationsMs: { import: Date.now() - started } },
        result: { ...result, warnings: result.document.warnings ?? [] } }))
      this.emit('task.succeeded', { taskId: task.id, artifacts: [], stats: completed.stats })
      this.settle(completed)
      return completed
    } catch (error) {
      if (this.tearingDown) return { state: 'canceled' }
      if (controller.signal.aborted) {
        const canceled = await this.records.updateTask(task.id, current => ({ ...current, state: 'canceled' }))
        this.emit('task.canceled', { taskId: task.id })
        this.settle(canceled)
        return canceled
      }
      await this.fail(task.id, error)
      return this.records.getTask(task.id)
    } finally { this.pendingImports.delete(task.id) }
  }

  async exportDocument(docId, options) {
    await this.ready
    if (this.closing) throw new KernelError('PRECONDITION_FAILED', 'Host is draining', { reason: 'host-draining' })
    const { contentMode = 'accepted-translation', targetLang, outputs, snapshotId, onMissingAccepted, translationTaskId,
      workflowAttempt } = structuredClone(options)
    if (!Array.isArray(outputs) || !outputs.length || outputs.some(item => !item || typeof item.format !== 'string')) {
      throw new KernelError('INVALID_ARGUMENT', 'outputs must contain requested formats')
    }
    if (snapshotId !== undefined && (onMissingAccepted !== undefined || translationTaskId !== undefined)) throw new KernelError('INVALID_ARGUMENT', 'Snapshot decisions are already frozen')
    const source = snapshotId === undefined ? this.records.record(docId) : this.records.resolveSnapshot(docId, snapshotId)
    const binding = source.sourceBinding
    const outputRegistry = this.ctx.get('ivoraige.outputs')
    if (!outputRegistry) throw new KernelError('COMPONENT_MISSING', 'Output adapter registry is unavailable')
    const selectedOutputs = outputs.map(output => {
      const adapter = outputRegistry.get(output.format,
        { adapterId: output.adapterId, adapterVersion: output.adapterVersion, binding, provenance: source.document, contentMode, targetLang, parameters: output.parameters, outputPath: output.out })
      return { ...output, adapterId: adapter.id, adapterVersion: adapter.version ?? 'unversioned' }
    })
    const paths = outputs.filter(item => item.out !== undefined).map(item => {
      if (typeof item.out !== 'string' || !item.out.trim()) throw new KernelError('INVALID_ARGUMENT', 'Output path must be nonempty')
      const path = resolve(item.out)
      return process.platform === 'win32' ? path.toLowerCase() : path
    })
    if (new Set(paths).size !== paths.length) throw new KernelError('INVALID_ARGUMENT', 'Output paths must be distinct')
    const admission = (async () => {
      const created = !snapshotId
      const snapshot = snapshotId ? this.records.getSnapshot(docId, snapshotId) :
        await this.records.createSnapshot(docId, { contentMode, targetLang,
          translationTaskId, onMissingAccepted: onMissingAccepted ?? 'fail' })
      if ((snapshot.contentMode ?? 'accepted-translation') !== contentMode || snapshot.targetLang !== targetLang)
        throw new KernelError('PRECONDITION_FAILED', 'Export snapshot mode or target language mismatch')
      let release
      let admitted = false
      let admissionError
      try {
        release = this.records.retainSnapshot(docId, snapshot.id)
        const task = await this.records.createOperationTask(docId,
          { kind: 'export', targetLang, snapshotId: snapshot.id, outputs: selectedOutputs, workflowAttempt })
        admitted = true
        if (this.closing) await this.records.updateTask(task.id, current => ({ ...current, state: 'paused' }))
        else { this.queue.push(task.id); this.emit('task.queued', { taskId: task.id, kind: 'export' }); this.schedule() }
        return { taskId: task.id, snapshotId: snapshot.id }
      } catch (error) {
        admissionError = error
        throw error
      } finally {
        release?.()
        // A failed admission must not leave the snapshot it just created behind.
        // Once a task exists, its snapshot remains available for resume/recovery.
        if (created && !admitted) {
          try { await this.records.deleteSnapshot(docId, snapshot.id) }
          catch (error) {
            reportFailure(new Error(`Export snapshot cleanup failed: ${snapshot.id}`, { cause: error }))
            if (!admissionError) throw error
          }
        }
      }
    })()
    this.admissions.add(admission)
    try { return await admission } finally { this.admissions.delete(admission) }
  }

  async wait(taskId) {
    await this.ready
    const task = this.records.getTask(taskId)
    if (terminal.has(task.state) || task.state === 'paused') return task
    return new Promise((resolve, reject) => {
      if (!this.waiters.has(taskId)) this.waiters.set(taskId, new Set())
      this.waiters.get(taskId).add({ resolve, reject })
    })
  }

  settle(task) {
    if (!terminal.has(task.state) && task.state !== 'paused') return
    for (const waiter of this.waiters.get(task.id) ?? []) waiter.resolve(task)
    this.waiters.delete(task.id)
  }

  schedule() {
    if (this.closing || this.running || this.scheduling) return
    this.scheduling = true
    queueMicrotask(() => {
      this.scheduling = false
      void this.dispatch().catch(error => {
        this.closing = true
        reportFailure(error)
      })
    })
  }

  async dispatch() {
    if (this.closing || this.running) return
    while (this.queue.length) {
      const taskId = this.queue.shift()
      const task = this.records.getTask(taskId)
      if (task.state !== 'queued') continue
      const controller = new AbortController()
      let markStarted
      const started = new Promise(resolve => { markStarted = resolve })
      let markFinished
      const finished = new Promise(resolve => { markFinished = resolve })
      const live = { taskId, controller, jobId: null, done: null, started, markStarted,
        finished, markFinished, pause: false, cancel: false, runStarted: Date.now() }
      this.running = live
      try {
        const taskStarted = await this.records.updateTask(taskId, current => {
          if (current.state !== 'queued') throw new KernelError('CONFLICT', 'Task left queue')
          return { ...current, state: 'running', progress: { ...current.progress, stage: current.kind },
            updatedAt: new Date().toISOString() }
        })
        if (this.tearingDown) { live.markStarted(); return }
        this.emit('task.started', { taskId, kind: task.kind })
        this.progress(taskStarted, true)
        live.jobId = this.jobs.start({ kind: task.kind, label: `${task.kind} ${task.docId}`,
          run: job => ({ cancel: () => controller.abort(), done: this.execute(live, job) }) })
        live.markStarted()
        if (live.cancel) this.jobs.kill(live.jobId, undefined, 'canceled')
        await live.done
        await waitForJob(this.jobs, live.jobId, this.jobWaitTimeoutMs)
      } catch (error) {
        live.markStarted()
        // Both consumers use DSH's unowned bucket. Saturation is admission
        // backpressure, before a producer or model has run. Retry on settlement.
        if (!live.jobId && /background job limit reached/.test(error.message) && !this.tearingDown) {
          const desiredState = () => live.cancel || (this.closing && task.kind === 'import') ? 'canceled'
            : live.pause || this.closing ? 'paused' : 'queued'
          this.quotaBlocked = true
          this.queue.unshift(taskId)
          const defer = current => {
            const state = desiredState()
            return { ...current, state }
          }
          let deferred = await this.records.updateTask(taskId, current => current.state === 'running' ? defer(current) : current)
          // Intent can arrive while the storage commit is in flight, after
          // its transform already read the live flags. Reconcile before dropping live.
          while (['queued', 'paused'].includes(deferred.state) && desiredState() !== 'queued' && deferred.state !== desiredState()) {
            deferred = await this.records.updateTask(taskId, current =>
              ['queued', 'paused'].includes(current.state) ? defer(current) : current)
          }
          if (deferred.state !== 'queued') {
            this.quotaBlocked = false
            this.queue = this.queue.filter(id => id !== taskId)
            if (deferred.state === 'canceled') this.pendingImports.delete(taskId)
            this.emit(`task.${deferred.state}`, { taskId })
            this.settle(deferred)
          } else {
            this.emit('task.queued', { taskId, kind: task.kind })
            this.progress(deferred, true)
          }
        } else if (!this.tearingDown) {
          if (this.records.getTask(taskId).state === 'running') await this.fail(taskId, error)
          else reportFailure(error, { taskId, jobId: live.jobId })
        }
      } finally {
        try {
          if (live.jobId) this.cleanupJob(live.jobId)
        } finally {
          this.running = null
          live.markFinished()
        }
      }
      if (this.quotaBlocked) break
    }
  }

  cleanupJob(jobId) {
    const jobs = this.jobs
    // Root disposal may already have cleared the Jobs registry.
    const job = jobs.list().find(job => job.id === jobId)
    if (!job) return
    if (['completed', 'killed', 'failed'].includes(job.status)) {
      jobs.remove(jobId)
      return
    }
    // This one-shot cleanup belongs to the job's lifetime. It can finish after
    // the Tasks subscription is detached during close or plugin reload.
    let removed = false
    const removeIfSettled = () => {
      if (removed || !['completed', 'killed', 'failed'].includes(jobs.get(jobId).status)) return
      removed = true
      jobs.remove(jobId)
      detachCleanup()
    }
    const detachCleanup = jobs.events.subscribe({ owner: undefined }, event => {
      if (event.type === 'settled' && event.job.id === jobId) removeIfSettled()
    })
    try {
      jobs.kill(jobId, undefined, 'Business task job did not settle')
      removeIfSettled()
    } catch (error) {
      detachCleanup()
      throw error
    }
  }

  async execute(live, job) {
    live.done = this.run(live, job)
    return live.done.then(() => ({ status: live.cancel ? 'killed' :
      this.tearingDown ? 'killed' : this.records.getTask(live.taskId).state === 'failed' ? 'failed' : 'completed' }),
      () => ({ status: live.cancel ? 'killed' : 'failed' }))
  }

  withDuration(live, current) {
    const elapsed = Math.max(0, Date.now() - live.runStarted)
    return { ...current, stats: { ...current.stats, stageDurationsMs: {
      ...current.stats.stageDurationsMs,
      [current.kind]: (current.stats.stageDurationsMs[current.kind] ?? 0) + elapsed,
    } } }
  }

  async translateUnit(live, model, request, commit, allowPreservation) {
    const { taskId, controller } = live
    for (let attempt = 0; ; attempt++) {
      await model.preflight?.(request)
      if (this.tearingDown || live.cancel || controller.signal.aborted || live.pause || this.closing) return
      // A concurrent save can land during preflight or after a rejected
      // response. Do not send another request for that segment.
      const task = this.records.getTask(taskId)
      if (task.fillMissing || task.termRefresh) {
        const view = task.fillMissing && this.records.getUnit(commit.unitId, { targetLang: task.targetLang })
        const saved = task.termRefresh ? this.records.refreshReplacement(task, task.cursor) : view.draft ?? view.accepted
        if (saved) return this.records.commitTaskUnit(taskId, { ...commit, reusedRevisionId: saved.id })
      }
      const previousStats = task.stats
      await this.records.incrementTaskCall(taskId)
      if (this.tearingDown) return
      if (live.cancel || controller.signal.aborted || live.pause || this.closing) {
        // No model request was dispatched. Undo the provisional call count.
        await this.records.updateTask(taskId, current => {
          const { translation: _provisional, ...tokens } = current.stats.tokens
          if (previousStats.tokens.translation !== undefined) tokens.translation = previousStats.tokens.translation
          return { ...current, stats: { ...current.stats, llmCalls: previousStats.llmCalls,
            reuseRatio: previousStats.reuseRatio, tokens } }
        })
        return
      }
      try {
        const result = await model.translate(request)
        if (live.cancel || controller.signal.aborted || this.tearingDown) return
        return await this.records.commitTaskUnit(taskId, { ...commit, result })
      } catch (error) {
        if (live.cancel || controller.signal.aborted || this.tearingDown) return
        const reason = allowPreservation && rejectedCandidate(error)
        if (!reason) throw error
        if (attempt === 0 && !live.pause && !this.closing) continue
        // Finish at the current unit boundary even if paused: a rejected
        // response must never become an accepted or reusable revision.
        return this.records.commitTaskUnit(taskId, { ...commit, keepOriginal: reason })
      }
    }
  }

  async run(live, job) {
    const { taskId, controller } = live
    try {
      if (this.tearingDown) return
      let task = this.records.getTask(taskId)
      if (task.kind === 'import') {
        const input = this.pendingImports.get(taskId)
        if (!input) throw new KernelError('PRECONDITION_FAILED', 'Import source is unavailable; submit it again')
        await this.runImport(task, input.file, input.metadata, controller, job, input.selection)
        return
      }
      const failedOutputs = []
      for (let index = task.cursor; index < task.progress.total; index++) {
        if (this.tearingDown) return
        if (live.cancel || controller.signal.aborted) break
        if (live.pause || this.closing) break
        if (task.kind === 'export') {
          const exporter = this.ctx.get('ivoraige.export')
          if (!exporter) throw new KernelError('COMPONENT_MISSING', 'Install an export service before exporting')
          const snapshot = this.records.getSnapshot(task.docId, task.snapshotId)
          if (task.artifacts.some(artifact => artifact.outputIndex === index)) continue
          try {
            await exporter.exportDocument(task.docId, { contentMode: snapshot.contentMode ?? 'accepted-translation',
              targetLang: task.targetLang,
              snapshotId: task.snapshotId, outputs: [task.outputs[index]], taskId, outputIndex: index,
              signal: controller.signal })
          } catch (error) {
            if (controller.signal.aborted || live.cancel || this.closing || task.outputs.length === 1 ||
                !['direct-translation', 'current-translation'].includes(snapshot.contentMode)) throw error
            // Other formats use the same immutable snapshot. Keep the first
            // missing index as the resume cursor and never rewrite good files.
            failedOutputs.push({ index, format: task.outputs[index].format, error })
            continue
          }
          task = this.records.getTask(taskId)
          job.updateProgress(`${task.progress.done}/${task.progress.total}`)
          this.progress(task)
          continue
        }
        const unitId = task.unitIds[index]
        const view = task.mode === 'direct' ? null : this.records.getUnit(unitId, { targetLang: task.targetLang })
        const settings = task.retrySources ? this.records.retrySettings(task, index) : task
        const termsSnapshot = settings.termsSnapshot ?? null
        const basis = this.records.getBasis(unitId, { targetLang: task.targetLang, termsSnapshot, rejectConflicts: true })
        const baseRevisionId = view?.draft?.id ?? view?.accepted?.id ?? null
        const expectedAcceptedRevisionId = view?.accepted?.id ?? null
        const commit = { unitId, expectedBasis: basis, baseRevisionId, expectedAcceptedRevisionId }
        let outcome
        const allowPreservation = task.mode === 'direct' || task.fillMissing
        if ((task.fillMissing && baseRevisionId) || (task.termRefresh && this.records.refreshReplacement(task, index))) {
          outcome = await this.records.commitTaskUnit(taskId, { ...commit, reusedRevisionId: baseRevisionId })
        } else if (allowPreservation && !basis.effectiveTerms && this.records.shouldKeepOriginal(unitId)) {
          outcome = await this.records.commitTaskUnit(taskId, { ...commit, keepOriginal: 'not-needed' })
        } else {
          const model = this.ctx.get('ivoraige.translationModel')
          const claimsPrompts = Boolean(model && this.ctx.get('ivoraige.prompts')?.hasFeature?.(TRANSLATION_FEATURE))
          const resolvesPrompts = typeof model?.resolvePromptSelection === 'function'
          const checksBasis = typeof model?.preflight === 'function'
          if ((settings.promptTemplateId || settings.promptSelection || settings.modelAdmission) && !resolvesPrompts)
            throw new KernelError('COMPONENT_MISSING', 'Selected translation model cannot resolve the prompt template')
          if ((claimsPrompts || resolvesPrompts) && (!resolvesPrompts || !checksBasis))
            throw new KernelError('COMPONENT_MISSING', 'Translation model prompt contract requires selection and preflight')
          let selection = settings.promptSelection
          const frozenWithoutModel = settings.modelAdmission === null
          const liveConfigurationMissing = !settings.modelAdmission?.explicitModel &&
            (claimsPrompts || resolvesPrompts) && model?.configuration?.() === null
          const configurationMissing = frozenWithoutModel || liveConfigurationMissing
          const noConfiguredModel = !settings.promptTemplateId && !settings.promptSelection && !settings.modelAdmission &&
            configurationMissing
          const missingMessage = frozenWithoutModel && model && !liveConfigurationMissing
            ? 'No translation model was configured when this task was admitted; start a new translation to generate'
            : 'No translation model configured'
          if (configurationMissing && !noConfiguredModel)
            throw new KernelError('COMPONENT_MISSING', missingMessage)
          // Resolve the selected prompt before reuse; basis preflight is only for an actual model call.
          if (resolvesPrompts && !noConfiguredModel) {
            selection = await model.resolvePromptSelection({ docId: task.docId,
              promptTemplateId: settings.promptTemplateId, pinned: settings.modelAdmission ? { ...selection, ...settings.modelAdmission } : selection })
          }
          if ((settings.promptTemplateId || settings.promptSelection || (claimsPrompts && !noConfiguredModel) ||
               selection?.prompt || selection?.promptTrace) &&
              (!selection?.prompt || !selection?.promptTrace))
            throw new KernelError('COMPONENT_MISSING', 'Selected translation model did not resolve the prompt template')
          if (!task.retrySources && !settings.promptSelection && selection?.promptTrace) {
            task = await this.records.updateTask(taskId, current => ({ ...current, promptSelection: selection }))
          }
          const pinned = selection?.prompt ? selection : settings.modelAdmission
          const promptTrace = selection?.promptTrace
          const reusable = task.mode === 'direct' ? null :
            this.records.findReusable(unitId, { targetLang: task.targetLang, promptTrace, termsSnapshot })
          if (reusable) {
            outcome = await this.records.commitTaskUnit(taskId, { ...commit, reusedRevisionId: reusable.id })
          } else {
            // Optional capabilities are resolved per unit so later plugin mounts
            // and replacements take effect without restarting the task service.
            if (!model) throw new KernelError('COMPONENT_MISSING', 'Configure a translation model before translating')
            if (configurationMissing) throw new KernelError('COMPONENT_MISSING', missingMessage)
            if (basis.effectiveTerms && model.supportsTerms !== true)
              throw new KernelError('COMPONENT_MISSING', 'Selected translation model cannot apply project terminology')
            outcome = await this.translateUnit(live, model, { basis, signal: controller.signal, docId: task.docId,
              promptTemplateId: settings.promptTemplateId, pinned }, commit, allowPreservation)
            if (!outcome) {
              if (this.tearingDown) return
              break
            }
          }
        }
        task = outcome.task
        job.updateProgress(`${task.progress.done}/${task.progress.total}`)
        this.emit('unit.completed', { taskId, unitId, targetLang: task.targetLang, reused: outcome.reused })
        this.progress(task)
      }
      if (this.tearingDown) return
      if (failedOutputs.length && !live.cancel && !live.pause && !this.closing && !controller.signal.aborted) {
        const names = failedOutputs.map(({ index, format }) => `${index + 1} (${format})`)
        throw new KernelError('PRECONDITION_FAILED', `Export failed for outputs: ${names.join(', ')}`,
          {}, { cause: failedOutputs[0].error })
      }
      if (live.cancel && task.cursor < task.progress.total) {
        task = await this.records.updateTask(taskId, current => ({ ...this.withDuration(live, current), state: 'canceled',
          updatedAt: new Date().toISOString() }))
        this.emit('task.canceled', { taskId })
      } else if ((live.pause || this.closing || controller.signal.aborted) && task.cursor < task.progress.total) {
        task = await this.records.updateTask(taskId, current => ({ ...this.withDuration(live, current), state: 'paused',
          updatedAt: new Date().toISOString() }))
        this.emit('task.paused', { taskId, cursor: task.cursor })
      } else {
        task = await this.records.updateTask(taskId, current => ({ ...this.withDuration(live, current), state: 'succeeded',
          progress: { ...current.progress, stage: 'complete' }, updatedAt: new Date().toISOString() }))
        this.progress(task, true)
        this.emit('task.succeeded', { taskId, artifacts: task.artifacts, stats: task.stats,
          ...(task.warnings?.length ? { warnings: task.warnings } : {}) })
      }
      this.settle(task)
    } catch (error) {
      if (this.tearingDown) return
      if (live.cancel || (controller.signal.aborted && this.closing)) {
        const state = live.cancel ? 'canceled' : 'paused'
        const task = await this.records.updateTask(taskId, current => ({ ...this.withDuration(live, current), state,
          updatedAt: new Date().toISOString() }))
        this.emit(`task.${state}`, state === 'paused' ? { taskId, cursor: task.cursor } : { taskId })
        this.settle(task)
      } else await this.fail(taskId, error)
    } finally { this.schedule() }
  }

  progress(task, force = false) {
    const at = Date.now()
    const last = this.lastProgressAt.get(task.id) ?? 0
    if (!force && at - last < 500) return
    this.lastProgressAt.set(task.id, at)
    this.emit('task.progress', { taskId: task.id, stage: task.progress.stage,
      done: task.progress.done, total: task.progress.total })
  }

  async fail(taskId, error) {
    const traceId = reportFailure(error, { taskId })
    const message = safeMessage(error, this.records.getTask(taskId).kind)
    const task = await this.records.updateTask(taskId, current => ({
      ...(this.running?.taskId === taskId ? this.withDuration(this.running, current) : current), state: 'failed',
      error: { stage: current.kind, ...(current.unitIds?.[current.cursor] ?
        { unitId: current.unitIds[current.cursor] } : {}), message, traceId },
      updatedAt: new Date().toISOString() }))
    this.emit('task.failed', { taskId, ...task.error })
    this.settle(task)
  }

  async pause(taskId) {
    await this.ready
    const task = this.records.getTask(taskId)
    if (task.kind === 'import') throw new KernelError('PRECONDITION_FAILED', 'Imports can be canceled but not paused')
    if (task.state === 'paused') return task
    if (task.state === 'queued') {
      if (this.running?.taskId === taskId) this.running.pause = true
      const next = await this.records.updateTask(taskId, current => current.state === 'queued' ?
        { ...current, state: 'paused' } : current)
      if (next.state === 'running' && this.running?.taskId === taskId) this.running.pause = true
      if (next.state !== 'paused') return this.wait(taskId)
      this.emit('task.paused', { taskId, cursor: next.cursor })
      this.settle(next)
      return next
    }
    if (task.state !== 'running') throw new KernelError('PRECONDITION_FAILED', 'Task cannot be paused')
    if (this.running?.taskId === taskId) this.running.pause = true
    return this.wait(taskId)
  }

  async cancel(taskId) {
    await this.ready
    const task = this.records.getTask(taskId)
    if (task.state === 'canceled') return task
    if (task.state === 'queued' || task.state === 'paused') {
      if (this.running?.taskId === taskId) {
        this.running.cancel = true
        this.running.controller.abort()
        if (this.running.jobId) this.jobs.kill(this.running.jobId, undefined, 'canceled')
      }
      const next = await this.records.updateTask(taskId, current =>
        ['queued', 'paused'].includes(current.state) ? { ...current, state: 'canceled' } : current)
      if (next.state === 'running' && this.running?.taskId === taskId) {
        this.running.cancel = true
        this.running.controller.abort()
        if (this.running.jobId) this.jobs.kill(this.running.jobId, undefined, 'canceled')
      }
      if (next.state !== 'canceled') return this.wait(taskId)
      this.emit('task.canceled', { taskId })
      this.pendingImports.delete(taskId)
      this.settle(next)
      return next
    }
    if (task.state !== 'running') throw new KernelError('PRECONDITION_FAILED', 'Task cannot be canceled')
    if (this.running?.taskId === taskId) {
      this.running.cancel = true
      this.running.controller.abort()
      if (this.running.jobId) this.jobs.kill(this.running.jobId, undefined, 'canceled')
    }
    return this.wait(taskId)
  }

  async abandon(taskId) {
    await this.ready
    if (this.running?.taskId === taskId || this.pendingImports.has(taskId))
      throw new KernelError('CONFLICT', 'Task is still in progress', { taskId })
    const task = await this.records.abandonTask(taskId)
    this.emit('task.abandoned', { taskId })
    this.settle(task)
    return task
  }

  async resume(taskId, { workflowAttempt } = {}) {
    await this.ready
    if (this.closing) throw new KernelError('PRECONDITION_FAILED', 'Host is draining', { reason: 'host-draining' })
    const task = this.records.getTask(taskId)
    if (!isDeepStrictEqual(task.workflowAttempt, workflowAttempt))
      throw new KernelError('PRECONDITION_FAILED', 'Resume this task from its project workflow',
        { reason: 'workflow-resume-required' })
    if (task.profileId !== undefined) throw new KernelError('INVALID_ARGUMENT',
      'Translation profiles are not implemented')
    if (!['paused', 'failed'].includes(task.state)) throw new KernelError('PRECONDITION_FAILED', 'Task cannot be resumed')
    const admission = (async () => {
      if (task.termRefresh) {
        for (let i = task.cursor; i < task.unitIds.length; i++) this.records.refreshReplacement(task, i)
      }
      if (task.retrySources) {
        const sources = new Map()
        for (let i = task.cursor; i < task.unitIds.length; i++) {
          if (sources.has(task.retrySources[i])) continue
          const view = this.records.getUnit(task.unitIds[i], { targetLang: task.targetLang })
          if (!view.draft && !view.accepted) sources.set(task.retrySources[i], this.records.retrySettings(task, i))
        }
        await this.checkRetryModels(task.docId, this.ctx.get('ivoraige.translationModel'), sources.values())
      }
      const queued = await this.records.updateTask(taskId, current => {
        if (!['paused', 'failed'].includes(current.state)) throw new KernelError('CONFLICT', 'Task state changed')
        if (current.kind === 'translate') this.records.validateTaskCheckpoints(taskId)
        else if (current.kind === 'export') {
          const frozen = this.records.resolveSnapshot(current.docId, current.snapshotId)
          const pendingOutputs = current.outputs.filter((_, index) => index >= current.cursor &&
            !current.artifacts.some(artifact => artifact.outputIndex === index))
          if (pendingOutputs.length) {
            const outputRegistry = this.ctx.get('ivoraige.outputs')
            if (!outputRegistry) throw new KernelError('COMPONENT_MISSING', 'Output adapter registry is unavailable')
            for (const output of pendingOutputs) outputRegistry.get(output.format,
              { adapterId: output.adapterId, adapterVersion: output.adapterVersion, binding: frozen.sourceBinding,
                provenance: frozen.document, contentMode: frozen.snapshot.contentMode ?? 'accepted-translation',
                targetLang: frozen.snapshot.targetLang, parameters: output.parameters, outputPath: output.out })
          }
        }
        else throw new KernelError('PRECONDITION_FAILED', 'Import tasks cannot be resumed')
        const { error, ...rest } = current
        return { ...rest, state: 'queued' }
      })
      if (this.closing) return this.records.updateTask(taskId, current => ({ ...current, state: 'paused' }))
      this.queue.push(taskId)
      this.emit('task.resumed', { taskId, cursor: queued.cursor })
      this.emit('task.queued', { taskId, kind: queued.kind })
      this.schedule()
      return queued
    })()
    this.admissions.add(admission)
    try { return await admission } finally { this.admissions.delete(admission) }
  }

  hasActivity() {
    return this.running !== null || this.admissions.size > 0 || this.queue.length > 0 || this.importControllers.size > 0
  }
  stopAccepting() { this.closing = true }

  close({ deadline } = {}) {
    if (this.tearingDown) return this.shutdownTask
    this.stopAccepting()
    if (this.drained) return Promise.resolve()
    if (!this.closeTask) this.closeTask = this.drain().catch(error => {
      this.closeTask = undefined // Failed drains remain retryable while observers are attached.
      throw error
    })
    return waitForDeadline(this.closeTask, deadline)
  }

  shutdown() {
    return this.shutdownTask ??= this.teardown()
  }

  async teardown() {
    this.tearingDown = true
    this.closing = true
    for (const controller of this.importControllers) controller.abort()
    for (const waiting of this.waiters.values()) {
      for (const waiter of waiting) waiter.reject(new KernelError('PRECONDITION_FAILED', 'Task service is closing'))
    }
    this.waiters.clear()
    this.queue.length = 0
    this.pendingImports.clear()
    const live = this.running
    live?.controller.abort()
    if (this.closeTask) await Promise.allSettled([this.closeTask])
    if (live) {
      await live.started
      await live.done
      await live.finished
    }
    await Promise.allSettled([...this.admissions])
    this.detachJobEvents()
    this.detachController()
  }

  async drain() {
    this.stopAccepting()
    for (const controller of this.importControllers) controller.abort()
    try {
      await this.ready
      if (this.tearingDown) return
      await Promise.allSettled([...this.admissions])
      if (this.tearingDown) return
      for (const taskId of this.queue.splice(0)) {
        if (this.tearingDown) return
        const task = this.records.getTask(taskId)
        if (task.state === 'queued') {
          const paused = await this.records.updateTask(taskId, current => ({ ...current,
            state: current.kind === 'import' ? 'canceled' : 'paused',
            updatedAt: new Date().toISOString() }))
          this.pendingImports.delete(taskId)
          this.settle(paused)
        }
      }
      const live = this.running
      if (live) {
        live.pause = true
        live.controller.abort()
        await live.started
        await live.done
        await live.finished
      }
      this.drained = true
      this.detachJobEvents()
      this.detachController()
    } catch (error) {
      if (!this.tearingDown) throw error
    }
  }
}
