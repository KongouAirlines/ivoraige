import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApp } from '../src/app.mjs'
import { serve } from '../src/http.mjs'

const input = { input: 'document' }
const artifact = step => ({ step, output: 'artifact' })
const source = (id, format) => ({ id, operation: 'sourceExport', bindings: { document: input }, params: { format } })
const one = { inputs: { document: 'document' }, steps: [source('extract', 'md')],
  outputs: { output: artifact('extract') } }
const branched = { inputs: { document: 'document' }, steps: [source('markdown', 'md'), source('structured', 'json'),
  { id: 'review', operation: 'chooseOutput', bindings: { first: artifact('markdown'), second: artifact('structured') } }],
  outputs: { output: artifact('review') } }

async function until(call, predicate) {
  for (let i = 0; i < 120; ++i) {
    const value = await call()
    if (predicate(value)) return value
    if (['failed', 'unknown', 'canceled'].includes(value?.state)) assert.fail(JSON.stringify(value))
    await sleep(12)
  }
  assert.fail('Workflow did not reach its expected state')
}

test('project workflow drives the real Tasks queue without model; branching and resume preserve true artifacts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-flow-host-'))
  const store = join(dir, 'records.sqlite')
  let app
  try {
    app = await createApp({ store, mcp: false, entries: { http: false } })
    const project = (await app.operations.invoke('createProject', { title: 'Source without model' })).project
    const other = (await app.operations.invoke('createProject', { title: 'Other project' })).project
    const projectId = project.id
    const invoke = (name, params = {}) => app.operations.invoke(name, { projectId, ...params })
    const imported = await app.tasks.importDocument({ content: 'The library is open.\n\nSecond paragraph.', format: 'txt' },
      { projectId, language: 'en', origin: 'manual' }, { wait: true })
    const docId = (await app.tasks.wait(imported.taskId)).docId
    const inputs = { document: { type: 'document', id: docId, version: 'current' } }
    const first = (await invoke('saveProjectWorkflow', { name: 'Source only', definition: one })).workflow
    const second = (await invoke('saveProjectWorkflow', { name: 'Two export candidates', definition: branched })).workflow
    await assert.rejects(app.operations.invoke('startProjectWorkflowRun', { projectId: other.id, workflowId: first.id, inputs }),
      { code: 'NOT_FOUND' })
    const catalog = await invoke('listProjectWorkflowCapabilities')
    assert.ok(catalog.capabilities.some(x => x.operation === 'sourceExport'))
    const firstParams = { workflowId: first.id, inputs, idempotencyKey: 'source-once' }
    const firstRunId = (await invoke('startProjectWorkflowRun', firstParams)).run.id
    assert.equal((await invoke('startProjectWorkflowRun', firstParams)).run.id, firstRunId)
    const get = runId => () => invoke('getProjectWorkflowRun', { runId }).then(x => x.run)
    const done = await until(get(firstRunId), x => x.state === 'succeeded')
    const firstArtifact = done.outputs.output
    const firstRow = app.records.listArtifacts(docId).find(x => x.id === firstArtifact.id)
    assert.match(await readFile(firstRow.path, 'utf8'), /The library is open/)
    assert.notEqual(done.inputs.document.version, 'current')
    assert.equal(app.records.getProjectTask(projectId, done.attempts.extract[0].taskId).kind, 'export')

    const branchedId = (await invoke('startProjectWorkflowRun', { workflowId: second.id, inputs })).run.id
    const waiting = await until(get(branchedId), x => x.state === 'waiting-decision')
    assert.deepEqual(Object.keys(waiting.availableActions.decisions[0].choices), ['first', 'second'])
    await app.dispose()
    app = await createApp({ store, mcp: false, entries: { http: false } })
    assert.equal((await get(branchedId)()).state, 'waiting-decision')
    const chosen = (await invoke('decideProjectWorkflowStep', { runId: branchedId, stepId: 'review', choice: 'second' })).run
    assert.equal(chosen.state, 'succeeded')
    const selected = app.records.listArtifacts(docId).find(x => x.id === chosen.outputs.output.id)
    assert.equal(JSON.parse(await readFile(selected.path, 'utf8')).contentMode, 'source')
    const rerun = (await invoke('retryProjectWorkflowStep', { runId: branchedId, stepId: 'structured', idempotencyKey: 'redo-structured' })).run
    const rerunWaiting = await until(get(rerun.id), x => x.state === 'waiting-decision')
    assert.equal(rerunWaiting.attempts.markdown[0].taskId, waiting.attempts.markdown[0].taskId)
    assert.notEqual(rerunWaiting.attempts.structured[0].taskId, waiting.attempts.structured[0].taskId)
    assert.equal((await get(branchedId)()).outputs.output.id, selected.id)
    assert.equal(app.records.listProjectTasks(projectId).filter(x => x.kind === 'translate').length, 0)
  } finally {
    await app?.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a transient workflow link failure repairs the exact admitted Task in the same owner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-flow-link-'))
  let app
  try {
    app = await createApp({ store: join(dir, 'records.sqlite'), mcp: false, entries: { http: false } })
    const projectId = (await app.records.createProject('Link failure')).id
    const host = app.ctx.get('ivoraige.projectWorkflow')
    const importResult = await app.tasks.importDocument({ content: 'One source.', format: 'txt' },
      { projectId, language: 'en', origin: 'manual' })
    const docId = (await app.tasks.wait(importResult.taskId)).docId
    const { id: workflowId } = await host.flows.save(projectId, { name: 'Test link recovery', definition: one })
    const start = { workflowId, inputs: { document: { type: 'document', id: docId, version: 'current' } },
      idempotencyKey: 'start-with-link-error' }
    const realAttach = host.flows.attachTask
    let failed = false
    host.flows.attachTask = (...args) => {
      if (!failed) { failed = true; throw new Error('synthetic SQLite link write failure') }
      return realAttach(...args)
    }
    await assert.rejects(host.start(projectId, start), /not confirmed/)
    const runId = (await host.flows.list(projectId)).runs[0].id
    const [{ id: admittedTaskId }] = app.records.listProjectTasks(projectId).filter(x => x.kind === 'export')
    assert.equal((await host.start(projectId, start)).id, runId)
    await host.resume(projectId, runId, {})
    const done = await until(() => host.get(projectId, runId), x => x.state === 'succeeded')
    assert.equal(done.attempts.extract[0].taskId, admittedTaskId)
    assert.equal(app.records.listProjectTasks(projectId).filter(x => x.kind === 'export').length, 1)
  } finally {
    await app?.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('real workflow guards destinations, exports without model, and retries only the selected failed branch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-flow-provider-'))
  const requests = []
  let failNext = 0
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push(JSON.parse(body))
    if (failNext > 0) {
      failNext--
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'fixture rejection' } }))
      return
    }
    const events = [
      { choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: '受控译文。' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
  })
  let app
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
    const provider = { apiKeyEnv: 'IVORAIGE_WORKFLOW_TEST_KEY', api: 'openai-completions',
      baseURL: endpoint, models: [{ id: 'test-model', contextWindow: 8192, maxTokens: 512 }] }
    app = await createApp({ store: join(dir, 'records.sqlite'), mcp: false, entries: { http: false },
      translation: { provider: 'local', model: 'test-model', providers: { local: provider } } })
    await app.ctx.get('credentials').set('IVORAIGE_WORKFLOW_TEST_KEY', 'workflow-fixture-only')
    const projectId = (await app.records.createProject('Verified destination')).id
    const invoke = (name, params = {}) => app.operations.invoke(name, { projectId, ...params })
    const importResult = await app.tasks.importDocument({ content: 'The library opens at nine.', format: 'txt' },
      { projectId, language: 'en', origin: 'manual' })
    const docId = (await app.tasks.wait(importResult.taskId)).docId
    const flow = { inputs: { document: 'document' }, steps: [
      { id: 'translate', operation: 'directTranslate', bindings: { document: input }, params: { targetLang: 'zh-CN' } },
      { id: 'export', operation: 'directExport', bindings: { translation: { step: 'translate', output: 'translation' } }, params: { format: 'md' } },
    ], outputs: { output: artifact('export') } }
    const { workflow } = await invoke('saveProjectWorkflow', { name: 'Translate and export', definition: flow })
    const { plan } = await invoke('planProjectWorkflow', { workflowId: workflow.id, revisionId: workflow.revision.id })
    assert.deepEqual(plan.externalDestinations, [{ stepId: 'translate', model: 'test-model', endpoint }])
    assert.equal(requests.length, 0)
    const params = { workflowId: workflow.id, revisionId: workflow.revision.id,
      inputs: { document: { type: 'document', id: docId, version: 'current' } },
      idempotencyKey: 'model-workflow', confirmedExternal: true, consentToken: plan.consentToken }
    await assert.rejects(invoke('startProjectWorkflowRun', { ...params, confirmedExternal: false, consentToken: undefined }),
      { code: 'PRECONDITION_FAILED' })
    assert.equal((await invoke('listProjectWorkflows')).runs.length, 0, 'refused confirmation must not create a history entry')
    provider.baseURL = endpoint + '/changed'
    await assert.rejects(invoke('startProjectWorkflowRun', params), { code: 'PRECONDITION_FAILED' })
    assert.equal(requests.length, 0)
    assert.equal((await invoke('listProjectWorkflows')).runs.length, 0)
    provider.baseURL = endpoint
    const { run } = await invoke('startProjectWorkflowRun', params)
    const done = await until(() => invoke('getProjectWorkflowRun', { runId: run.id }).then(x => x.run),
      value => value.state === 'succeeded')
    assert.equal(requests.length, 1)
    const output = app.records.listArtifacts(docId).find(row => row.id === done.outputs.output.id)
    assert.match(await readFile(output.path, 'utf8'), /受控译文/)
    assert.equal(output.contentMode, 'direct-translation')
    assert.equal((await invoke('startProjectWorkflowRun', params)).run.id, run.id)
    assert.equal(requests.length, 1)

    // Both independent branches fail, then only one is selected for retry.
    const branches = ['zh-CN', 'ja'].flatMap((targetLang, i) => [
      { id: 'translate' + i, operation: 'directTranslate', bindings: { document: input }, params: { targetLang } },
      { id: 'output' + i, operation: 'directExport',
        bindings: { translation: { step: 'translate' + i, output: 'translation' } }, params: { format: 'md' } },
    ])
    const split = (await invoke('saveProjectWorkflow', { name: 'Independent languages', definition: {
      inputs: flow.inputs, steps: branches, outputs: { chinese: artifact('output0'), japanese: artifact('output1') },
    } })).workflow
    const selector = { workflowId: split.id, revisionId: split.revision.id }
    const preview = (await invoke('planProjectWorkflow', selector)).plan
    failNext = 2
    const failedRun = (await invoke('startProjectWorkflowRun', { ...selector, inputs: params.inputs,
      confirmedExternal: true, consentToken: preview.consentToken })).run
    const readRun = runId => () => invoke('getProjectWorkflowRun', { runId }).then(x => x.run)
    const before = await until(readRun(failedRun.id), value => value.state === 'unknown')
    assert.deepEqual(before.availableActions.retryStepIds, ['translate0', 'translate1'])
    assert.equal(requests.length, 3)
    const retry = (await invoke('retryProjectWorkflowStep', { runId: failedRun.id, stepId: 'translate0',
      confirmedExternal: true, idempotencyKey: 'just-chinese' })).run
    const partial = await until(readRun(retry.id), value => value.state === 'unknown' && value.outputs.chinese)
    assert.equal(requests.length, 4)
    assert.deepEqual(Object.keys(partial.outputs), ['chinese'])
    assert.equal(partial.attempts.translate1[0].taskId, before.attempts.translate1[0].taskId)
    assert.equal(partial.attempts.translate1[0].state, 'unknown')
    assert.equal(partial.attempts.output1, undefined)
    assert.deepEqual(await readRun(failedRun.id)(), before)
  } finally {
    await app?.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

async function pausedWorkflow(t, { attachTerms = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-flow-replay-'))
  const secondRequested = Promise.withResolvers()
  const release = Promise.withResolvers()
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const { messages } = JSON.parse(body)
    const payload = JSON.parse(messages.at(-1).content)
    requests.push(payload)
    if (requests.length === 2) { secondRequested.resolve(); await release.promise }
    const choice = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] })
    const events = [choice({ role: 'assistant' }), choice({ content: payload.terminology?.[0]?.target ?? '无术语' }), choice({}, 'stop')]
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
  })
  let app
  t.after(async () => {
    release.resolve()
    try { await app?.dispose() } finally {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await rm(dir, { recursive: true, force: true })
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const provider = { apiKeyEnv: 'IVORAIGE_WORKFLOW_TEST_KEY', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
    models: [{ id: 'test-model', contextWindow: 8192, maxTokens: 512 }] }
  app = await createApp({ store: join(dir, 'records.sqlite'), mcp: false, entries: { http: false },
    translation: { provider: 'local', model: 'test-model', providers: { local: provider } } })
  await app.ctx.get('credentials').set('IVORAIGE_WORKFLOW_TEST_KEY', 'workflow-fixture-only')
  const projectId = (await app.records.createProject('Frozen glossary replay')).id
  const invoke = (name, params = {}) => app.operations.invoke(name, { projectId, ...params })
  const { taskId: importId } = await app.tasks.importDocument({
    content: 'The lens is clean.\n\nAdjust the lens.\n\nTest the lens.', format: 'txt',
  }, { projectId, language: 'en', origin: 'manual' })
  const { docId } = await app.tasks.wait(importId)
  const terms = app.ctx.get('ivoraige.projectTerms')
  const entry = target => ({ source: 'lens', target, sourceLanguage: 'en', targetLanguage: 'zh-CN',
    category: 'general', status: 'confirmed' })
  const library = await terms.saveLibrary({ name: 'Fixture glossary', entries: [entry('旧透镜')] })
  if (attachTerms) await terms.setProjectTerms({ projectId, libraryIds: [library.libraryId] })
  const definition = { inputs: { document: 'document' }, steps: [
    { id: 'translate', operation: 'directTranslate', bindings: { document: input }, params: { targetLang: 'zh-CN' } },
  ], outputs: { output: { step: 'translate', output: 'translation' } } }
  const { workflow } = await invoke('saveProjectWorkflow', { name: 'Translation replay fixture', definition })
  const selection = { workflowId: workflow.id, revisionId: workflow.revision.id }
  const { plan } = await invoke('planProjectWorkflow', selection)
  const params = { ...selection, inputs: { document: { type: 'document', id: docId, version: 'current' } },
    idempotencyKey: 'translation-replay-fixture', confirmedExternal: true, consentToken: plan.consentToken }
  const { run } = await invoke('startProjectWorkflowRun', params)
  const [{ taskId }] = run.attempts.translate
  const get = () => invoke('getProjectWorkflowRun', { runId: run.id }).then(x => x.run)
  await Promise.race([secondRequested.promise, app.tasks.wait(taskId).then(task => {
    assert.fail(`Task completed before the second request could be paused: ${JSON.stringify(task.error)}`)
  })])
  assert.equal(app.records.getTask(taskId).checkpoints.length, 1)
  const pausing = app.tasks.pause(taskId)
  // The pause request should be observed before the in-flight unit finishes.
  await Promise.resolve()
  release.resolve()
  const paused = await pausing
  assert.equal(paused.state, 'paused')
  assert.equal(paused.checkpoints.length, 2)
  await until(get, value => value.state === 'paused')
  await terms.saveLibrary({ libraryId: library.libraryId, expectedRevisionId: library.revisionId,
    name: library.name, entries: [entry('新透镜')] })
  if (!attachTerms) await terms.setProjectTerms({ projectId, libraryIds: [library.libraryId] })
  return { app, requests, projectId, docId, invoke, selection, params, run, taskId, get, paused }
}

test('same start request recovers the admitted run after glossary revision without dispatch or fresh consent', { timeout: 15000 }, async t => {
  const { app, requests, projectId, invoke, selection, params, run, taskId } = await pausedWorkflow(t)
  const { plan: current } = await invoke('planProjectWorkflow', selection)
  assert.notEqual(current.consentToken, params.consentToken)
  for (const auth of [params, { ...params, consentToken: current.consentToken }]) {
    const { run: replay } = await invoke('startProjectWorkflowRun', auth)
    assert.equal(replay.id, run.id)
    assert.equal(replay.state, 'paused')
    assert.equal(replay.attempts.translate[0].taskId, taskId)
  }
  await assert.rejects(invoke('startProjectWorkflowRun', { ...params, inputs: {
    document: { ...params.inputs.document, version: 'different' },
  } }), { code: 'CONFLICT' })
  await assert.rejects(invoke('startProjectWorkflowRun', { ...params, idempotencyKey: 'new-translation-request' }),
    { code: 'PRECONDITION_FAILED' })
  assert.equal((await invoke('listProjectWorkflows')).runs.length, 1)
  assert.equal(app.records.listProjectTasks(projectId).filter(task => task.kind === 'translate').length, 1)
  assert.equal(requests.length, 2)
})

for (const attachTerms of [true, false]) {
  test(`resuming a checkpointed workflow preserves ${attachTerms ? 'its original' : 'no mounted'} terms`, { timeout: 15000 }, async t => {
    const { app, requests, docId, invoke, run, taskId, get, paused } = await pausedWorkflow(t, { attachTerms })
    await invoke('resumeProjectWorkflowRun', { runId: run.id, confirmedExternal: true })
    const completed = await until(get, value => value.state === 'succeeded')
    assert.equal(completed.attempts.translate[0].taskId, taskId)
    const task = app.records.getTask(taskId)
    assert.equal(task.checkpoints.length, 3)
    assert.deepEqual(task.checkpoints.slice(0, 2), paused.checkpoints)
    const expected = attachTerms ? '旧透镜' : undefined
    assert.deepEqual(requests.map(row => row.terminology?.[0]?.target), [expected, expected, expected])
    assert.ok(app.records.getDirectTranslation(docId, taskId).items.every(row => row.text === (expected ?? '无术语')))
  })
}

test('refusing resume leaves a checkpointed workflow and its task paused', { timeout: 15000 }, async t => {
  const { app, requests, invoke, run, taskId, get, paused } = await pausedWorkflow(t)
  const before = await get()
  await assert.rejects(invoke('resumeProjectWorkflowRun', { runId: run.id, confirmedExternal: false }),
    { code: 'PRECONDITION_FAILED' })
  assert.deepEqual(await get(), before)
  assert.deepEqual(app.records.getTask(taskId), paused)
  assert.equal(requests.length, 2)
})

test('a task refusing admission cannot enable a paused run', async t => {
  const { app, requests, invoke, run, get } = await pausedWorkflow(t)
  const count = requests.length
  t.mock.method(app.tasks, 'resume', async () => { throw Error('checkpoint refused') })
  await assert.rejects(invoke('resumeProjectWorkflowRun', { runId: run.id, confirmedExternal: true }), /checkpoint refused/)
  assert.equal((await get()).control, 'paused')
  assert.equal(requests.length, count)
  await invoke('cancelProjectWorkflowRun', { runId: run.id })
  assert.equal((await get()).attempts.translate.at(-1).state, 'canceled')
})

test('canceling a paused workflow settles its task attempt without an active watcher', { timeout: 15000 }, async t => {
  const { app, requests, invoke, run, taskId, get, paused } = await pausedWorkflow(t)
  await invoke('cancelProjectWorkflowRun', { runId: run.id })
  const stored = await get()
  assert.equal(stored.state, 'canceled')
  assert.equal(stored.attempts.translate[0].taskId, taskId)
  assert.equal(stored.attempts.translate[0].state, 'canceled')
  const task = app.records.getTask(taskId)
  assert.equal(task.state, 'canceled')
  assert.deepEqual(task.checkpoints, paused.checkpoints)
  await invoke('cancelProjectWorkflowRun', { runId: run.id })
  await assert.rejects(invoke('resumeProjectWorkflowRun', { runId: run.id, confirmedExternal: true }), /canceled workflow/)
  assert.equal(requests.length, 2)
})

test('owner-scoped HTTP can plan and run an actual source workflow without exposing it to anonymous callers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-flow-http-'))
  let app, http
  try {
    app = await createApp({ store: join(dir, 'records.sqlite'), mcp: false, entries: { http: false } })
    const project = await app.records.createProject('Authorized source')
    const alien = await app.records.createProject('Not the owner of this document')
    const admitted = await app.tasks.importDocument({ content: 'Project source exported by HTTP.', format: 'txt' },
      { projectId: project.id, language: 'en', origin: 'manual' })
    const docId = (await app.tasks.wait(admitted.taskId)).docId
    // Use the existing caller-owned HTTP contract to test route mapping to the
    // real operations; resident cookie/CSRF pairing keeps its own coverage.
    http = await serve({ operations: app.operations, operationCatalog: app.operationCatalog },
      { port: 0, authorizeOwner: req => req.headers.authorization === 'Bearer fixture-owner' })
    const route = `/api/projects/${project.id}`
    assert.equal((await fetch(http.url + route + '/workflows')).status, 401)
    const request = async (path, body) => {
      const response = await fetch(http.url + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: 'Bearer fixture-owner', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      assert.equal(response.status, 200, await response.clone().text())
      return response.json()
    }
    const { workflow } = await request(route + '/workflows', { name: 'HTTP source', definition: one })
    const { plan } = await request(route + '/workflows/' + workflow.id + '/plan', {})
    assert.deepEqual(plan.requiredInputs, { document: 'document' })
    assert.deepEqual(plan.externalDestinations, [])
    const { run } = await request(route + '/workflows/' + workflow.id + '/runs',
      { inputs: { document: { type: 'document', id: docId, version: 'current' } } })
    const view = await until(() => request(route + '/runs/' + run.id).then(x => x.run), x => x.state === 'succeeded')
    assert.equal(view.outputs.output.type, 'artifact')
    assert.equal((await fetch(http.url + '/api/projects/' + alien.id + '/runs/' + run.id,
      { headers: { authorization: 'Bearer fixture-owner' } })).status, 404)
    assert.equal(app.records.listProjectTasks(project.id).filter(task => task.kind === 'translate').length, 0)
  } finally {
    await http?.close()
    await app?.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
