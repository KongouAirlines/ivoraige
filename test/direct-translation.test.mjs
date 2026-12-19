import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-direct-'))
  const store = join(directory, 'records.sqlite')
  let app, label = '初稿', beforeResult
  const calls = []
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    preflight() {}
    async translate({ basis }) {
      calls.push(basis.sourceText)
      if (beforeResult) await beforeResult()
      return { text: label === null ? basis.sourceText : label + '：' + basis.sourceText, modelId: 'fixture', promptVersion: 'direct-v1' }
    }
  }
  async function start() {
    app = await createApp({ store })
    await app.ctx.plugin(Model)
  }
  await start()
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  return { get app() { return app }, calls, setLabel(value) { label = value },
    hold(callback) { beforeResult = callback },
    async restart() { await app.dispose(); await start() } }
}

const translation = (app, docId, taskId, paging = {}) =>
  app.operations.invoke('listDirectTranslationUnits', { docId, translationTaskId: taskId, ...paging })

test('a successful request echo does not complete first translation, an actual result survives restart', async t => {
  const f = await fixture(t)
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'Open the window.' },
    { language: 'en' })
  assert.equal(f.app.records.hasDirectTranslation(), false)
  for (const label of [null, '译文']) {
    f.setLabel(label)
    const { taskId } = await f.app.tasks.submit(document.id, { mode: 'direct', targetLang: 'zh-CN' })
    assert.equal((await f.app.tasks.wait(taskId)).state, 'succeeded')
    assert.equal(f.app.records.hasDirectTranslation(), !!label)
  }
  await f.restart()
  assert.equal(f.app.records.hasDirectTranslation(), true)
})

test('whole-document direct translation reopens and exports a pinned run without changing manual acceptance', async t => {
  const f = await fixture(t)
  const { project } = await f.app.operations.invoke('createProject', { title: 'Book' })
  const { document } = await f.app.records.importDocument({
    format: 'md', title: 'Sample Book',
    content: ['# First chapter', 'Open the window.', '```js', 'const x = 1;', '```', 'Close the door.',
      ...Array.from({ length: 50 }, (_, i) => 'Body paragraph ' + (i + 1) + '.'), ''].join('\n\n'),
  }, { language: 'en', projectId: project.id, sourceId: 'book:1' })
  const { document: other } = await f.app.records.importDocument({
    format: 'txt', content: 'A different source.',
  }, { language: 'en' })
  const { id: unitId } = f.app.records.listUnits(document.id, { targetLang: 'zh' }).find(unit => unit.translatable)
  const draft = await f.app.records.writeRevision(unitId, { targetLang: 'zh', text: '人工审阅', baseRevisionId: null })
  await f.app.records.acceptRevision(draft.id, { expectedAcceptedRevisionId: null })
  const { taskId } = await f.app.operations.invoke('translate', { docId: document.id, mode: 'direct', targetLang: 'zh' })
  const task = await f.app.tasks.wait(taskId)
  assert.equal(task.state, 'succeeded', task.error?.message)
  assert.equal(task.progress.done, document.translatableCount)
  assert.equal(f.calls.length, document.translatableCount)
  assert.equal(f.app.records.getUnit(unitId, { targetLang: 'zh' }).accepted.id, draft.id)
  assert.deepEqual(f.app.records.listRevisions(unitId, { targetLang: 'zh' }).map(row => row.id), [draft.id])
  assert.equal((await f.app.operations.invoke('getProjectTask', { projectId: project.id, taskId })).task.mode, 'direct')
  await assert.rejects(translation(f.app, other.id, taskId), { code: 'NOT_FOUND' })
  await assert.rejects(f.app.records.acceptRevision(task.checkpoints[0].revisionId, { expectedAcceptedRevisionId: draft.id }),
    { code: 'PRECONDITION_FAILED' })

  await f.restart()
  // The API must not resolve or copy revisions outside the requested window.
  const ownership = f.app.records.ownership.revisions
  const get = ownership.get
  let revisionLookups = 0
  ownership.get = function (id) { revisionLookups++; return get.call(this, id) }
  let first
  try { first = await translation(f.app, document.id, taskId, { limit: 1 }) }
  finally { delete ownership.get }
  assert.equal(revisionLookups, 1)
  assert.equal(first.targetLang, 'zh')
  assert.equal(first.items.length, 1)
  assert.match(first.items[0].text, /初稿/)
  assert.ok(first.nextCursor)
  const second = await translation(f.app, document.id, taskId, { cursor: first.nextCursor })
  assert.equal(second.items.length + 1, document.unitCount)
  assert.ok(second.items.some(row => row.decision.type === 'keepOriginal' && /const x = 1/.test(row.text)))

  f.setLabel('另一次')
  const rerun = await f.app.operations.invoke('translate', { docId: document.id, mode: 'direct', targetLang: 'zh' })
  assert.equal((await f.app.tasks.wait(rerun.taskId)).state, 'succeeded')
  const { taskId: exportId, snapshotId } = await f.app.operations.invoke('exportDocument', { docId: document.id,
    contentMode: 'direct-translation', targetLang: 'zh', translationTaskId: taskId, outputs: [{ format: 'md' }, { format: 'json' }] })
  const rendered = await f.app.tasks.wait(exportId)
  assert.equal(rendered.state, 'succeeded', rendered.error?.message)
  assert.equal(rendered.artifacts.length, 2)
  const [markdown, json] = await Promise.all(rendered.artifacts.map(item => readFile(item.path, 'utf8')))
  assert.match(markdown, /初稿：Open the window/)
  assert.match(markdown, /const x = 1/)
  assert.match(markdown, /初稿：Body paragraph 50/)
  assert.doesNotMatch(markdown, /另一次|人工审阅/)
  assert.equal(JSON.parse(json).translationTaskId, taskId)
  assert.equal(rendered.artifacts[0].translationTaskId, taskId)
  const frozen = f.app.records.resolveSnapshot(document.id, snapshotId)
  assert.equal(frozen.snapshot.translationTaskId, taskId)
  assert.ok(frozen.units.filter(item => item.unit.translatable)
    .every(item => item.revision.status === 'direct' && !item.unit.acceptedRevisionId))
  const again = await f.app.operations.invoke('exportDocument', { docId: document.id, contentMode: 'direct-translation',
    targetLang: 'zh', snapshotId, outputs: [{ format: 'md' }] })
  const replay = await f.app.tasks.wait(again.taskId)
  assert.equal(replay.state, 'succeeded')
  assert.equal(await readFile(replay.artifacts[0].path, 'utf8'), markdown)
  assert.equal(f.calls.length, document.translatableCount * 2, 'Export makes no model call')
})

