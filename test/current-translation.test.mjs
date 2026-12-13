// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors.

import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import { KernelError } from '../src/errors.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'

const targetLang = 'zh-CN'
const fill = { targetLang, mode: 'careful', fillMissing: true }
const output = { targetLang, contentMode: 'current-translation', outputs: [{ format: 'md' }, { format: 'json' }] }

async function fixture(t, lines = ['One.', 'Two.', 'Three.']) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-draft-'))
  const store = join(directory, 'records.sqlite')
  const calls = [], rejected = new Set()
  let app, hold
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    supportsTerms = true
    preflight() {}
    async translate({ basis }) {
      calls.push(basis.sourceText)
      await hold?.(basis.sourceText)
      if (rejected.has(basis.sourceText)) throw new KernelError('UPSTREAM_FAILURE', 'Echo',
        { stage: 'model', diagnostic: 'request-envelope' })
      return { text: '译：' + basis.sourceText, modelId: 'fixture', promptVersion: 'test' }
    }
  }
  async function open() {
    app = await createApp({ store })
    await app.ctx.plugin(Model)
  }
  await open()
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const { id: projectId } = await app.records.createProject('A project')
  const { document: { id: docId } } = await app.records.importDocument({
    format: 'txt', content: lines.join('\n\n'),
  }, { language: 'en', projectId })
  const invoke = (name, input) => app.operations.invoke(name, { docId, ...input })
  const run = async (overrides = {}) => {
    const { taskId } = await invoke('translate', { ...fill, ...overrides })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return task
  }
  const page = (extra = {}) => invoke('listUnits', { view: 'current', targetLang, ...extra })
  const edit = (row, text) => app.records.writeRevision(row.unit.id, {
    targetLang, baseRevisionId: row.decision.revisionId ?? null, text,
  })
  const render = async (extra = {}) => {
    const { taskId, snapshotId } = await invoke('exportDocument', { ...output, ...extra })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    assert.equal(task.stats.llmCalls, 0)
    assert.ok(task.artifacts.every(row => row.snapshotId === snapshotId))
    const [md, json] = await Promise.all(task.artifacts.map(row => readFile(row.path, 'utf8')))
    return { snapshotId, md, json: JSON.parse(json) }
  }
  return { get app() { return app }, calls, rejected, store, docId, projectId, invoke, run, edit, page, render,
    hold: callback => { hold = callback }, restart: async () => { await app.dispose(); await open() } }
}

