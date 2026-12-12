import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProjectWorkflows } from '../src/project-workflows.mjs'
import { planWorkflow } from '../src/project-workflow-plan.mjs'

const caps = {
  parse: { version: 'parse@1', effect: 'local', inputs: { source: 'document' }, outputs: { parsed: 'structure' } },
  translate: { version: 'translate@1', effect: 'external', inputs: { source: 'structure' }, outputs: { translation: 'translation' },
    parameterFields: [{ name: 'strategy', type: 'enum', options: ['fast','careful'] }],
    validateParams: ({ strategy }) => ['fast', 'careful'].includes(strategy) },
  compare: { version: 'compare@1', effect: 'decision',
    inputs: { fast: 'translation', careful: 'translation' }, outputs: { selected: 'translation' } },
  exportSource: { version: 'export@1', effect: 'local', inputs: { source: 'structure' }, outputs: { artifact: 'artifact' } },
  exportTranslation: { version: 'export@1', effect: 'local', inputs: { source: 'translation' }, outputs: { artifact: 'artifact' } },
}
const source = { input: 'source' }
const from = (step, output) => ({ step, output })
const step = (id, operation, bindings, params = {}) => ({ id, operation, bindings, params })
const ref = (type, id, version = 'v1') => ({ type, id, version })
const definition = {
  inputs: { source: 'document' },
  steps: [
    step('parse', 'parse', { source }),
    step('sourceOutput', 'exportSource', { source: from('parse', 'parsed') }),
    step('fast', 'translate', { source: from('parse', 'parsed') }, { strategy: 'fast' }),
    step('careful', 'translate', { source: from('parse', 'parsed') }, { strategy: 'careful' }),
    step('choose', 'compare', { fast: from('fast', 'translation'), careful: from('careful', 'translation') }),
    step('translatedOutput', 'exportTranslation', { source: from('choose', 'selected') }),
  ],
  outputs: { source: from('sourceOutput', 'artifact'), translation: from('translatedOutput', 'artifact') },
}

function fixture() {
  const rows = new Map([['proj.1', null], ['proj.2', null]])
  const read = projectId => {
    if (!rows.has(projectId)) throw Error('not this project')
    return structuredClone(rows.get(projectId))
  }
  const repository = {
    get: read,
    transact: async (projectId, fn) => {
      const { state, result } = fn(read(projectId))
      rows.set(projectId, structuredClone(state))
      return structuredClone(result)
    },
  }
  let endpoint = 'connection.1', counter = 0
  function restart() {
    return createProjectWorkflows({ repository, capabilities: caps,
      freezeInput: async (_projectId, _name, input) => input,
      freezeCapability: (_projectId, step) => ({
        implementation: step.capability.version, ...(step.capability.effect === 'external' ? { connectionRef: endpoint } : {}),
      }),
      makeId: prefix => prefix + '.' + ++counter })
  }
  const service = restart()
  const save = () => service.save('proj.1', { name: 'Test workflow', definition })
  const start = async (targets, extra = {}) => {
    const wf = await save()
    return service.createRun('proj.1', { workflowId: wf.id, inputs: { source: ref('document', 'doc.1') }, targets, ...extra })
  }
  return { service, restart, save, start, setEndpoint: value => { endpoint = value } }
}
async function succeed(service, run, stepId, outputs, confirmedExternal = false) {
  const { attempt, action } = await service.beginStep('proj.1', run.id, { stepId, confirmedExternal })
  const taskId = '09a82c83024b440498c2cf7f62ba7cd9.' + attempt.id
  await service.attachTask('proj.1', run.id, { stepId, attemptId: attempt.id, taskId })
  const result = await service.finishStep('proj.1', run.id, { stepId, attemptId: attempt.id, taskId, state: 'succeeded', outputs })
  return { action, result }
}

