import { Service } from '../dist/dsh.mjs'
import { digest } from './basis.mjs'
import { KernelError } from './errors.mjs'
import { openProjectWorkflowRepository } from './project-workflow-repository.mjs'
import { createProjectWorkflows } from './project-workflows.mjs'
import { workflowAdapters } from './project-workflow-capabilities.mjs'

const settled = new Set(['succeeded', 'failed', 'unknown', 'canceled'])
const terminalTask = new Set(['succeeded', 'failed', 'canceled', 'abandoned'])
const safeIssue = (code, message) => ({ code, message })
const externalSteps = steps => steps.filter(step => step.capability.effect === 'external')
const publicDestinations = steps => externalSteps(steps).map(({ id, frozen }) => ({
  stepId: id, model: frozen.model.model, endpoint: frozen.endpoint,
}))

export function presentWorkflowRun(run, active = false) {
  const latest = id => run.attempts[id]?.at(-1)
  const retryable = run.steps.filter(step => settled.has(latest(step.id)?.state) && step.capability.effect !== 'decision')
  const controls = {
    cancel: !settled.has(run.state),
    resume: !active && (['paused', 'ready', 'running'].includes(run.state)),
    retryStepIds: run.control === 'canceled' || !settled.has(run.state) ? [] :
      retryable.map(step => step.id),
    resumeConfirmedExternalRequired: run.steps.some(step => step.capability.effect === 'external' &&
      !settled.has(latest(step.id)?.state)),
    retryConfirmedExternalStepIds: retryable.filter(step => step.capability.effect === 'external').map(step => step.id),
    decisions: run.actions.filter(action => action.kind === 'decision')
      .map(action => ({ stepId: action.stepId, choices: action.inputs })),
  }
  const scrub = ({ frozen, ...item }) => {
    if (!frozen) return item
    const { promptSelection, ...safe } = frozen
    return { ...item, frozen: safe, ...(promptSelection?.selection?.promptTrace
      ? { promptVersion: promptSelection.selection.promptTrace.version } : {}) }
  }
  return { ...run, steps: run.steps.map(scrub), actions: run.actions.map(scrub),
    availableActions: controls, externalDestinations: publicDestinations(run.steps) }
}

