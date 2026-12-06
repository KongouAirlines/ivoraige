import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Storage, StorageSqlite, StorageDomain, JobsLocal } from '../dist/dsh.mjs'
import { Records } from '../src/records.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'
import { Outputs } from '../src/outputs.mjs'
import { Parse } from '../src/parse.mjs'
import { TxtSource } from '../src/adapters/txt-source.mjs'
import { Importer } from '../src/import.mjs'
import { Tasks } from '../src/tasks.mjs'
import { OperationCatalog } from '../src/operation-catalog.mjs'
import { Operations } from '../src/operations.mjs'
import * as CoreOperations from '../src/core-operations.mjs'

async function open(store, { tasks = false } = {}) {
  const gate = inspectRetentionDomain(store)
  const ctx = new Context()
  if (tasks) {
    await ctx.plugin(Outputs)
    await ctx.plugin(Parse)
    await ctx.plugin(TxtSource)
    await ctx.plugin(JobsLocal, { maxConcurrentJobsPerOwner: 1 })
  }
  await ctx.plugin(Storage)
  await ctx.plugin(StorageSqlite, { path: store })
  await ctx.plugin(StorageDomain, { backend: 'sqlite' })
  await ctx.plugin(Records, { storageVersion: gate.version, activateRetention: gate.activateRetention,
    activatePromptTrace: gate.activatePromptTrace, activateProjects: gate.activateProjects })
  const records = ctx.get('ivoraige.records')
  await records.ready
  if (tasks) {
    await ctx.plugin(Importer)
    await ctx.plugin(Tasks)
    await ctx.get('ivoraige.tasks').ready
  }
  await ctx.plugin(OperationCatalog)
  await ctx.plugin(Operations)
  await ctx.plugin(CoreOperations)
  return { ctx, records, tasks: ctx.get('ivoraige.tasks'), operations: ctx.get('ivoraige.operations') }
}

test('project storage gate activates lazily and survives reopening the same DSH store', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-domain-'))
  const store = join(root, 'records.sqlite')
  t.after(() => rm(root, { recursive: true, force: true }))
  let { ctx, records } = await open(store)
  assert.equal(inspectRetentionDomain(store).version, 2)
  const project = await records.createProject('Scientific notes')
  assert.equal(inspectRetentionDomain(store).version, 4)
  assert.equal(records.getProject(project.id).title, 'Scientific notes')
  assert.equal(records.listProjects()[0].id, project.id)
  await ctx.fiber.dispose()
  ;({ ctx, records } = await open(store))
  assert.equal(records.getProject(project.id).title, 'Scientific notes')
  await ctx.fiber.dispose()
})

test('Records-only composition exposes task history but not detail with waiting', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-records-only-'))
  const { ctx, records, operations } = await open(join(root, 'records.sqlite'))
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const project = await records.createProject('Records without Tasks')
  const task = await records.createImportTask('Queued record', null, project.id)
  const catalog = ctx.get('ivoraige.operationCatalog')
  assert.equal(catalog.available(catalog.get('listProjectTasks')), true)
  const detail = catalog.get('getProjectTask')
  assert.equal(catalog.available(detail), false)
  assert.deepEqual(detail.requires, ['ivoraige.records', 'ivoraige.tasks'])
  assert.equal((await operations.invoke('listProjectTasks', { projectId: project.id })).items[0].id, task.id)
  for (const waitSeconds of [0, 1]) {
    await assert.rejects(operations.invoke('getProjectTask', { projectId: project.id, taskId: task.id, waitSeconds }),
      { code: 'COMPONENT_MISSING' })
  }
})

