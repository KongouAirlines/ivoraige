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

test('real workflow exposes the configured destination, rejects stale consent and exports without extra model calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-flow-provider-'))
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push(JSON.parse(body))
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
  } finally {
    await app?.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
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
