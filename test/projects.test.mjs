import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.mjs'

const upload = (source, extra = {}) => ({ contentBase64: Buffer.from(source).toString('base64'),
  format: 'txt', language: 'en', ...extra })

test('projects persist task and document ownership through restart without assigning older work', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-projects-'))
  const store = join(root, 'records.sqlite')
  let app
  t.after(async () => { await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  app = await createApp({ store })
  const invoke = (name, input) => app.operations.invoke(name, input)
  const old = await invoke('importDocument', upload('Previous unassigned text.'))
  const { project: alpha } = await invoke('createProject', { title: ' Alpha ' })
  const { project: beta } = await invoke('createProject', { title: 'Beta' })
  assert.equal(alpha.title, 'Alpha')
  app.tasks.scheduling = true
  const { taskId } = await invoke('importDocument', upload('Owned text.', { projectId: alpha.id }))
  assert.equal((await invoke('getProjectTask', { projectId: alpha.id, taskId })).task.projectId, alpha.id)
  assert.equal((await invoke('listProjectDocuments', { projectId: alpha.id })).items.length, 0)
  app.tasks.scheduling = false
  app.tasks.schedule()
  const completed = await app.tasks.wait(taskId)
  assert.equal(completed.state, 'succeeded', JSON.stringify(completed.error))
  const docId = completed.docId
  assert.equal((await invoke('listProjectDocuments', { projectId: alpha.id })).items[0].id, docId)
  assert.equal((await invoke('listProjectTasks', { projectId: alpha.id })).items[0].id, taskId)
  assert.deepEqual((await invoke('listProjectDocuments', { projectId: beta.id })).items, [])
  await assert.rejects(invoke('getProjectTask', { projectId: beta.id, taskId }), { code: 'NOT_FOUND' })
  await assert.rejects(invoke('addProjectDocument', { projectId: beta.id, docId }), { code: 'CONFLICT' })
  await app.dispose()
  app = await createApp({ store })
  assert.equal((await invoke('getProject', { projectId: alpha.id })).project.title, 'Alpha')
  assert.equal((await invoke('listProjectTasks', { projectId: alpha.id })).items[0].id, taskId)
  assert.equal((await invoke('listProjectDocuments', { projectId: alpha.id })).items[0].id, docId)
  assert.equal((await invoke('getDocument', { docId: old.document.id })).document.projectId, undefined)
  const { document: adopted } = await invoke('addProjectDocument', { projectId: beta.id, docId: old.document.id })
  assert.equal(adopted.id, old.document.id)
  assert.equal(adopted.projectId, beta.id)
  assert.equal((await invoke('listProjectDocuments', { projectId: beta.id })).items[0].id, old.document.id)
})

test('failed project import retains its task without a document', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-failed-'))
  let app
  t.after(async () => { await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  app = await createApp({ store: join(root, 'records.sqlite') })
  const { project } = await app.operations.invoke('createProject', { title: 'Broken input' })
  const { taskId } = await app.operations.invoke('importDocument', upload('', { projectId: project.id }))
  const task = await app.tasks.wait(taskId)
  assert.equal(task.state, 'failed')
  assert.equal((await app.operations.invoke('listProjectTasks', { projectId: project.id })).items[0].id, taskId)
  assert.deepEqual((await app.operations.invoke('listProjectDocuments', { projectId: project.id })).items, [])
})

test('startup recovers a committed unassigned import joined before its task completed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-recovery-'))
  const store = join(root, 'records.sqlite')
  let app
  t.after(async () => { await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  app = await createApp({ store })
  const a = await app.records.createProject('Joined after document commit')
  const b = await app.records.createProject('Different explicit context')
  const task = await app.records.createImportTask('Interrupted unassigned import')
  await app.records.updateTask(task.id, current => ({ ...current, state: 'running' }))
  const { document } = await app.records.importDocument({ format: 'txt', content: 'Committed source.' },
    { sourceId: 'join-before-recovery', language: 'en' }, { taskId: task.id })
  const [unit] = app.records.listUnits(document.id, { targetLang: 'zh' })
  await app.records.writeRevision(unit.id, { targetLang: 'zh', text: '保留已有草稿。', baseRevisionId: null })
  await app.operations.invoke('addProjectDocument', { projectId: a.id, docId: document.id })
  const before = structuredClone(app.records.record(document.id))
  assert.equal(app.records.getTask(task.id).state, 'running')
  assert.equal(app.records.getTask(task.id).preparedDocId, document.id)

  const matching = await app.records.createImportTask('Matching explicit context', null, a.id)
  const mismatch = await app.records.createImportTask('Different explicit context', null, b.id)
  const unassigned = await app.records.importDocument({ format: 'txt', content: 'Still unassigned.' }, { language: 'en' })
  const missingAssignment = await app.records.createImportTask('Explicit context requires membership', null, a.id)
  for (const [pending, docId] of [[matching, document.id], [mismatch, document.id], [missingAssignment, unassigned.document.id]])
    await app.records.updateTask(pending.id, current => ({ ...current, state: 'running', preparedDocId: docId }))
  await app.dispose()
  app = await createApp({ store })
  const recovered = app.records.getTask(task.id)
  assert.equal(recovered.id, task.id)
  assert.equal(recovered.state, 'succeeded')
  assert.equal(Object.hasOwn(recovered, 'projectId'), false, 'document joining must not rewrite the original task context')
  assert.equal(recovered.docId, document.id)
  assert.equal(recovered.result.document.id, document.id)
  assert.equal(recovered.result.document.projectId, a.id)
  assert.equal(recovered.result.recovered, true)
  assert.equal(recovered.stats.llmCalls, 0)
  assert.deepEqual(app.records.record(document.id), before)
  assert.ok(app.records.listProjectTasks(a.id).some(item => item.id === task.id))
  assert.equal(app.records.getTask(matching.id).state, 'succeeded')
  for (const rejected of [mismatch, missingAssignment]) {
    const failed = app.records.getTask(rejected.id)
    assert.equal(failed.state, 'failed')
    assert.match(failed.error.message, /project context mismatch/)
    assert.equal(failed.docId, undefined)
  }
  await assert.rejects(app.operations.invoke('getProjectTask', { projectId: b.id, taskId: task.id }), { code: 'NOT_FOUND' })
  assert.equal(app.records.getDocument(unassigned.document.id).projectId, undefined)
})

test('conflicting reimport never publishes a prepared destination for startup recovery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-reimport-'))
  const store = join(root, 'records.sqlite')
  let app
  t.after(async () => { await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  app = await createApp({ store })
  const project = await app.records.createProject('Existing owner')
  const source = { format: 'txt', content: 'Existing project source.' }
  const metadata = { language: 'en', sourceId: 'existing-owner' }
  const { document } = await app.records.importDocument(source, { ...metadata, projectId: project.id })
  const task = await app.records.createImportTask('Unassigned collision')
  await app.records.updateTask(task.id, current => ({ ...current, state: 'running' }))
  await assert.rejects(app.records.importDocument(source, metadata, { taskId: task.id }), { code: 'CONFLICT' })
  assert.equal(app.records.getTask(task.id).preparedDocId, undefined)
  // Simulate interruption before the caller can persist the rejected import's failure.
  await app.dispose()
  app = await createApp({ store })
  assert.equal(app.records.getTask(task.id).state, 'failed')
  assert.equal(app.records.getTask(task.id).docId, undefined)
  assert.equal(app.records.getDocument(document.id).projectId, project.id)
  assert.equal(app.records.listDocuments().length, 1)
})

