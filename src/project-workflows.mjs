import { randomUUID, createHash } from 'node:crypto'
import { KernelError } from './errors.mjs'
import { own, record, workflowKey, plainWorkflowValue, invalidWorkflow, planWorkflow, workflowReference } from './project-workflow-plan.mjs'

const snapshot = value => structuredClone(value)
const defaultId = prefix => prefix + '.' + randomUUID()
const empty = () => ({ workflows: {}, revisions: {}, runs: {}, requests: {}, templates: {}, templateRevisions: {} })
const fail = (code, message, details) => { throw new KernelError(code, message, details) }
const conflict = (message, details) => fail('CONFLICT', message, details)
const inactive = (message, details) => fail('PRECONDITION_FAILED', message, details)
const missing = (type, id) => fail('NOT_FOUND', type + ' not found', { id })
const jsonKey = value => JSON.stringify(value, (_, nested) => nested && typeof nested === 'object' && !Array.isArray(nested)
  ? Object.fromEntries(Object.keys(nested).sort().map(key => [key, nested[key]])) : nested)
const latest = (run, stepId) => run.attempts[stepId]?.at(-1)
const finished = new Set(['succeeded', 'failed', 'canceled', 'unknown'])

function nameOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 160)
    throw invalidWorkflow('Workflow name must be 1 to 160 characters')
  return value.trim()
}

function resolvedRef(run, ref) {
  return ref.input ? own(run.inputs, ref.input) : own(latest(run, ref.step)?.outputs, ref.output)
}

function runnable(run) {
  if (run.control !== 'enabled') return []
  return run.steps.filter(step => !latest(run, step.id) &&
    step.dependencies.every(dep => latest(run, dep)?.state === 'succeeded')).map(step => ({
    kind: step.capability.effect === 'decision' ? 'decision' : 'step',
    stepId: step.id, operation: step.operation,
    inputs: Object.fromEntries(Object.entries(step.bindings).map(([port, ref]) => [port, resolvedRef(run, ref)])),
    params: step.params, capability: step.capability, frozen: step.frozen,
    ...(step.capability.effect === 'external' ? { explicitConfirmation: true } : {}),
  }))
}

function stateOf(run) {
  if (run.control === 'canceled') return 'canceled'
  if (run.control === 'paused') return 'paused'
  if (run.steps.every(step => latest(run, step.id)?.state === 'succeeded')) return 'succeeded'
  if (run.steps.some(step => latest(run, step.id)?.state === 'running')) return 'running'
  const actions = runnable(run)
  if (actions.some(a => a.kind === 'step')) return 'ready'
  if (actions.some(a => a.kind === 'decision')) return 'waiting-decision'
  if (run.steps.some(step => latest(run, step.id)?.state === 'unknown')) return 'unknown'
  if (run.steps.some(step => latest(run, step.id)?.state === 'failed')) return 'failed'
  if (run.steps.some(step => latest(run, step.id)?.state === 'canceled')) return 'canceled'
  return 'blocked'
}

function runRow(run) {
  const { id, projectId, workflowId, revisionId, targets, createdAt, updatedAt, priorRunId } = run
  return { id, projectId, workflowId, revisionId, targets, state: stateOf(run), createdAt, updatedAt, ...(priorRunId ? { priorRunId } : {}) }
}

function view(run) {
  const outputs = {}
  for (const target of run.targets) {
    const ref = run.definition.outputs[target]
    if (!ref.input && latest(run, ref.step)?.state !== 'succeeded') continue
    const value = resolvedRef(run, ref)
    if (value !== undefined) outputs[target] = value
  }
  return snapshot({ ...run, ...runRow(run), actions: runnable(run), outputs })
}

function taskLinks(run) {
  return run.steps.flatMap(step => {
    const attempt = latest(run, step.id)
    return attempt?.state === 'running' && attempt.taskId
      ? [{ stepId: step.id, attemptId: attempt.id, taskId: attempt.taskId }] : []
  })
}

function references(ports, input) {
  const supplied = record(input, 'Workflow references')
  if (Object.keys(supplied).length !== Object.keys(ports).length)
    throw invalidWorkflow('References must match the required ports')
  return Object.fromEntries(Object.entries(ports).map(([name, type]) => [name, workflowReference(own(supplied, name), type)]))
}