// This driver only correlates a frozen run with authoritative ivoraige Tasks.
// The original Tasks/DSH queue is the executor and is never bypassed.
export class ProjectWorkflowHost extends Service {
  static inject = ['storageDomain', 'ivoraige.records', 'ivoraige.tasks']
  constructor(ctx) {
    super(ctx, 'ivoraige.projectWorkflow')
    this.records = ctx.get('ivoraige.records')
    this.tasks = ctx.get('ivoraige.tasks')
    this.adapters = workflowAdapters(ctx)
    this.live = new Map()
    this.unlinked = new Map()
    this.commands = new Map()
    this.closing = false
    this.ready = this.load(ctx.get('storageDomain'))
  }
  async load(storage) {
    this.repository = await openProjectWorkflowRepository(storage, this.records)
    this.flows = createProjectWorkflows({ repository: this.repository, ...this.adapters })
  }
  async [Service.init]() {
    await this.ready
    this.ctx.effect(() => async () => {
      this.closing = true
      await Promise.allSettled(this.commands.values())
      await this.repository.close()
    }, 'ivoraige project workflow host lifecycle')
  }
  hasActivity() { return this.commands.size > 0 || this.live.size > 0 || this.unlinked.size > 0 }
  key(projectId, runId) { return JSON.stringify([projectId, runId]) }
  serialize(projectId, runId, run) {
    const key = this.key(projectId, runId)
    const pending = (this.commands.get(key)?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      if (this.closing) throw new KernelError('PRECONDITION_FAILED', 'Project workflows are closing')
      return run()
    })
    this.commands.set(key, pending)
    return pending.finally(() => { if (this.commands.get(key) === pending) this.commands.delete(key) })
  }
  async get(projectId, runId) {
    return presentWorkflowRun(await this.flows.getRun(projectId, runId), this.live.has(this.key(projectId, runId)))
  }
  async plan(projectId, { workflowId, revisionId, definition, targets }) {
    if (definition === undefined) {
      const workflow = await this.flows.getWorkflow(projectId, workflowId, revisionId)
      revisionId = workflow.revision.id
      definition = workflow.revision.definition
    }
    const plan = await this.flows.plan(projectId, { definition, targets })
    const steps = await Promise.all(externalSteps(plan.steps).map(async step => ({
      ...step, frozen: await this.adapters.freezeCapability(projectId, step),
    })))
    return { ...plan, externalDestinations: publicDestinations(steps),
      ...(steps.length ? { consentToken: this.consent(projectId, workflowId, revisionId, plan.targets, steps) } : {}) }
  }
  consent(projectId, workflowId, revisionId, targets, steps) {
    return digest({ projectId, workflowId, revisionId, targets, steps: steps.map(({ id, operation, params, frozen }) =>
      ({ id, operation, params, destination: frozen.endpoint, model: frozen.model, terms: frozen.terms })) })
  }
  async start(projectId, input) {
    let admitted = false
    const run = await this.flows.createRun(projectId, input, { verifyAdmission: candidate => {
      const steps = externalSteps(candidate.steps)
      if (steps.length && (input.confirmedExternal !== true ||
          input.consentToken !== this.consent(projectId, candidate.workflowId, candidate.revisionId, candidate.targets, steps)))
        throw new KernelError('PRECONDITION_FAILED', 'Review the workflow plan and confirm the current service before sending text')
      admitted = true
    } })
    // The journal checks the request key and fingerprint before freezing a new
    // plan, and invokes verifyAdmission only for a new record. Replaying an
    // admitted request reads status; it does not authorize or dispatch work.
    if (admitted)
      await this.serialize(projectId, run.id, () => this.advance(projectId, run.id, input.confirmedExternal === true))
    return this.get(projectId, run.id)
  }
  async resume(projectId, runId, input) {
    await this.serialize(projectId, runId, async () => {
      await this.reconcileLink(projectId, runId, true)
      const run = await this.flows.getRun(projectId, runId)
      if (run.control === 'canceled') throw new KernelError('CONFLICT', 'A canceled workflow cannot be resumed')
      const key = this.key(projectId, runId)
      if (this.live.has(key)) return
      for (const step of run.steps) {
        const attempt = run.attempts[step.id]?.at(-1)
        if (attempt?.state !== 'running') continue
        if (!attempt.taskId) {
          await this.flows.recoverUnattached(projectId, runId, { stepId: step.id, attemptId: attempt.id })
          continue
        }
        let task = this.records.getProjectTask(projectId, attempt.taskId)
        if (!terminalTask.has(task.state)) {
          if (task.state === 'paused') {
            // A crashed external request can have reached the provider.
            // Let the existing Tasks flow validate its pinned configuration;
            // this additional confirmation acknowledges the retry boundary.
            if (step.capability.effect === 'external' && input.confirmedExternal !== true)
              throw new KernelError('PRECONDITION_FAILED', 'Confirm resuming a paused external task')
            await this.ctx.get('ivoraige.operations').withModelAdmission(() => this.tasks.resume(task.id, { workflowAttempt: task.workflowAttempt }))
            task = this.records.getProjectTask(projectId, task.id)
          }
          await this.flows.resumeRun(projectId, runId)
          this.watch(projectId, runId, step, attempt.id, task.id, input.confirmedExternal === true)
          return
        }
        await this.settle(projectId, runId, step, attempt.id, task)
      }
      await this.flows.resumeRun(projectId, runId)
      await this.advance(projectId, runId, input.confirmedExternal === true)
    })
    return this.get(projectId, runId)
  }
  async cancel(projectId, runId) {
    await this.serialize(projectId, runId, async () => {
      await this.reconcileLink(projectId, runId, true)
      const { activeTasks, steps } = await this.flows.cancelRun(projectId, runId)
      for (const { stepId, attemptId, taskId } of activeTasks) {
        const task = this.records.getProjectTask(projectId, taskId)
        const final = terminalTask.has(task.state) ? task : await this.tasks.cancel(taskId)
        await this.settle(projectId, runId, steps.find(step => step.id === stepId), attemptId, final)
      }
      this.live.delete(this.key(projectId, runId))
    })
    return this.get(projectId, runId)
  }
  async retry(projectId, runId, input) {
    const run = await this.flows.retryStep(projectId, runId, input)
    await this.serialize(projectId, run.id, () => this.advance(projectId, run.id, input.confirmedExternal === true))
    return this.get(projectId, run.id)
  }
  async decide(projectId, runId, input) {
    await this.serialize(projectId, runId, async () => {
      await this.flows.decide(projectId, runId, { ...input, actor: 'local-owner' })
      await this.advance(projectId, runId, input.confirmedExternal === true)
    })
    return this.get(projectId, runId)
  }
  async advance(projectId, runId, confirmedExternal) {
    const key = this.key(projectId, runId)
    if (this.closing || this.live.has(key) || this.unlinked.has(key)) return
    const run = await this.flows.getRun(projectId, runId)
    if (run.state === 'running') return
    const next = run.actions.find(action => action.kind === 'step' && (!action.explicitConfirmation || confirmedExternal))
    if (!next) return
    const { action, attempt } = await this.flows.beginStep(projectId, runId, { stepId: next.stepId, confirmedExternal })
    let taskId
    try {
      const admission = await this.adapters.dispatch(projectId, action, { runId, stepId: action.stepId, attemptId: attempt.id })
      taskId = admission.taskId
      if (!taskId) throw new Error('Missing durable task ID')
      this.unlinked.set(key, { stepId: action.stepId, attemptId: attempt.id, taskId })
      await this.reconcileLink(projectId, runId)
    } catch (error) {
      if (taskId) {
        // The Tasks admission is already durable. A link write failure is
        // not proof of no dispatch; leave it unbound for explicit recovery.
        throw new KernelError('PRECONDITION_FAILED', 'Task was admitted but its workflow link was not confirmed')
      }
      const known = error instanceof KernelError && ['INVALID_ARGUMENT', 'NOT_FOUND', 'COMPONENT_MISSING', 'PRECONDITION_FAILED'].includes(error.code)
      await this.flows.finishStep(projectId, runId, { stepId: action.stepId, attemptId: attempt.id,
        state: known ? 'failed' : 'unknown', error: known ? safeIssue(error.code, error.message) :
          safeIssue('OUTCOME_UNKNOWN', 'Task admission outcome is unknown') })
      return
    }
    this.watch(projectId, runId, { id: action.stepId, operation: action.operation, params: action.params,
      capability: action.capability }, attempt.id, taskId, confirmedExternal)
  }
  async reconcileLink(projectId, runId, recoverStored = false) {
    const key = this.key(projectId, runId)
    const pending = this.unlinked.get(key)
    if (pending) {
      this.records.getProjectTask(projectId, pending.taskId)
      await this.flows.attachTask(projectId, runId, pending)
      this.unlinked.delete(key)
    } else if (recoverStored) {
      const run = await this.flows.getRun(projectId, runId)
      const missing = run.steps.flatMap(step => {
        const attempt = run.attempts[step.id]?.at(-1)
        return attempt?.state === 'running' && !attempt.taskId ? [[step.id, attempt.id]] : []
      })
      if (!missing.length) return
      const tasks = this.records.listProjectTasks(projectId)
      for (const [stepId, attemptId] of missing) {
        const candidates = tasks.filter(task => {
          const link = task.workflowAttempt
          return link?.runId === runId && link.stepId === stepId && link.attemptId === attemptId
        })
        if (candidates.length > 1)
          throw new KernelError('CONFLICT', 'More than one task claims this workflow attempt; inspect tasks before resuming')
        if (candidates.length === 1)
          await this.flows.attachTask(projectId, runId, { stepId, attemptId, taskId: candidates[0].id })
      }
    }
  }
  watch(projectId, runId, step, attemptId, taskId, confirmedExternal) {
    const key = this.key(projectId, runId)
    if (this.live.has(key)) return
    const watched = this.tasks.wait(taskId)
    this.live.set(key, watched)
    void watched.then(task => this.serialize(projectId, runId, async () => {
      if (this.live.get(key) !== watched) return
      this.live.delete(key)
      if (task.state === 'paused') { await this.flows.pauseRun(projectId, runId); return }
      await this.settle(projectId, runId, step, attemptId, task)
      await this.advance(projectId, runId, confirmedExternal)
    })).catch(() => {
      // A persisted Task remains the authoritative recovery point even
      // when its workflow status cannot be written during shutdown.
      if (this.live.get(key) === watched) this.live.delete(key)
    })
  }
  async settle(projectId, runId, step, attemptId, task) {
    const identity = { stepId: step.id, attemptId, taskId: task.id }
    if (task.state === 'succeeded') {
      let outputs
      try { outputs = this.adapters.result(projectId, step, task) }
      catch {
        return this.flows.finishStep(projectId, runId, { ...identity, state: 'failed',
          error: safeIssue('RESULT_UNAVAILABLE', 'Completed task did not yield a usable output; inspect the task before retrying') })
      }
      return this.flows.finishStep(projectId, runId, { ...identity, state: 'succeeded', outputs })
    }
    const state = task.state === 'canceled' ? 'canceled' : task.state === 'abandoned' ||
      step.capability.effect === 'external' ? 'unknown' : 'failed'
    return this.flows.finishStep(projectId, runId, { ...identity, state,
      error: safeIssue(state === 'unknown' ? 'OUTCOME_UNKNOWN' : state.toUpperCase(),
        state === 'unknown' ? 'Remote outcome may be unknown; inspect the task before repeating' : 'See the related task for details') })
  }
}