test('pending document creation preserves deduplication and checks ownership before checkpointing waiters', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-pending-'))
  let app, release
  t.after(async () => { release?.(); await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  app = await createApp({ store: join(root, 'records.sqlite') })
  const project = await app.records.createProject('Concurrent source owner')
  const source = { format: 'txt', content: 'Only one document.' }
  const metadata = { language: 'en', sourceId: 'pending-owner' }
  const owner = await app.records.createImportTask('Owner', null, project.id)
  const same = await app.records.createImportTask('Same project', null, project.id)
  const foreign = await app.records.createImportTask('No project')
  const gate = new Promise(resolve => { release = resolve })
  let entered
  const started = new Promise(resolve => { entered = resolve })
  const insert = app.records.insertDocument.bind(app.records)
  const update = app.records.updateTask.bind(app.records)
  let inserts = 0
  app.records.insertDocument = async (...args) => { inserts++; return insert(...args) }
  app.records.updateTask = async (taskId, transform) => {
    if (taskId === owner.id) { entered(); await gate }
    return update(taskId, transform)
  }
  const creating = app.records.importDocument(source, { ...metadata, projectId: project.id }, { taskId: owner.id })
  await started
  const duplicate = app.records.importDocument(source, { ...metadata, projectId: project.id }, { taskId: same.id })
  const rejected = assert.rejects(app.records.importDocument(source, metadata, { taskId: foreign.id }), { code: 'CONFLICT' })
  release()
  const [first, second] = await Promise.all([creating, duplicate])
  await rejected
  assert.equal(inserts, 1)
  assert.equal(first.document.id, second.document.id)
  assert.equal(second.deduplicated, true)
  assert.equal(app.records.getTask(same.id).preparedDocId, first.document.id)
  assert.equal(app.records.getTask(foreign.id).preparedDocId, undefined)
  assert.equal(app.records.listDocuments().length, 1)
})