function portableTemplate(definition, registry) {
  const inputAliases = new Map(Object.keys(definition.inputs).map((key, i) => [key, 'input' + (i + 1)]))
  const stepAliases = new Map(definition.steps.map((step, i) => [step.id, 'step' + (i + 1)]))
  const alias = ref => ref.input ? { input: inputAliases.get(ref.input) } : { step: stepAliases.get(ref.step), output: ref.output }
  const missingParameters = {}
  const steps = definition.steps.map(step => {
    const id = stepAliases.get(step.id)
    const portableFields = new Map((own(registry, step.operation)?.parameterFields ?? [])
      .filter(field => typeof field === 'object' && field?.templateSafe === true).map(field => [field.name, field]))
    const fields = Object.entries(step.params)
    const allowed = ([name, value]) => {
      const field = portableFields.get(name)
      if (!field || /credential|password|secret|token|path|endpoint|^url$/i.test(name)) return false
      if (typeof value === 'string') {
        const choice = field.type === 'enum' && field.options?.some(option => (typeof option === 'string' ? option : option?.value) === value)
        return Boolean((choice && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)) ||
          (field.type === 'language' && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,4}$/.test(value)))
      }
      return typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean'
    }
    const omitted = fields.filter(field => !allowed(field)).map(([name]) => name)
    if (omitted.length) missingParameters[id] = omitted
    return { id, operation: step.operation, params: Object.fromEntries(fields.filter(allowed)),
      bindings: Object.fromEntries(Object.entries(step.bindings).map(([port, ref]) => [port, alias(ref)])) }
  })
  return { definition: {
    inputs: Object.fromEntries(Object.entries(definition.inputs).map(([name, type]) => [inputAliases.get(name), type])),
    steps, outputs: Object.fromEntries(Object.values(definition.outputs).map((ref, i) => ['target' + (i + 1), alias(ref)])),
  }, missingParameters }
}