test('direct Tasks pipeline keeps failed and successful project imports distinct', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-task-'))
  let context
  t.after(async () => { await context?.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const store = join(root, 'records.sqlite')
  const { ctx, records, tasks } = await open(store, { tasks: true })
  context = ctx
  const project = await records.createProject('Task context')
  const metadata = { language: 'en', origin: 'manual', projectId: project.id }
  const bad = await tasks.importDocument({ content: '', format: 'txt' }, metadata)
  assert.equal((await tasks.wait(bad.taskId)).state, 'failed')
  assert.equal(records.listProjectDocuments(project.id).length, 0)
  assert.equal(records.listProjectTasks(project.id).length, 1)
  const good = await tasks.importDocument({ content: 'One paragraph.', format: 'txt' }, metadata)
  const completed = await tasks.wait(good.taskId)
  assert.equal(completed.state, 'succeeded', JSON.stringify(completed.error))
  assert.equal(records.listProjectDocuments(project.id)[0].id, completed.docId)
  assert.equal(records.listProjectTasks(project.id).length, 2)
  await ctx.fiber.dispose()
  const reopened = await open(store, { tasks: true })
  context = reopened.ctx
  assert.equal(reopened.records.getProjectTask(project.id, good.taskId).docId, completed.docId)
  assert.equal(reopened.records.getTask(good.taskId).result.document.id, completed.docId)
  assert.equal(reopened.records.listDocuments().length, 1)
  assert.equal(reopened.records.listTasks().filter(task => task.id === good.taskId).length, 1)
  assert.equal(reopened.records.getTask(good.taskId).stats.llmCalls, 0)
})

test('shared project operations validate IDs and return the admitted task across scoped reads', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-operations-'))
  let context
  t.after(async () => { await context?.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const { ctx, records, tasks, operations } = await open(join(root, 'records.sqlite'), { tasks: true })
  context = ctx
  const invoke = (name, input) => operations.invoke(name, input)
  assert.ok((await invoke('capabilities')).features.includes('projects'))
  await assert.rejects(invoke('createProject', { title: ' ' }), { code: 'INVALID_ARGUMENT' })
  const { project } = await invoke('createProject', { title: 'Protocol project' })
  assert.equal((await invoke('listProjects', {})).items[0].id, project.id)
  tasks.scheduling = true
  const input = { contentBase64: Buffer.from('Shared operation source.').toString('base64'), format: 'txt', language: 'en' }
  await assert.rejects(invoke('importDocument', { ...input, projectId: 'missing' }), { code: 'NOT_FOUND' })
  await assert.rejects(invoke('importDocument', { ...input, projectId: '' }), { code: 'INVALID_ARGUMENT' })
  assert.equal(records.listTasks().length, 0)
  const admission = await invoke('importDocument', { ...input, projectId: project.id, background: false })
  assert.ok(admission.taskId)
  assert.equal(admission.document, undefined)
  const { operations: capabilities } = await invoke('capabilities')
  assert.equal(capabilities.find(item => item.id === 'getProjectTask').available, true)
  assert.equal((await invoke('getProjectTask', { projectId: project.id, taskId: admission.taskId })).task.projectId, project.id)
  assert.deepEqual((await invoke('listProjectDocuments', { projectId: project.id })).items, [])
  tasks.scheduling = false
  const waiting = invoke('getProjectTask', { projectId: project.id, taskId: admission.taskId, waitSeconds: 5 })
  tasks.schedule()
  const { task } = await waiting
  assert.equal(task.state, 'succeeded')
  assert.equal((await invoke('listProjectDocuments', { projectId: project.id })).items[0].id, task.result.document.id)
})

test('canceled queued project import has no invented document', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-cancel-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { ctx, records, tasks } = await open(join(root, 'records.sqlite'), { tasks: true })
  const project = await records.createProject('Cancel context')
  tasks.scheduling = true
  const { taskId } = await tasks.importDocument({ content: 'Never parsed.', format: 'txt' },
    { language: 'en', origin: 'manual', projectId: project.id })
  const task = await tasks.cancel(taskId)
  assert.equal(task.state, 'canceled')
  assert.equal(records.getTask(taskId).projectId, project.id)
  assert.equal(records.listProjectDocuments(project.id).length, 0)
  await ctx.fiber.dispose()
})

test('document identity is only adopted explicitly; project imports cannot cross ownership', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-membership-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = join(root, 'records.sqlite')
  let { ctx, records } = await open(store)
  const alpha = await records.createProject('Alpha')
  const beta = await records.createProject('Beta')
  const parsed = { format: 'txt', title: 'Text', sourceAdapterId: 'txt', sourceAdapterVersion: '1',
    bindingSchemaVersion: 1, units: [{ kind: 'body', sourceText: 'Source', translatable: true }],
    chapters: [], resources: [], sourceBinding: { adapterId: 'txt' }, availableOutputs: [] }
  const metadata = { sourceId: 'same-source', language: 'en', origin: 'manual' }
  const first = await records.persistParsed({}, metadata, parsed)
  const oldTask = await records.createImportTask('Earlier import', null)
  await records.updateTask(oldTask.id, current => ({ ...current, state: 'succeeded', docId: first.document.id }))
  assert.equal(first.document.projectId, undefined)
  await assert.rejects(records.persistParsed({}, { ...metadata, projectId: alpha.id }, parsed), { code: 'CONFLICT' })
  const adopted = await records.addDocumentToProject(alpha.id, first.document.id)
  assert.equal(adopted.id, first.document.id)
  assert.equal(adopted.sourceId, first.document.sourceId)
  assert.equal(records.listProjectDocuments(alpha.id).length, 1)
  const same = await records.persistParsed({}, { ...metadata, projectId: alpha.id }, parsed)
  assert.equal(same.deduplicated, true)
  assert.equal(same.document.id, first.document.id)
  await assert.rejects(records.persistParsed({}, { ...metadata, projectId: beta.id }, parsed), { code: 'CONFLICT' })
  await assert.rejects(records.addDocumentToProject(beta.id, first.document.id), { code: 'CONFLICT' })
  const task = await records.createImportTask('Broken recovery', null, beta.id)
  await records.updateTask(task.id, current => ({ ...current, state: 'running', preparedDocId: first.document.id }))
  const recovered = await records.recoverImportTask(task.id)
  assert.equal(recovered.state, 'failed')
  assert.equal(records.getDocument(first.document.id).projectId, alpha.id)
  assert.equal(records.listProjectDocuments(beta.id).length, 0)
  await ctx.fiber.dispose()
  ;({ ctx, records } = await open(store))
  assert.equal(records.getDocument(first.document.id).projectId, alpha.id)
  assert.equal(records.getTask(oldTask.id).projectId, undefined)
  assert.ok(records.listProjectTasks(alpha.id).some(task => task.id === oldTask.id))
  t.mock.method(records, 'listTasks', () => { assert.fail('A single task lookup must not scan task history') })
  assert.equal(records.getProjectTask(alpha.id, oldTask.id).docId, adopted.id)
  assert.equal(records.getProjectTask(beta.id, task.id).projectId, beta.id)
  assert.throws(() => records.getProjectTask(beta.id, oldTask.id), { code: 'NOT_FOUND' })
  await ctx.fiber.dispose()
})