test('planner checks explicit identities, strict port types/collection and cycles; target selection takes only needed ancestors', () => {
  const srcOnly = planWorkflow(definition, caps, ['source'])
  assert.deepEqual(srcOnly.steps.map(s => s.id), ['parse', 'sourceOutput'])
  assert.deepEqual(srcOnly.requiredInputs, { source: 'document' })
  assert.deepEqual(planWorkflow(definition, caps, ['translation']).steps.map(s => s.id), ['parse', 'fast', 'careful', 'choose', 'translatedOutput'])
  const bad = structuredClone(definition)
  bad.steps[1].bindings.source = source
  assert.throws(() => planWorkflow(bad, caps), /Incompatible workflow ports/)
  const multi = structuredClone(definition)
  multi.inputs.source = 'document[]'
  assert.throws(() => planWorkflow(multi, caps), /Incompatible workflow ports/)
  const cycles = structuredClone(definition)
  cycles.steps[2].bindings.source = from('fast', 'translation')
  assert.throws(() => planWorkflow(cycles, { ...caps, translate: { ...caps.translate, inputs: { source: 'translation' } } }), /cycle|Incompatible/)
  assert.throws(() => planWorkflow({
    inputs: {}, steps: [step('one', 'copy', { value: from('two', 'value') }), step('two', 'copy', { value: from('one', 'value') })],
    outputs: { end: from('one', 'value') },
  }, { copy: { version: '1', effect: 'local', inputs: { value: 'document' }, outputs: { value: 'document' } } }), /dependency cycle/)
  const untrusted = structuredClone(definition)
  untrusted.steps[0].params.command = 'not allowed'
  assert.throws(() => planWorkflow(untrusted, caps), /unsupported parameters/)
  untrusted.steps[0].params = { apiKey: 'secret' }
  assert.throws(() => planWorkflow(untrusted, caps), /private field/)
})

test('two actual topology shapes exercise persisted attempts, no translation on source-only branch and explicit selection at join', async () => {
  const { service, start, restart } = fixture()
  const run = await start(['source'])
  assert.deepEqual(run.actions.map(a => a.stepId), ['parse'])
  const parsed = ref('structure', 'struct.1')
  await succeed(service, run, 'parse', { parsed })
  const reopened = restart()
  assert.deepEqual((await reopened.nextActions('proj.1', run.id)).map(a => a.stepId), ['sourceOutput'])
  const sourceArtifact = ref('artifact', 'orig.1')
  const { result } = await succeed(reopened, run, 'sourceOutput', { artifact: sourceArtifact })
  assert.deepEqual(result.outputs, { source: sourceArtifact })
  assert.equal(result.state, 'succeeded')

  const bothBranches = await start(['translation'])
  await succeed(service, bothBranches, 'parse', { parsed })
  await assert.rejects(service.beginStep('proj.1', bothBranches.id, { stepId: 'fast' }), /explicit confirmation/)
  const fast = ref('translation', 'fast.1'), careful = ref('translation', 'careful.1')
  const results = await Promise.all([
    succeed(service, bothBranches, 'fast', { translation: fast }, true),
    succeed(service, bothBranches, 'careful', { translation: careful }, true),
  ])
  assert.deepEqual(results.map(x => x.action.inputs.source), [parsed, parsed])
  assert.equal((await service.getRun('proj.1', bothBranches.id)).state, 'waiting-decision')
  await assert.rejects(service.beginStep('proj.1', bothBranches.id, { stepId: 'translatedOutput' }), /not ready/)
  await service.decide('proj.1', bothBranches.id, { stepId: 'choose', choice: 'careful', actor: 'owner' })
  const translatedArtifact = ref('artifact', 'target.1')
  const { action } = await succeed(service, bothBranches, 'translatedOutput', { artifact: translatedArtifact })
  assert.deepEqual(action.inputs.source, careful)
  const old = await restart().getRun('proj.1', bothBranches.id)
  assert.equal(old.state, 'succeeded')
  assert.deepEqual(old.outputs, { translation: translatedArtifact })
  assert.deepEqual(old.attempts.choose[0].decision.seenInputs, { fast, careful })
})

test('workflow versions and idempotent input/transport remain isolated and fail closed on changed configuration', async () => {
  const { service, save, setEndpoint, restart } = fixture()
  const wf = await save()
  const opts = { workflowId: wf.id, revisionId: wf.revision.id, targets: ['translation'],
    inputs: { source: ref('document', 'd.1') }, idempotencyKey: 'test.request' }
  const [run, duplicate] = await Promise.all([service.createRun('proj.1', opts), service.createRun('proj.1', opts)])
  assert.equal(run.id, duplicate.id)
  const updatedDefinition = structuredClone(definition)
  updatedDefinition.steps[2].params.strategy = 'careful'
  const next = await service.save('proj.1', { workflowId: wf.id, expectedRevisionId: wf.revision.id,
    name: 'Updated', definition: updatedDefinition })
  assert.notEqual(next.revision.id, wf.revision.id)
  assert.equal(next.revisions.length, 2)
  await assert.rejects(service.save('proj.1', { workflowId: wf.id, expectedRevisionId: wf.revision.id,
    name: 'Older edit', definition }), /revision has changed/)
  const old = await restart().getRun('proj.1', run.id)
  assert.equal(old.definition.steps[2].params.strategy, 'fast')
  await assert.rejects(service.getRun('proj.2', run.id), /not found/i)

  await succeed(service, run, 'parse', { parsed: ref('structure', 's.1') })
  setEndpoint('connection.2')
  await assert.rejects(service.beginStep('proj.1', run.id, { stepId: 'fast', confirmedExternal: true }), /configuration changed/)
  assert.equal((await restart().createRun('proj.1', opts)).id, run.id)
  setEndpoint('connection.1')
  const claimed = await Promise.allSettled([
    service.beginStep('proj.1', run.id, { stepId: 'fast', confirmedExternal: true }),
    service.beginStep('proj.1', run.id, { stepId: 'fast', confirmedExternal: true }),
  ])
  assert.deepEqual(claimed.map(x => x.status).sort(), ['fulfilled', 'rejected'])
  assert.equal((await restart().nextActions('proj.1', run.id)).some(a => a.stepId === 'fast'), false)
  const { attempt } = claimed.find(x => x.status === 'fulfilled').value
  const recovered = await restart().recoverUnattached('proj.1', run.id, { stepId: 'fast', attemptId: attempt.id })
  assert.equal(recovered.attempts.fast[0].state, 'unknown')
  assert.equal(recovered.actions.some(a => a.stepId === 'fast'), false)
})