test('one current translation mixes ordinary drafts and edits, freezes all formats and never auto-accepts', async t => {
  const f = await fixture(t)
  assert.equal((await f.page()).coverage.missing, 3)
  assert.equal(inspectRetentionDomain(f.store).version, 4, 'reading does not upgrade the store')
  await assert.rejects(f.render(), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(f.invoke('translate', { ...fill, mode: 'fast' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.invoke('translate', { ...fill, unitIds: [] }), { code: 'INVALID_ARGUMENT' })
  assert.equal(inspectRetentionDomain(f.store).version, 4)
  const task = await f.run()
  assert.equal(task.stats.llmCalls, 3)
  assert.equal(inspectRetentionDomain(f.store).version, 8)
  const initial = await f.page()
  assert.equal(initial.coverage.translated, 3)
  for (const row of initial.items) {
    const view = f.app.records.getUnit(row.unit.id, { targetLang })
    assert.equal(view.draft.id, row.decision.revisionId)
    assert.equal(view.accepted, undefined)
    assert.equal(f.app.records.findReusable(row.unit.id, { targetLang }), null)
    assert.equal(row.decision.status, 'draft')
  }
  const edited = await f.edit(initial.items[1], '雨下起来了。')
  await assert.rejects(f.edit(initial.items[1], '冲突'), { code: 'CONFLICT' })
  const saved = await f.render()
  assert.equal(saved.json.contentMode, 'current-translation')
  assert.deepEqual(saved.json.units.map(row => row.text), ['译：One.', '雨下起来了。', '译：Three.'])
  assert.match(saved.md, /译：One\.\s+雨下起来了。\s+译：Three\./)
  await f.app.records.acceptRevision(edited.id, { expectedAcceptedRevisionId: null })
  await f.edit((await f.page()).items[1], '又改了一句。')
  await f.restart()
  assert.equal((await f.page()).items[1].text, '又改了一句。')
  const replay = await f.render({ snapshotId: saved.snapshotId })
  assert.equal(replay.md, saved.md)
  assert.deepEqual(replay.json, saved.json)
  const frozen = f.app.records.resolveSnapshot(f.docId, saved.snapshotId)
  assert.equal(frozen.units[1].unit.draftRevisionId, edited.id)
  assert.equal(frozen.units[1].unit.acceptedRevisionId, undefined)
  assert.equal(frozen.units[1].revision.status, 'draft')
  await assert.rejects(f.render({ contentMode: 'accepted-translation' }), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(f.render({ onMissingAccepted: 'skip' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.render({ translationTaskId: task.id }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.run(), { code: 'PRECONDITION_FAILED' })
  assert.equal(f.calls.length, 3)
})

test('gap filling preserves edits and accepted units, tolerates bad candidates and retries only unresolved failures', async t => {
  const f = await fixture(t, ['One.', '7.25', 'Bad.', 'Again.', 'Five.', 'Last.'])
  const { items } = await f.page()
  await f.edit(items[0], '人工草稿')
  const good = await f.edit(items[4], '已采用')
  await f.app.records.acceptRevision(good.id, { expectedAcceptedRevisionId: null })
  f.rejected.add('Bad.').add('Again.')
  const original = await f.run()
  assert.deepEqual(f.calls, ['Bad.', 'Bad.', 'Again.', 'Again.', 'Last.'])
  assert.equal(original.progress.total, 3)
  const first = await f.page({ limit: 2 })
  assert.deepEqual(first.coverage, { total: 6, translated: 3, failed: 2, unchanged: 1, empty: 0, excluded: 0, missing: 0, outdated: 0 })
  assert.deepEqual(first.retryGroups, [{ taskId: original.id, count: 2 }])
  assert.equal(first.firstFailureCursor, first.nextCursor)
  const failed = await f.page({ limit: 2, cursor: first.firstFailureCursor })
  assert.ok(failed.items.every(row => row.decision.reason === 'request-envelope'))
  assert.equal(f.app.records.listRevisions(failed.items[0].unit.id, { targetLang }).length, 0)
  const before = await f.render()
  assert.deepEqual(before.json.units.map(row => row.text), ['人工草稿', '7.25', 'Bad.', 'Again.', '已采用', '译：Last.'])
  assert.equal(before.json.units[4].decision.status, 'accepted')
  await f.restart()
  await f.edit(failed.items[0], '我来修')
  assert.equal((await f.page()).coverage.failed, 1)
  f.rejected.clear()
  const retryFailedFrom = original.id
  await assert.rejects(f.run({ retryFailedFrom, timeoutMs: 1000 }), { code: 'INVALID_ARGUMENT' })
  const again = await f.run({ retryFailedFrom })
  assert.equal(again.stats.llmCalls, 1)
  assert.equal(f.calls.at(-1), 'Again.')
  assert.equal((await f.page()).coverage.failed, 0)
  assert.deepEqual((await f.render()).json.units.map(row => row.text),
    ['人工草稿', '7.25', '我来修', '译：Again.', '已采用', '译：Last.'])
  assert.equal((await f.render({ snapshotId: before.snapshotId })).md, before.md)
  await assert.rejects(f.run({ retryFailedFrom }), { code: 'PRECONDITION_FAILED' })
  assert.equal(f.calls.length, 6)
})

test('a targeted retry is bound to the current failure, never a stale, edited or unrelated segment', async t => {
  const f = await fixture(t, ['Alpha.', 'Beta.', 'Good.', 'Edited.'])
  f.rejected.add('Alpha.').add('Beta.')
  const task = await f.run()
  const { items } = await f.page()
  const [a, b, good, edited] = items.map(row => row.unit.id)
  await f.edit(items[3], '人工修改')
  const frozen = await f.render()
  const retry = { retryFailedFrom: task.id, unitIds: [b] }
  const start = f.calls.length
  for (const unitIds of [[], [b, b]]) {
    await assert.rejects(f.run({ ...retry, unitIds }), { code: 'INVALID_ARGUMENT' })
  }
  for (const unitIds of [[good], [edited], [a, good], ['elsewhere']]) {
    await assert.rejects(f.run({ ...retry, unitIds }), { code: 'PRECONDITION_FAILED' })
  }
  await assert.rejects(f.run({ unitIds: [b] }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.run({ ...retry, targetLang: 'ja' }), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(f.run({ ...retry, promptTemplateId: 'override' }), { code: 'INVALID_ARGUMENT' })
  assert.equal(f.calls.length, start)
  const rejected = await f.run(retry)
  assert.deepEqual(rejected.unitIds, [b])
  assert.deepEqual(f.calls.slice(start), ['Beta.', 'Beta.'])
  assert.deepEqual((await f.page()).retryGroups, [{ taskId: task.id, count: 1 }, { taskId: rejected.id, count: 1 }])
  await assert.rejects(f.run(retry), { code: 'PRECONDITION_FAILED' })
  await f.restart()
  f.rejected.clear()
  const retried = await f.run({ retryFailedFrom: rejected.id, unitIds: [b] })
  assert.equal(retried.progress.total, 1)
  assert.equal(retried.stats.llmCalls, 1)
  const page = await f.page()
  assert.deepEqual(page.items.map(row => row.text), ['Alpha.', '译：Beta.', '译：Good.', '人工修改'])
  assert.equal(page.items[2].decision.revisionId, items[2].decision.revisionId)
  await f.edit(page.items[0], '手改 A')
  await assert.rejects(f.run({ retryFailedFrom: task.id, unitIds: [a] }), { code: 'PRECONDITION_FAILED' })
  assert.deepEqual(f.calls.slice(start), ['Beta.', 'Beta.', 'Beta.'])
  assert.equal((await f.render({ snapshotId: frozen.snapshotId })).md, frozen.md)
})

test('one durable retry takes a fixed selection in document order and skips edits across restart', async t => {
  const f = await fixture(t, ['Alpha.', 'Bravo.', 'Charlie.', 'Delta.', 'Echo.'])
  for (const text of ['Alpha.', 'Bravo.', 'Charlie.', 'Delta.']) f.rejected.add(text)
  const original = await f.run()
  const { items } = await f.page()
  const [a, b, c, d] = items.map(row => row.unit.id)
  const next = await f.run({ retryFailedFrom: original.id, unitIds: [d, b] })
  const retryFailedTaskIds = [next.id, original.id]
  const before = await f.render()
  const offset = f.calls.length
  assert.equal(inspectRetentionDomain(f.store).version, 8)
  for (const extra of [{ retryFailedTaskIds: [] }, { retryFailedTaskIds: [original.id] },
    { retryFailedTaskIds: [original.id, original.id] }, { retryFailedFrom: original.id }, { unitIds: [a] },
    { mode: 'direct' }, { timeoutMs: 500 }, { promptTemplateId: 'override' },
    { modelRef: { connectionId: 'other', model: 'other' } }])
    await assert.rejects(f.run({ retryFailedTaskIds, ...extra }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.run({ retryFailedTaskIds, targetLang: 'ja' }), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(f.run({ retryFailedTaskIds: [original.id, 'absent'] }), { code: 'NOT_FOUND' })
  await assert.rejects(f.app.tasks.submit(f.docId, { ...fill, retryFailedTaskIds, timeoutMs: 200 }),
    { code: 'INVALID_ARGUMENT' })
  assert.equal(inspectRetentionDomain(f.store).version, 8, 'invalid requests do not upgrade the store')
  assert.equal(f.calls.length, offset)
  f.rejected.clear()
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.hold(async text => { if (text === 'Alpha.') { entered.resolve(); await release.promise } })
  const { taskId } = await f.invoke('translate', { ...fill, retryFailedTaskIds })
  await entered.promise
  try {
    assert.equal(inspectRetentionDomain(f.store).version, 9)
    const read = await f.app.operations.invoke('getTask', { taskId })
    assert.equal(read.task.batchRetry, true)
    assert.equal(read.task.retrySources, undefined)
    assert.equal(read.task.progress.total, 4)
    await assert.rejects(f.run({ retryFailedTaskIds }), { code: 'CONFLICT' })
    await assert.rejects(f.app.records.updateTask(taskId, task => ({ ...task, retrySources: [next.id] })),
      { code: 'INVALID_ARGUMENT' })
    await f.edit(items[0], '并发修改')
    await f.edit(items[2], '提前填写')
  } finally { release.resolve() }
  const paused = await f.app.tasks.pause(taskId)
  assert.equal(paused.cursor, 1)
  assert.deepEqual(paused.unitIds, [a, b, c, d])
  assert.deepEqual(paused.retrySources, [original.id, next.id, original.id, next.id])
  await f.restart()
  assert.equal(f.app.records.getTask(taskId).state, 'paused')
  assert.deepEqual(f.calls.slice(offset), ['Alpha.'])
  await f.app.tasks.resume(taskId)
  const finished = await f.app.tasks.wait(taskId)
  assert.equal(finished.state, 'succeeded', finished.error?.message)
  assert.equal(finished.stats.llmCalls, 3)
  assert.deepEqual(f.calls.slice(offset), ['Alpha.', 'Bravo.', 'Delta.'])
  assert.deepEqual((await f.render()).json.units.map(row => row.text),
    ['并发修改', '译：Bravo.', '提前填写', '译：Delta.', '译：Echo.'])
  assert.deepEqual((await f.render({ snapshotId: before.snapshotId })).json, before.json)
  await assert.rejects(f.run({ retryFailedTaskIds }), { code: 'PRECONDITION_FAILED' })
  assert.equal(f.calls.length, offset + 3)
})

test('batch cancellation ends the entire selection and a later retry cannot pick up new failures', async t => {
  const f = await fixture(t, ['One.', 'Two.', 'Three.'])
  f.rejected.add('One.').add('Two.').add('Three.')
  const first = await f.run()
  const [one, two, three] = first.unitIds
  const second = await f.run({ retryFailedFrom: first.id, unitIds: [two] })
  const third = await f.run({ retryFailedFrom: first.id, unitIds: [three] })
  const retryFailedTaskIds = [second.id, first.id]
  const offset = f.calls.length
  f.app.tasks.scheduling = true
  const { taskId } = await f.invoke('translate', { ...fill, retryFailedTaskIds })
  assert.equal((await f.app.tasks.cancel(taskId)).state, 'canceled')
  f.app.tasks.scheduling = false
  assert.equal(f.calls.length, offset)
  const batch = await f.run({ retryFailedTaskIds })
  assert.deepEqual(batch.unitIds, [one, two])
  assert.deepEqual(f.calls.slice(offset), ['One.', 'One.', 'Two.', 'Two.'])
  await assert.rejects(f.run({ retryFailedTaskIds }), { code: 'PRECONDITION_FAILED' })
  const next = await f.run({ retryFailedTaskIds: [third.id, batch.id] })
  assert.deepEqual(next.retrySources, [first.id, second.id, third.id])
  await f.restart()
  f.rejected.clear()
  const repaired = await f.run({ retryFailedFrom: next.id, unitIds: [two] })
  assert.deepEqual(repaired.unitIds, [two])
  assert.deepEqual(repaired.retrySources, [second.id])
  assert.deepEqual((await f.page()).retryGroups, [{ taskId: next.id, count: 2 }])
  const rest = await f.run({ retryFailedFrom: next.id })
  assert.deepEqual(rest.unitIds, [one, three])
  assert.equal((await f.page()).coverage.failed, 0)
})

test('a fill in progress yields to concurrent edits and resumes from committed ordinary revisions', async t => {
  const f = await fixture(t)
  const { items } = await f.page()
  const entered = Promise.withResolvers(), gate = Promise.withResolvers()
  f.hold(async text => { if (text === 'Two.') { entered.resolve(); await gate.promise } })
  const { taskId } = await f.invoke('translate', fill)
  await entered.promise
  try {
    const partial = await f.page()
    assert.equal(partial.coverage.translated, 1)
    assert.equal(partial.items[0].text, '译：One.')
    await assert.rejects(f.render(), { code: 'PRECONDITION_FAILED' })
    await f.edit(items[1], '同时编辑')
    await f.edit(items[2], '提前填好')
  } finally { gate.resolve() }
  const paused = await f.app.tasks.pause(taskId)
  assert.equal(paused.cursor, 2)
  await f.restart()
  await f.app.tasks.resume(taskId)
  assert.equal((await f.app.tasks.wait(taskId)).state, 'succeeded')
  assert.deepEqual((await f.page()).items.map(row => row.text), ['译：One.', '同时编辑', '提前填好'])
  assert.deepEqual(f.calls, ['One.', 'Two.'])
  assert.equal(f.app.records.listRevisions(items[1].unit.id, { targetLang }).length, 1)
})

test('an explicit historical import fills only empty compatible drafts and leaves the selected run unchanged', async t => {
  const f = await fixture(t)
  const { taskId } = await f.invoke('translate', { mode: 'direct', targetLang })
  await f.app.tasks.wait(taskId)
  const params = { targetLang, projectId: f.projectId, translationTaskId: taskId }
  const { items } = await f.page()
  await f.edit(items[0], '保留人工修订')
  await f.app.records.setConstraints(items[2].unit.id, { targetLang, effectiveContext: { before: 'Changed' },
    effectiveTarget: { style: 'formal' }, termConstraintSetId: 'none' })
  await assert.rejects(f.invoke('applyDirectTranslation', { ...params, projectId: 'wrong' }), { code: 'NOT_FOUND' })
  await assert.rejects(f.invoke('applyDirectTranslation', { ...params, targetLang: 'ja' }), { code: 'PRECONDITION_FAILED' })
  assert.equal((await f.invoke('applyDirectTranslation', params)).added, 1)
  assert.equal((await f.invoke('applyDirectTranslation', params)).added, 0)
  assert.equal(f.calls.length, 3)
  await f.run()
  assert.deepEqual(f.calls.slice(3), ['Three.'])
  assert.deepEqual((await f.page()).items.map(row => row.text), ['保留人工修订', '译：Two.', '译：Three.'])
  const old = await f.render({ contentMode: 'direct-translation', translationTaskId: taskId })
  assert.equal(old.json.units[0].text, '译：One.')
  const draft = f.app.records.getUnit(items[1].unit.id, { targetLang }).draft
  assert.equal(draft.origin, 'machine')
  assert.equal(draft.copiedFromRevisionId, old.json.units[1].decision.revisionId)
  await f.app.records.setConstraints(items[0].unit.id, { targetLang, effectiveContext: { after: 'New' },
    effectiveTarget: { style: 'formal' }, termConstraintSetId: 'none' })
  assert.equal((await f.page()).coverage.outdated, 1)
  await assert.rejects(f.render(), { code: 'PRECONDITION_FAILED' })
  await f.edit((await f.page()).items[0], '按新的上下文修订')
  assert.equal((await f.render()).json.units[0].text, '按新的上下文修订')
  assert.equal(f.calls.length, 4)
})

test('an edit during a rejected request prevents an unnecessary second model call', async t => {
  const f = await fixture(t, ['Only.'])
  const [row] = (await f.page()).items
  f.rejected.add('Only.')
  f.hold(async () => f.edit(row, '已手动补齐。'))
  const task = await f.run()
  assert.equal(task.stats.llmCalls, 1)
  assert.equal(task.stats.tokens.translation.input, null)
  assert.deepEqual(f.calls, ['Only.'])
  assert.equal((await f.page()).coverage.failed, 0)
  assert.match((await f.render()).md, /已手动补齐。/)
})

test('project terminology invalidates only affected text and never changes an existing export', async t => {
  const f = await fixture(t, ['The lens.', 'A stream.'])
  const terms = f.app.ctx.get('ivoraige.projectTerms')
  const entry = { sourceLanguage: 'en', targetLanguage: targetLang, category: 'general', status: 'confirmed',
    source: 'lens', target: '透镜' }
  const library = await terms.saveLibrary({ name: 'Physics', entries: [entry] })
  await terms.setProjectTerms({ projectId: f.projectId, libraryIds: [library.libraryId] })
  await f.run()
  const original = await f.render()
  await terms.saveLibrary({ name: 'Physics', libraryId: library.libraryId, expectedRevisionId: library.revisionId,
    entries: [{ ...entry, target: '镜头' }] })
  const page = await f.page()
  assert.deepEqual(page.items.map(row => !!row.outdated), [true, false])
  assert.equal(page.coverage.outdated, 1)
  assert.equal(page.firstOutdatedUnitId, page.items[0].unit.id)
  await assert.rejects(f.render(), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(f.run(), { code: 'PRECONDITION_FAILED' })
  await f.edit(page.items[0], '镜头。')
  assert.match((await f.render()).md, /镜头。/)
  assert.equal((await f.render({ snapshotId: original.snapshotId })).md, original.md)
  assert.equal(f.calls.length, 2)
})

test('review can reopen the unit page and page backwards with server cursors', async t => {
  const f = await fixture(t, ['One.', 'Two.', 'Three.', 'Four.', 'Five.'])
  const unitId = (await f.page()).items.at(-1).unit.id
  const end = await f.page({ aroundUnitId: unitId, limit: 2 })
  assert.equal(end.items[0].unit.id, unitId)
  assert.equal(end.nextCursor, undefined)
  const middle = await f.page({ cursor: end.previousCursor, limit: 2 })
  assert.equal(middle.items[0].unit.order, 2)
  const start = await f.page({ cursor: middle.previousCursor, limit: 2 })
  assert.equal(start.items[0].unit.order, 0)
  assert.equal(start.previousCursor, undefined)
  await assert.rejects(f.page({ aroundUnitId: 'elsewhere' }), { code: 'NOT_FOUND' })
  await assert.rejects(f.page({ aroundUnitId: unitId, cursor: end.previousCursor }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.invoke('listUnits', { targetLang, aroundUnitId: unitId }), { code: 'INVALID_ARGUMENT' })
  assert.equal(f.calls.length, 0)
})

test('source-only numbers need no task after a historical import or a manual edit', async t => {
  const f = await fixture(t, ['A measurement.', '3.14'])
  const { taskId } = await f.invoke('translate', { mode: 'direct', targetLang })
  assert.equal((await f.app.tasks.wait(taskId)).state, 'succeeded')
  assert.equal(inspectRetentionDomain(f.store).version, 7)
  const page = await f.page()
  assert.equal(page.coverage.unchanged, 1)
  assert.equal(page.coverage.missing, 1)
  assert.equal(inspectRetentionDomain(f.store).version, 7)
  assert.equal(page.items[1].decision.reason, 'not-needed')
  const copied = await f.invoke('applyDirectTranslation', {
    projectId: f.projectId, translationTaskId: taskId, targetLang,
  })
  assert.deepEqual({ added: copied.added, preserved: copied.preserved }, { added: 1, preserved: 1 })
  assert.equal(inspectRetentionDomain(f.store).version, 8)
  const frozen = await f.render()
  await f.restart()
  await f.edit((await f.page()).items[0], '一次测量。')
  assert.deepEqual((await f.render()).json.units.map(item => item.text), ['一次测量。', '3.14'])
  assert.deepEqual(frozen.json.units[1].decision, { type: 'keepOriginal', reason: 'not-needed' })
  assert.deepEqual(f.calls, ['A measurement.'])
  assert.equal(f.app.records.listTasks().filter(row => row.kind === 'translate').length, 1)
  const terms = f.app.ctx.get('ivoraige.projectTerms')
  const library = await terms.saveLibrary({ name: 'Notation', entries: [
    { sourceLanguage: 'en', targetLanguage: targetLang, category: 'general', status: 'confirmed', source: '3.14', target: '三点一四' },
  ] })
  await terms.setProjectTerms({ projectId: f.projectId, libraryIds: [library.libraryId] })
  assert.equal((await f.page()).items[1].decision.type, 'missing', 'terms take precedence over math detection')
  await assert.rejects(f.render(), { code: 'PRECONDITION_FAILED' })
  assert.deepEqual((await f.render({ snapshotId: frozen.snapshotId })).json, frozen.json)
})