test('failure to update project recency does not undo or hide committed imports or joins', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-recency-'))
  const store = join(root, 'records.sqlite')
  let context
  t.after(async () => { await context?.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const { ctx, records, tasks, operations } = await open(store, { tasks: true })
  context = ctx
  const invoke = (name, input) => operations.invoke(name, input)
  const upload = content => ({ contentBase64: Buffer.from(content).toString('base64'), format: 'txt', language: 'en' })
  const legacy = await invoke('importDocument', upload('Join me later.'))
  const { project } = await invoke('createProject', { title: 'Recency can lag' })
  const recency = t.mock.method(records.projectTable, 'update', async () => { throw new Error('injected recency failure') })

  const { taskId } = await invoke('importDocument', { ...upload('Still admitted and parsed.'), projectId: project.id })
  assert.ok(taskId)
  const task = await tasks.wait(taskId)
  assert.equal(task.state, 'succeeded', JSON.stringify(task.error))
  assert.equal(task.result.document.projectId, project.id)
  const joined = await records.addDocumentToProject(project.id, legacy.document.id)
  assert.equal(joined.id, legacy.document.id)
  assert.equal(joined.projectId, project.id)
  assert.equal(records.getProject(project.id).updatedAt, project.updatedAt)
  assert.equal(recency.mock.callCount(), 3, 'admission, document commit and explicit join hit the injected failure')

  await context.fiber.dispose()
  context = null
  const reopened = await open(store)
  context = reopened.ctx
  assert.equal(reopened.records.getProjectTask(project.id, taskId).state, 'succeeded')
  assert.deepEqual(reopened.records.listProjectDocuments(project.id).map(document => document.id).sort(),
    [task.docId, legacy.document.id].sort())
})