test('local rerun is derived, retains unaffected results and does not rewrite old outputs or auto-retry external steps', async () => {
  const { service, start } = fixture()
  const run = await start(['source', 'translation'])
  await succeed(service, run, 'parse', { parsed: ref('structure', 's.1') })
  await succeed(service, run, 'sourceOutput', { artifact: ref('artifact', 'a.1') })
  await succeed(service, run, 'fast', { translation: ref('translation', 't.1') }, true)
  await succeed(service, run, 'careful', { translation: ref('translation', 't.2') }, true)
  await service.decide('proj.1', run.id, { stepId: 'choose', choice: 'fast', actor: 'owner' })
  await succeed(service, run, 'translatedOutput', { artifact: ref('artifact', 'a.2') })
  const old = await service.getRun('proj.1', run.id)
  const retryRequest = { stepId: 'translatedOutput', idempotencyKey: 'retry.1' }
  const [derived, replay] = await Promise.all([
    service.retryStep('proj.1', run.id, retryRequest),
    service.retryStep('proj.1', run.id, retryRequest),
  ])
  assert.equal(derived.id, replay.id)
  assert.equal((await service.list('proj.1')).runs.filter(row => row.priorRunId === run.id).length, 1)
  await assert.rejects(service.retryStep('proj.1', run.id, { ...retryRequest, stepId: 'sourceOutput' }), /different retry/)
  await assert.rejects(service.retryStep('proj.1', run.id, { ...retryRequest, confirmedExternal: true }), /different retry/)
  await assert.rejects(service.retryStep('proj.1', run.id, { stepId: 'translatedOutput' }), /request ID is required/)
  assert.notEqual(derived.id, run.id)
  assert.equal(derived.priorRunId, run.id)
  assert.deepEqual(derived.actions.map(a => a.stepId), ['translatedOutput'])
  assert.equal(derived.attempts.choose[0].reusedFromRunId, run.id)
  const { result } = await succeed(service, derived, 'translatedOutput', { artifact: ref('artifact', 'a.3') })
  assert.deepEqual(result.outputs, { source: ref('artifact', 'a.1'), translation: ref('artifact', 'a.3') })
  assert.deepEqual(await service.getRun('proj.1', run.id), old)
  const reopened = await service.retryStep('proj.1', run.id, retryRequest)
  assert.equal(reopened.id, result.id)
  assert.equal(reopened.state, 'succeeded')
  await assert.rejects(service.retryStep('proj.1', run.id, { stepId: 'fast', idempotencyKey: 'retry.external' }), /requires confirmation/)
  const confirmed = { stepId: 'fast', idempotencyKey: 'retry.external', confirmedExternal: true }
  const paidCandidate = await service.retryStep('proj.1', run.id, confirmed)
  assert.equal((await service.retryStep('proj.1', run.id, confirmed)).id, paidCandidate.id)
  assert.deepEqual(paidCandidate.actions.map(action => action.stepId), ['fast'])
})