test('a pending direct task cannot produce a readable or exportable partial result', async t => {
  const f = await fixture(t)
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'One.\n\nTwo.' }, { language: 'en' })
  await assert.rejects(f.app.records.createTranslationTask(document.id,
    { mode: 'direct', targetLang: 'zh', unitIds: [] }), { code: 'INVALID_ARGUMENT' })
  const task = await f.app.records.createTranslationTask(document.id, { mode: 'direct', targetLang: 'zh' })
  await assert.rejects(translation(f.app, document.id, task.id), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(f.app.operations.invoke('exportDocument', { docId: document.id,
    contentMode: 'direct-translation', targetLang: 'zh', translationTaskId: task.id, outputs: [{ format: 'md' }] }),
  { code: 'PRECONDITION_FAILED' })
  assert.deepEqual(f.app.records.listSnapshots(document.id), [])
  assert.equal(f.calls.length, 0)
})

test('direct task resumes its original cursor and result after owner restart', async t => {
  const f = await fixture(t)
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'One.\n\nTwo.' }, { language: 'en' })
  let enter, release
  const entered = new Promise(resolve => { enter = resolve })
  const gate = new Promise(resolve => { release = resolve })
  t.after(() => release())
  f.hold(async () => { f.hold(); enter(); await gate })
  const { taskId } = await f.app.tasks.submit(document.id, { mode: 'direct', targetLang: 'zh' })
  await entered
  const pausing = f.app.tasks.pause(taskId)
  release()
  const paused = await pausing
  assert.equal(paused.state, 'paused')
  assert.equal(paused.cursor, 1)
  await assert.rejects(translation(f.app, document.id, taskId), { code: 'PRECONDITION_FAILED' })
  await f.restart()
  await f.app.tasks.resume(taskId)
  const complete = await f.app.tasks.wait(taskId)
  assert.equal(complete.state, 'succeeded')
  assert.equal(complete.cursor, 2)
  assert.deepEqual(f.calls, ['One.', 'Two.'])
  assert.deepEqual(complete.checkpoints[0], paused.checkpoints[0])
  const result = await translation(f.app, document.id, taskId)
  assert.deepEqual(result.items.map(item => item.text), ['初稿：One.', '初稿：Two.'])
})


test('project source, accepted and direct output freeze distinct content without invoking translation on export', async t => {
  const f = await fixture(t)
  const { project } = await f.app.operations.invoke('createProject', { title: 'Versioned output' })
  const { document } = await f.app.records.importDocument({
    title: 'Original', format: 'txt', content: 'Only original content.',
  }, { language: 'en', projectId: project.id })
  const { taskId: translationTaskId } = await f.app.operations.invoke('translate', {
    docId: document.id, mode: 'direct', targetLang: 'zh',
  })
  assert.equal((await f.app.tasks.wait(translationTaskId)).state, 'succeeded')
  const { id: unitId } = f.app.records.listUnits(document.id, { targetLang: 'zh' })[0]
  const draft = await f.app.records.writeRevision(unitId, { targetLang: 'zh', text: '人工采纳内容', baseRevisionId: null })
  await f.app.records.acceptRevision(draft.id, { expectedAcceptedRevisionId: null })
  const cases = [
    [{ contentMode: 'source' }, 'Only original content.'],
    [{ contentMode: 'accepted-translation', targetLang: 'zh' }, '人工采纳内容'],
    [{ contentMode: 'direct-translation', targetLang: 'zh', translationTaskId }, '初稿：Only original content.'],
  ]
  const snapshots = []
  for (const [options, text] of cases) {
    const { taskId, snapshotId } = await f.app.operations.invoke('exportDocument', {
      docId: document.id, ...options, outputs: [{ format: 'md' }],
    })
    const task = await f.app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    assert.equal((await readFile(task.artifacts[0].path, 'utf8')).trim().split('\n\n').at(-1), text)
    assert.equal(f.app.records.resolveSnapshot(document.id, snapshotId).snapshot.contentMode, options.contentMode)
    snapshots.push(snapshotId)
  }
  assert.equal(new Set(snapshots).size, 3)
  assert.deepEqual(f.calls, ['Only original content.'])
})


