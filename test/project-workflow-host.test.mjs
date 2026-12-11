import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createApp } from '../src/app.mjs'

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
    const rerun = (await invoke('retryProjectWorkflowStep', { runId: branchedId, stepId: 'structured' })).run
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