test('rerunning one failed branch leaves another failed branch and its unstarted export untouched', async () => {
  const { service } = fixture()
  const branches = { inputs: definition.inputs, steps: [
    ...definition.steps.filter(row => ['parse', 'fast', 'careful'].includes(row.id)),
    step('outputFast', 'exportTranslation', { source: from('fast', 'translation') }),
    step('outputCareful', 'exportTranslation', { source: from('careful', 'translation') }),
  ], outputs: { fast: from('outputFast', 'artifact'), careful: from('outputCareful', 'artifact') } }
  const wf = await service.save('proj.1', { name: 'Two output branches', definition: branches })
  const run = await service.createRun('proj.1', { workflowId: wf.id, inputs: { source: ref('document', 'doc.1') } })
  await succeed(service, run, 'parse', { parsed: ref('structure', 's.1') })
  const retryFast = () => service.retryStep('proj.1', run.id, {
    stepId: 'fast', confirmedExternal: true, idempotencyKey: 'just-fast',
  })
  for (const stepId of ['fast', 'careful']) {
    const { attempt } = await service.beginStep('proj.1', run.id, { stepId, confirmedExternal: true })
    if (stepId === 'careful') await assert.rejects(retryFast(), /retained steps must first settle/)
    await service.finishStep('proj.1', run.id, { stepId, attemptId: attempt.id, state: 'unknown' })
    if (stepId === 'fast') await assert.rejects(retryFast(), /retained steps must first settle/)
  }
  const before = await service.getRun('proj.1', run.id)
  const retry = await retryFast()
  assert.equal((await retryFast()).id, retry.id)
  assert.deepEqual(retry.actions.map(x => x.stepId), ['fast'])
  assert.equal(retry.attempts.outputCareful, undefined)
  assert.deepEqual(retry.attempts.careful[0], { ...before.attempts.careful[0], reusedFromRunId: before.id })
  await succeed(service, retry, 'fast', { translation: ref('translation', 't.1') }, true)
  const { result } = await succeed(service, retry, 'outputFast', { artifact: ref('artifact', 'a.1') })
  assert.deepEqual(result.outputs, { fast: ref('artifact', 'a.1') })
  assert.equal(result.attempts.outputCareful, undefined)
  assert.equal(result.state, 'unknown')
  assert.deepEqual(result.actions, [])
  assert.deepEqual(await service.getRun('proj.1', run.id), before)
})

test('cancel and pause prevent admission without losing an existing task link or its real completion', async () => {
  const { service, start } = fixture()
  const run = await start(['source'])
  const { attempt } = await service.beginStep('proj.1', run.id, { stepId: 'parse' })
  await service.attachTask('proj.1', run.id, { stepId: 'parse', attemptId: attempt.id, taskId: 'task.one' })
  const paused = await service.pauseRun('proj.1', run.id)
  assert.equal(paused.state, 'paused')
  assert.deepEqual(paused.activeTasks.map(a => a.taskId), ['task.one'])
  await assert.rejects(service.finishStep('proj.1', run.id, { stepId: 'parse', attemptId: attempt.id,
    taskId: 'task.other', state: 'succeeded', outputs: { parsed: ref('structure', 's.1') } }), /does not match/)
  const canceled = await service.cancelRun('proj.1', run.id)
  assert.equal(canceled.state, 'canceled')
  assert.deepEqual(canceled.actions, [])
  await service.finishStep('proj.1', run.id, { stepId: 'parse', attemptId: attempt.id, taskId: 'task.one', state: 'canceled' })
  assert.equal((await service.getRun('proj.1', run.id)).attempts.parse[0].state, 'canceled')
  await assert.rejects(service.resumeRun('proj.1', run.id), /canceled workflow/)
})

test('portable template/version does not retain private instance values or run history and restores topology after explicit binding', async () => {
  const { service, save } = fixture()
  const wf = await save()
  const template = await service.saveTemplate('proj.1', { workflowId: wf.id, name: 'Portable recipe' })
  assert.equal(template.revision.definition.steps[2].id, 'step3')
  assert.deepEqual(template.revision.definition.steps[2].params, {})
  assert.deepEqual(template.revision.missingParameters, { step3: ['strategy'], step4: ['strategy'] })
  assert.equal(JSON.stringify(template).includes(wf.id), false)
  const only = await service.listTemplates('proj.1')
  assert.equal(only[0].id, template.id)
  await assert.rejects(service.instantiateTemplate('proj.1', { templateId: template.id, name: 'Missing parameters' }), /explicit parameters/)
  const created = await service.instantiateTemplate('proj.1', { templateId: template.id, name: 'Bound copy',
    parameters: { step3: { strategy: 'fast' }, step4: { strategy: 'careful' } } })
  assert.equal(created.revision.templateRevisionId, template.revision.id)
  assert.deepEqual(planWorkflow(created.revision.definition, caps, ['target2']).steps.map(s => s.id),
    ['step1', 'step3', 'step4', 'step5', 'step6'])
  const next = await service.saveTemplate('proj.1', { workflowId: wf.id, templateId: template.id,
    expectedRevisionId: template.revision.id, name: 'Next template version' })
  assert.notEqual(next.revision.id, template.revision.id)
  assert.deepEqual((await service.getTemplate('proj.1', template.id, template.revision.id)).revision, template.revision)
})