test('one-unit review suggestions use the exact succeeded run and do not read or write other revisions', async t => {
  const f = await fixture(t)
  const { project } = await f.app.operations.invoke('createProject', { title: 'Review' })
  const { project: otherProject } = await f.app.operations.invoke('createProject', { title: 'Other' })
  const { document } = await f.app.records.importDocument({
    format: 'txt', content: 'Only this result.\n\nAnother paragraph.'
  }, { projectId: project.id, language: 'en' })
  const { document: other } = await f.app.records.importDocument({
    format: 'txt', content: 'Not this result.'
  }, { projectId: otherProject.id, language: 'en' })
  const { id: unitId } = f.app.records.listUnits(document.id, { targetLang: 'zh' })[0]
  const { id: otherUnit } = f.app.records.listUnits(other.id, { targetLang: 'zh' })[0]
  const { taskId } = await f.app.operations.invoke('translate', {
    docId: document.id, mode: 'direct', targetLang: 'zh',
  })
  assert.equal((await f.app.tasks.wait(taskId)).state, 'succeeded')
  const args = { unitId, docId: document.id, projectId: project.id, targetLang: 'zh', translationTaskId: taskId }
  const read = options => f.app.operations.invoke('getUnit', { ...args, ...options })
  assert.deepEqual((await read()).directSuggestion, { translationTaskId: taskId, text: '初稿：Only this result.' })
  assert.deepEqual(f.app.records.listRevisions(unitId, { targetLang: 'zh' }), [])
  assert.equal((await f.app.operations.invoke('getUnit', { unitId, targetLang: 'zh' })).directSuggestion, undefined)
  await assert.rejects(read({ projectId: otherProject.id }), { code: 'NOT_FOUND' })
  await assert.rejects(read({ unitId: otherUnit }), { code: 'NOT_FOUND' })
  await assert.rejects(read({ unitId: otherUnit, docId: other.id, projectId: otherProject.id }), { code: 'NOT_FOUND' })
  await assert.rejects(read({ targetLang: 'zh-CN' }), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(read({ projectId: undefined }), { code: 'INVALID_ARGUMENT' })
  assert.equal(f.calls.length, document.translatableCount)
})

for (const current of [false, true]) {
  test(`one failed renderer keeps ${current ? 'current' : 'direct'} text outputs available and retries only missing formats`, async t => {
    const f = await fixture(t)
    const { document } = await f.app.records.importDocument({ format: 'txt', content: 'Only this paragraph.' },
      { sourceId: 'local:partial-output', language: 'en' })
    const { taskId } = await f.app.tasks.submit(document.id, { targetLang: 'zh',
      ...(current ? { mode: 'careful', fillMissing: true } : { mode: 'direct' }) })
    await f.app.tasks.wait(taskId)
    let attempts = 0
    const adapter = { id: 'broken', supports: () => true, rebuild() {
      if (++attempts === 1) throw new Error('Simulated layout failure')
      return 'Recovered'
    } }
    f.app.outputs.register(adapter)
    const job = await f.app.tasks.exportDocument(document.id, {
      ...(current ? { contentMode: 'current-translation' } : { contentMode: 'direct-translation', translationTaskId: taskId }),
      targetLang: 'zh', outputs: [{ format: 'broken' }, { format: 'md' }, { format: 'json' }] })
    const failed = await f.app.tasks.wait(job.taskId)
    assert.equal(failed.state, 'failed')
    assert.match(failed.error.message, /broken/)
    assert.deepEqual(failed.artifacts.map(row => row.format), ['md', 'json'])
    assert.equal(failed.progress.done, 2)
    assert.equal(failed.cursor, 0)
    await f.restart()
    f.app.outputs.register(adapter)
    await f.app.tasks.resume(job.taskId)
    const recovered = await f.app.tasks.wait(job.taskId)
    assert.equal(recovered.state, 'succeeded', recovered.error?.message)
    assert.equal(recovered.cursor, 3)
    assert.deepEqual(recovered.artifacts.slice(1), failed.artifacts)
    assert.ok(recovered.artifacts.every(row => row.snapshotId === job.snapshotId))
    assert.equal(recovered.stats.llmCalls, 0)
    assert.equal(attempts, 2)
    assert.equal(f.calls.length, 1)
  })
}