// All durable changes call the project's existing atomic store. This service
// calculates readiness and records attempts; it never executes or polls a job.
export function createProjectWorkflows({
  repository, capabilities, freezeInput, freezeCapability, clock = () => new Date().toISOString(), makeId = defaultId,
  dispatcherGeneration = randomUUID(),
}) {
  if (!repository?.get || !repository?.transact || typeof freezeInput !== 'function')
    throw new TypeError('Project workflows require a project repository and an input freezer')
  const registry = async projectId => (typeof capabilities === 'function' ? await capabilities(projectId) : capabilities) ?? {}
  const read = async projectId => ({ ...empty(), ...await repository.get(projectId) })
  const write = (projectId, fn) => repository.transact(projectId, old => {
    const state = { ...empty(), ...snapshot(old ?? {}) }
    const result = fn(state)
    return { state, result: snapshot(result) }
  })
  const workflow = (state, workflowId) => own(state.workflows, workflowId) ?? missing('Workflow', workflowId)
  const getRun = (state, runId) => own(state.runs, runId) ?? missing('Workflow run', runId)
  const editRun = (projectId, runId, fn) => write(projectId, state => {
    const run = getRun(state, runId)
    const result = fn(run, state)
    run.updatedAt = clock()
    return typeof result === 'function' ? result() : result
  })
  const freeze = async (projectId, step, execution) => {
    if (step.capability.effect === 'external' && !freezeCapability) inactive('External capability has no configuration freezer', { stepId: step.id })
    return plainWorkflowValue(
      await freezeCapability?.(projectId, snapshot(step), step.capability, execution) ?? { implementation: step.capability.version },
      'Frozen workflow capability',
    )
  }
  const detail = (state, workflowId, revisionId) => {
    const workflowRow = workflow(state, workflowId)
    const id = revisionId ?? workflowRow.latestRevisionId
    const revision = own(state.revisions, id)
    if (!revision || revision.workflowId !== workflowId) missing('Workflow revision', id)
    const revisions = Object.values(state.revisions).filter(rev => rev.workflowId === workflowId)
      .map(({ id, createdAt }) => ({ id, createdAt }))
    return snapshot({ ...workflowRow, revision, revisions })
  }
  const templateDetail = (state, templateId, revisionId) => {
    const template = own(state.templates, templateId) ?? missing('Workflow template', templateId)
    const id = revisionId ?? template.latestRevisionId
    const revision = own(state.templateRevisions, id)
    if (!revision || revision.templateId !== templateId) missing('Workflow template revision', id)
    return snapshot({ ...template, revision })
  }
  const requireAttempt = (run, stepId, attemptId) => {
    const attempt = latest(run, stepId)
    if (!attempt || attempt.id !== attemptId) conflict('Workflow attempt has changed', { stepId, attemptId })
    return attempt
  }

  return {
    async listTemplates(projectId) {
      const state = await read(projectId)
      return snapshot(Object.values(state.templates).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    },
    async getTemplate(projectId, templateId, revisionId) { return templateDetail(await read(projectId), templateId, revisionId) },
    async saveTemplate(projectId, { workflowId, workflowRevisionId, templateId, expectedRevisionId, name } = {}) {
      const checkedName = nameOf(name), current = await read(projectId), caps = await registry(projectId)
      const { revision } = detail(current, workflowId, workflowRevisionId)
      const { definition } = planWorkflow(revision.definition, caps)
      const recipe = portableTemplate(definition, caps)
      return write(projectId, state => {
        const previous = templateId === undefined ? null : templateDetail(state, templateId)
        if (previous && previous.latestRevisionId !== expectedRevisionId) conflict('Workflow template revision has changed', { templateId })
        if (!previous && expectedRevisionId !== undefined) throw invalidWorkflow('A new template does not have a base revision')
        const id = previous?.id ?? makeId('flow-template'), revisionId = makeId('flow-template-revision'), at = clock()
        state.templates[id] = { id, name: checkedName, latestRevisionId: revisionId, createdAt: previous?.createdAt ?? at, updatedAt: at }
        state.templateRevisions[revisionId] = { id: revisionId, templateId: id, ...recipe, createdAt: at,
          ...(previous ? { priorRevisionId: previous.latestRevisionId } : {}) }
        return templateDetail(state, id)
      })
    },
    async instantiateTemplate(projectId, { templateId, revisionId, name, parameters = {} } = {}) {
      const checkedName = nameOf(name), current = await read(projectId)
      const { revision } = templateDetail(current, templateId, revisionId)
      const supplied = record(parameters, 'Template parameters')
      const definition = snapshot(revision.definition)
      if (Object.keys(supplied).some(id => !definition.steps.some(step => step.id === id))) throw invalidWorkflow('Unknown template step')
      for (const step of definition.steps) {
        step.params = { ...step.params, ...record(own(supplied, step.id) ?? {}, 'Step parameters') }
        if (own(revision.missingParameters, step.id)?.some(name => !Object.hasOwn(step.params, name)))
          inactive('Template requires explicit parameters before it can be saved', { stepId: step.id })
      }
      const planned = planWorkflow(definition, await registry(projectId))
      return write(projectId, state => {
        const id = makeId('workflow'), revisionId = makeId('flow-revision'), at = clock()
        state.workflows[id] = { id, name: checkedName, latestRevisionId: revisionId, createdAt: at, updatedAt: at }
        state.revisions[revisionId] = { id: revisionId, workflowId: id, definition: planned.definition, createdAt: at,
          templateRevisionId: revision.id }
        return detail(state, id)
      })
    },
    async catalog(projectId) {
      await read(projectId)
      const entries = Object.entries(await registry(projectId))
      return entries.filter(([operation, cap]) => workflowKey(operation) && cap && cap.available !== false)
        .map(([operation, { version, effect, inputs = {}, outputs = {}, parameterFields = [], title, description }]) =>
          plainWorkflowValue({ operation, version, effect, inputs, outputs, parameterFields,
            ...(title ? { title } : {}), ...(description ? { description } : {}) }, 'Capability information'))
    },
    async list(projectId) {
      const state = await read(projectId)
      return { workflows: Object.values(state.workflows).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        runs: Object.values(state.runs).map(runRow).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
    },
    async getWorkflow(projectId, workflowId, revisionId) { return detail(await read(projectId), workflowId, revisionId) },
    async plan(projectId, { definition, targets } = {}) {
      await read(projectId)
      return planWorkflow(definition, await registry(projectId), targets)
    },
    async save(projectId, { workflowId, expectedRevisionId, name, definition } = {}) {
      const checkedName = nameOf(name)
      const planned = planWorkflow(definition, await registry(projectId))
      return write(projectId, state => {
        const previous = workflowId === undefined ? null : workflow(state, workflowId)
        if (previous && previous.latestRevisionId !== expectedRevisionId) conflict('Workflow revision has changed', { workflowId })
        if (!previous && expectedRevisionId !== undefined) throw invalidWorkflow('A new workflow does not have a base revision')
        const id = previous?.id ?? makeId('workflow'), revisionId = makeId('flow-revision'), at = clock()
        state.workflows[id] = { id, name: checkedName, latestRevisionId: revisionId, createdAt: previous?.createdAt ?? at, updatedAt: at }
        state.revisions[revisionId] = { id: revisionId, workflowId: id, definition: planned.definition, createdAt: at,
          ...(own(state.revisions, previous?.latestRevisionId)?.templateRevisionId ?
            { templateRevisionId: state.revisions[previous.latestRevisionId].templateRevisionId } : {}),
          ...(previous ? { priorRevisionId: previous.latestRevisionId } : {}) }
        return detail(state, id)
      })
    },
    async createRun(projectId, { workflowId, revisionId, targets, inputs, idempotencyKey } = {}, { verifyAdmission } = {}) {
      if (idempotencyKey !== undefined && (!workflowKey('r.' + idempotencyKey) || typeof idempotencyKey !== 'string' || !idempotencyKey))
        throw invalidWorkflow('Invalid workflow request ID')
      const stateBefore = await read(projectId)
      // Look up duplicates before consulting mutable capabilities, settings or sources.
      const request = createHash('sha256').update(jsonKey({ workflowId, revisionId, targets, inputs })).digest('hex')
      const prior = idempotencyKey !== undefined ? own(stateBefore.requests, 'r.' + idempotencyKey) : undefined
      if (prior) {
        if (prior.request !== request) conflict('Workflow request ID is already used for different inputs')
        return view(getRun(stateBefore, prior.runId))
      }
      const { revision } = detail(stateBefore, workflowId, revisionId)
      const planned = planWorkflow(revision.definition, await registry(projectId), targets)
      const selectedInputs = references(planned.requiredInputs, inputs ?? {})
      const frozenInputs = {}
      for (const [name, ref] of Object.entries(selectedInputs))
        frozenInputs[name] = workflowReference(await freezeInput(projectId, name, snapshot(ref)), planned.requiredInputs[name])
      const steps = await Promise.all(planned.steps.map(async step => ({ ...step, frozen: await freeze(projectId, step, { phase: 'admission', inputs: frozenInputs }) })))
      return write(projectId, state => {
        if (idempotencyKey !== undefined) {
          const existing = own(state.requests, 'r.' + idempotencyKey)
          if (existing) {
            if (existing.request !== request) conflict('Workflow request ID is already used for different inputs')
            return view(getRun(state, existing.runId))
          }
        }
        if (detail(state, workflowId, revisionId).revision.id !== revision.id)
          conflict('Workflow changed while its inputs were being frozen', { workflowId })
        const id = makeId('flow-run'), at = clock()
        const run = { id, workflowId, projectId, revisionId: revision.id, definition: planned.definition, steps,
          targets: planned.targets, inputs: frozenInputs, attempts: {}, control: 'enabled', createdAt: at, updatedAt: at }
        verifyAdmission?.(view(run))
        state.runs[id] = run
        if (idempotencyKey !== undefined) state.requests['r.' + idempotencyKey] = { request, runId: id }
        return view(run)
      })
    },
    async getRun(projectId, runId) { return view(getRun(await read(projectId), runId)) },
    async nextActions(projectId, runId) { return snapshot(runnable(getRun(await read(projectId), runId))) },
    async beginStep(projectId, runId, { stepId, confirmedExternal = false } = {}) {
      const runBefore = getRun(await read(projectId), runId)
      const step = runBefore.steps.find(step => step.id === stepId)
      if (!step) missing('Workflow step', stepId)
      const live = own(await registry(projectId), step.operation)
      if (!live || live.available === false || live.version !== step.capability.version || live.effect !== step.capability.effect ||
          jsonKey(live.inputs ?? {}) !== jsonKey(step.capability.inputs) || jsonKey(live.outputs ?? {}) !== jsonKey(step.capability.outputs))
        inactive('Workflow capability changed after admission', { stepId })
      if (jsonKey(await freeze(projectId, step, { phase: 'dispatch', inputs: runBefore.inputs })) !== jsonKey(step.frozen))
        inactive('Workflow configuration changed after admission', { stepId })
      return editRun(projectId, runId, run => {
        const action = runnable(run).find(action => action.stepId === stepId && action.kind === 'step')
        if (!action) conflict('Workflow step is not ready for execution', { stepId })
        if (action.explicitConfirmation && confirmedExternal !== true)
          inactive('External workflow step requires explicit confirmation', { stepId })
        const attempt = { id: makeId('flow-attempt'), state: 'running', startedAt: clock(), dispatcherGeneration,
          ...(action.explicitConfirmation ? { confirmedExternal: true } : {}) }
        run.attempts[stepId] = [attempt]
        return { action, attempt }
      })
    },
    async attachTask(projectId, runId, { stepId, attemptId, taskId } = {}) {
      if (typeof taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(taskId))
        throw invalidWorkflow('Invalid task ID')
      return editRun(projectId, runId, run => {
        const attempt = requireAttempt(run, stepId, attemptId)
        if (attempt.taskId === taskId) return attempt
        if (attempt.state !== 'running' || attempt.taskId) conflict('Workflow attempt already settled or bound', { stepId })
        attempt.taskId = taskId
        return attempt
      })
    },
    async finishStep(projectId, runId, { stepId, attemptId, state, outputs, error, taskId } = {}) {
      if (!finished.has(state)) throw invalidWorkflow('Invalid workflow attempt outcome')
      const summary = error === undefined ? undefined : plainWorkflowValue(record(error, 'Workflow error'), 'Workflow error')
      return editRun(projectId, runId, run => {
        const attempt = requireAttempt(run, stepId, attemptId)
        const step = run.steps.find(step => step.id === stepId)
        if (attempt.taskId !== undefined && taskId !== attempt.taskId) conflict('Workflow task does not match attempt', { stepId })
        if (state === 'succeeded' && step.capability.effect === 'external' && !attempt.taskId)
          conflict('External result has no recorded task', { stepId })
        const verified = state === 'succeeded' ? references(step.capability.outputs, outputs ?? {}) : undefined
        if (attempt.state !== 'running') {
          if (attempt.state === state && jsonKey(attempt.outputs) === jsonKey(verified)) return () => view(run)
          conflict('Workflow attempt already settled', { stepId })
        }
        Object.assign(attempt, { state, endedAt: clock(), ...(verified ? { outputs: verified } : {}), ...(summary ? { error: summary } : {}) })
        return () => view(run)
      })
    },
    async decide(projectId, runId, { stepId, choice, actor } = {}) {
      if (typeof actor !== 'string' || !actor || actor.length > 160) throw invalidWorkflow('Decision actor is required')
      return editRun(projectId, runId, run => {
        const action = runnable(run).find(action => action.stepId === stepId && action.kind === 'decision')
        if (!action) conflict('Decision is no longer ready', { stepId })
        if (!workflowKey(choice) || !own(action.inputs, choice)) throw invalidWorkflow('Select a valid available decision input', { stepId })
        const stamp = clock(), output = Object.keys(action.capability.outputs)[0]
        run.attempts[stepId] = [{ id: makeId('flow-attempt'), state: 'succeeded', startedAt: stamp, endedAt: stamp,
          decision: { choice, actor, seenInputs: action.inputs },
          outputs: { [output]: action.inputs[choice] } }]
        return () => view(run)
      })
    },
    async retryStep(projectId, runId, { stepId, confirmedExternal = false, idempotencyKey } = {}) {
      if (typeof idempotencyKey !== 'string' || !idempotencyKey || !workflowKey('r.' + idempotencyKey))
        throw invalidWorkflow('A valid workflow retry request ID is required')
      if (typeof confirmedExternal !== 'boolean') throw invalidWorkflow('Invalid external confirmation')
      const key = 'retry.' + idempotencyKey
      const request = createHash('sha256').update(jsonKey({ runId, stepId, confirmedExternal })).digest('hex')
      return write(projectId, state => {
        const existing = own(state.requests, key)
        if (existing) {
          if (existing.request !== request) conflict('Workflow retry request ID is already used for a different retry')
          return view(getRun(state, existing.runId))
        }
        const original = getRun(state, runId), step = original.steps.find(step => step.id === stepId)
        if (!step) missing('Workflow step', stepId)
        if (!finished.has(latest(original, stepId)?.state)) conflict('Only a settled workflow step can be rerun', { stepId })
        if (step.capability.effect === 'external' && confirmedExternal !== true)
          inactive('Rerunning an external step may repeat side effects and requires confirmation', { stepId })
        const invalidated = new Set([stepId])
        for (const candidate of original.steps)
          if (candidate.dependencies.some(dep => invalidated.has(dep))) invalidated.add(candidate.id)
        // A never-started descendant of a retained failure stays blocked;
        // it has no attempt to copy and cannot be dispatched by this retry.
        const retainedBlocked = new Set()
        for (const candidate of original.steps) {
          if (invalidated.has(candidate.id)) continue
          const attempt = latest(original, candidate.id)
          if (attempt && finished.has(attempt.state)) continue
          const blocked = candidate.dependencies.some(dep => !invalidated.has(dep) &&
            (retainedBlocked.has(dep) || ['failed', 'unknown', 'canceled'].includes(latest(original, dep)?.state)))
          if (!attempt && blocked) retainedBlocked.add(candidate.id)
          else conflict('Other retained steps must first settle', { stepId: candidate.id })
        }
        if (original.steps.some(candidate => invalidated.has(candidate.id) && latest(original, candidate.id)?.state === 'running'))
          conflict('An affected workflow step is still running', { stepId })
        const at = clock(), id = makeId('flow-run')
        const run = { ...snapshot(original), id, priorRunId: runId, rerunFromStepId: stepId, control: 'enabled', createdAt: at,
          updatedAt: at, attempts: Object.fromEntries(original.steps.filter(candidate => !invalidated.has(candidate.id) &&
            finished.has(latest(original, candidate.id)?.state)).map(candidate => [candidate.id, [{ ...snapshot(latest(original, candidate.id)), reusedFromRunId: runId }]])) }
        state.runs[id] = run
        state.requests[key] = { request, runId: id }
        return view(run)
      })
    },
    async pauseRun(projectId, runId) {
      return editRun(projectId, runId, run => {
        if (run.control !== 'canceled' && !finished.has(stateOf(run))) run.control = 'paused'
        return () => ({ ...view(run), activeTasks: taskLinks(run) })
      })
    },
    async resumeRun(projectId, runId) {
      return editRun(projectId, runId, run => {
        if (run.control === 'canceled') conflict('A canceled workflow cannot be resumed')
        run.control = 'enabled'
        return () => ({ ...view(run), activeTasks: taskLinks(run) })
      })
    },
    async cancelRun(projectId, runId) {
      return editRun(projectId, runId, run => {
        if (run.control !== 'canceled' && !finished.has(stateOf(run))) run.control = 'canceled'
        return () => ({ ...view(run), activeTasks: taskLinks(run) })
      })
    },
    async recoverUnattached(projectId, runId, { stepId, attemptId } = {}) {
      return editRun(projectId, runId, run => {
        const attempt = requireAttempt(run, stepId, attemptId)
        if (attempt.taskId || attempt.state !== 'running' || attempt.dispatcherGeneration === dispatcherGeneration)
          conflict('Only a prior dispatcher\'s unattached admission can be recovered', { stepId })
        Object.assign(attempt, { state: 'unknown', endedAt: clock(), error: { code: 'OUTCOME_UNKNOWN' } })
        return () => view(run)
      })
    },
  }
}
