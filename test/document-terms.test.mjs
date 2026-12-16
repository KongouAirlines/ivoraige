// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'
import { documentWindows } from '../src/document-context.mjs'

const targetLang = 'zh-CN'
const lines = ['# First watch', 'Mara Vale checked the gauge at North Cut.', 'The lantern came on.',
  'Mara Vale read the “drift log”.', 'The bell rang twice.', 'Rain fell near the west gate.',
  '# Last watch', 'Mara Vale stood at North Cut.', 'Mara Vale wrote in the “drift log”.',
  'Mara Vale brought the key.', 'The watch ended.']
const rendered = ['第一班', '玛拉·维尔检查了水尺，地点在北汊。', '灯亮了。', '玛拉·维尔看了“漂移记录”。',
  '钟响了两声。', '西门附近下起了雨。', '最后一班', '玛拉·韦尔站在北岬。',
  '玛拉·韦尔在“漂移日志”上写了几行字。', '玛拉·维尔带着钥匙。', '值班结束。']
const fill = { mode: 'careful', targetLang, fillMissing: true }
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-document-terms-'))
  const store = join(dir, 'data.sqlite')
  const calls = []
  let app, hold, preflight
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    supportsTerms = true
    preflight({ basis }) { return preflight?.(basis) }
    async translate({ basis }) {
      calls.push(basis)
      await hold?.(basis)
      let value = rendered[lines.findIndex(s => s.replace(/^# /, '') === basis.sourceText)]
      for (const { source, target } of basis.effectiveTerms ?? []) {
        if (source === 'Mara Vale') value = value.replace(/玛拉·[维韦]尔/u, target)
        if (source === 'North Cut') value = value.replace(/北[汊岬]/u, target)
        if (source === 'drift log') value = value.replace(/漂移(?:记录|日志)/u, target)
      }
      return { text: value, modelId: 'fixture' }
    }
  }
  const open = async (model = true) => {
    app = await createApp({ store, exportDir: join(dir, 'exports') })
    if (model) await app.ctx.plugin(Model)
  }
  await open()
  t.after(async () => { await app.dispose(); await rm(dir, { recursive: true, force: true }) })
  const { id: projectId } = await app.records.createProject('Harbor')
  const { document: { id: docId } } = await app.records.importDocument({ format: 'md', content: lines.join('\n\n') },
    { language: 'en', sourceId: 'harbor-1', projectId })
  const invoke = (id, params) => app.operations.invoke(id, params)
  const inspect = (extra = {}) => invoke('inspectDocumentTerms', { projectId, docId, targetLang, ...extra })
  const confirm = (report, source, target, scope = 'source') => invoke('confirmDocumentTerm',
    { projectId, docId, targetLang, reviewKey: report.reviewKey, source, target, scope })
  const refresh = report => ({ docId, targetLang, mode: 'careful', termPreviewKey: report.refresh.key })
  const start = settings => invoke('translate', { docId, ...settings })
  const wait = async id => {
    const task = await app.tasks.wait(id)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return task
  }
  const run = async (settings = fill) => wait((await start(settings)).taskId)
  const rows = () => app.records.getCurrentTranslation(docId, { targetLang }).items
  const edit = (i, text) => {
    const row = rows()[i]
    return app.records.writeRevision(row.unit.id, { text, targetLang, baseRevisionId: row.decision.revisionId ?? null })
  }
  return { get app() { return app }, dir, docId, projectId, calls, inspect, confirm, refresh, invoke, run, start, wait, rows, edit,
    version: () => inspectRetentionDomain(store).version, hold: fn => { hold = fn }, preflight: fn => { preflight = fn },
    reopen: async model => { await app.dispose(); await open(model) } }
}

test('scan before translation, persist an explicit term and bound context within the same chapter', async t => {
  const f = await setup(t)
  const first = await f.inspect()
  assert.equal(first.canSetContext, true)
  assert.equal(first.chapters, 2)
  assert.equal(first.flagged, 0)
  assert.deepEqual(first.items.map(row => [row.source, row.kind, row.count, row.chapters]), [
    ['Mara Vale', 'name', 5, 2], ['North Cut', 'place', 2, 2], ['drift log', 'phrase', 2, 2],
  ])
  const narrow = await f.inspect({ limit: 1 })
  const terms = f.app.ctx.get('ivoraige.projectTerms')
  const freeze = t.mock.method(terms, 'freezeProject', () => assert.fail('Paging rescanned the report'))
  const second = await f.inspect({ limit: 1, cursor: narrow.nextCursor, scanId: narrow.scanId })
  assert.equal(second.scanId, narrow.scanId)
  assert.equal(second.items[0].source, 'North Cut')
  await assert.rejects(f.inspect({ limit: 1, cursor: narrow.nextCursor, scanId: narrow.scanId, targetLang: 'ja' }),
    { code: 'CONFLICT' })
  freeze.mock.restore()
  assert.equal(f.version(), 4)
  assert.equal(f.calls.length, 0)
  await assert.rejects(f.inspect({ projectId: 'wrong' }), { code: 'NOT_FOUND' })
  await assert.rejects(f.confirm(first, 'Other', '别的'), { code: 'CONFLICT' })
  const term = await f.confirm(first, 'Mara Vale', '玛拉·维尔')
  await assert.rejects(f.confirm(first, 'Mara Vale', '过期'), { code: 'CONFLICT' })
  assert.equal(f.version(), 6)
  await f.reopen(true)
  const lib = f.app.ctx.get('ivoraige.projectTerms').getLibrary({ libraryId: term.libraryId })
  assert.equal(lib.entries[0].status, 'confirmed')
  assert.equal(lib.entries[0].evidence.sourceId, 'harbor-1')
  assert.deepEqual(lib.entries[0].scope, { sourceId: 'harbor-1', projectId: f.projectId })
  const task = await f.run({ ...fill, documentContext: true })
  assert.equal(task.stats.llmCalls, lines.length)
  assert.equal(f.calls.filter(b => b.effectiveTerms).length, 5)
  const at = i => f.calls[i].effectiveContext
  assert.equal(at(3).sectionTitle, 'First watch')
  assert.equal(at(3).earlier, lines[1])
  assert.equal(at(3).later, lines[5])
  assert.equal(at(5).after, null)
  assert.equal(at(5).later, null)
  assert.equal(at(6).before, null)
  assert.equal(at(7).earlier, null)
  assert.equal(at(9).sectionTitle, 'Last watch')
  assert.equal(f.version(), 8)
  const saved = await f.inspect()
  assert.equal(saved.canSetContext, false)
  assert.deepEqual(saved.items.filter(row => row.issue).map(row => row.source), ['North Cut', 'drift log'])
  assert.equal(saved.items.find(row => row.source === 'Mara Vale').issue, null)
  await assert.rejects(f.start({ ...fill, documentContext: true }), { code: 'CONFLICT' })
  await f.reopen(false)
  assert.equal((await f.inspect()).flagged, 2)
})

test('only stale machine drafts with a term-only difference are refreshed and earlier snapshots still replay', async t => {
  const f = await setup(t)
  await f.run({ ...fill, documentContext: true })
  const report = await f.inspect()
  assert.equal(report.flagged, 3)
  assert.deepEqual(report.items[0].variants, ['玛拉·维尔', '玛拉·韦尔'])
  const render = async snapshotId => {
    const ticket = await f.invoke('exportDocument', { docId: f.docId, targetLang, contentMode: 'current-translation',
      snapshotId, outputs: [{ format: 'md' }, { format: 'json' }] })
    const task = await f.wait(ticket.taskId)
    assert.equal(task.stats.llmCalls, 0)
    return { snapshotId: ticket.snapshotId, data: await Promise.all(task.artifacts.map(a => readFile(a.path, 'utf8'))) }
  }
  await f.edit(3, '人工核对的漂移记录。')
  await f.app.records.acceptRevision(f.rows()[7].decision.revisionId, { expectedAcceptedRevisionId: null })
  const snapshot = await render()
  const before = f.rows()
  await assert.rejects(f.confirm(report, 'Mara Vale', '玛拉'), { code: 'CONFLICT' })
  const approved = await f.confirm(await f.inspect(), 'Mara Vale', '玛拉·维尔', 'project')
  const next = await f.inspect()
  assert.equal(next.items[0].issue, 'mismatch')
  assert.equal(next.items[0].missing, 3)
  assert.deepEqual(next.refresh.orders, [1, 8, 9])
  assert.deepEqual(next.refresh.protectedOrders, [3, 7])
  const start = f.calls.length
  const input = f.refresh(next)
  for (const extra of [{ fillMissing: true }, { documentContext: true }, { mode: 'fast' }, { mode: 'direct' },
    { retryFailedFrom: 'other' }, { promptTemplateId: 'other' }, { unitIds: [before[2].unit.id] }])
    await assert.rejects(f.start({ ...input, ...extra }), { code: 'INVALID_ARGUMENT' })
  assert.equal(f.version(), 8)
  const task = await f.run(input)
  assert.equal(task.stats.llmCalls, 3)
  assert.equal(f.version(), 10)
  assert.deepEqual(f.calls.slice(start).map(row => row.sourceText), [lines[1], lines[8], lines[9]])
  const after = f.rows()
  for (const i of [0, 2, 3, 4, 5, 6, 7, 10]) assert.equal(after[i].decision.revisionId, before[i].decision.revisionId)
  assert.equal(after[3].text, '人工核对的漂移记录。')
  assert.equal(after[7].decision.status, 'accepted')
  assert.equal(after[8].text, '玛拉·维尔在“漂移日志”上写了几行字。')
  assert.equal((await f.inspect()).refresh.count, 0)
  await assert.rejects(f.start(input), { code: 'CONFLICT' })
  assert.deepEqual(await render(snapshot.snapshotId), snapshot)
  const updated = await f.confirm(await f.inspect(), 'Mara Vale', '玛拉', 'project')
  assert.equal(approved.libraryId, updated.libraryId)
  assert.equal(approved.entryId, updated.entryId)
  assert.notEqual(approved.revisionId, updated.revisionId)
  await f.reopen(false)
  assert.deepEqual(await render(snapshot.snapshotId), snapshot)
})

test('stale refresh requests, concurrent saves, pause and restart never expand the selected draft set', async t => {
  const f = await setup(t)
  await f.run()
  await f.confirm(await f.inspect(), 'Mara Vale', '玛拉')
  const changed = await f.inspect()
  await f.edit(9, '自定义译名')
  await assert.rejects(f.start(f.refresh(changed)), { code: 'CONFLICT' })
  const current = await f.inspect()
  assert.deepEqual(current.refresh.orders, [1, 3, 7, 8])
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.hold(async basis => { if (basis.sourceText === lines[1]) { entered.resolve(); await release.promise } })
  const start = f.calls.length
  const { taskId } = await f.start(f.refresh(current))
  await entered.promise
  try {
    const { task } = await f.invoke('getTask', { taskId })
    assert.equal(task.termRefresh, true)
    assert.equal(task.mode, 'careful')
    assert.equal(task.unitIds, undefined)
    await assert.rejects(f.app.records.updateTask(taskId, row => ({ ...row, termRefresh: [] })), { code: 'INVALID_ARGUMENT' })
    await f.edit(1, '翻译途中保存')
    await f.edit(3, '等待时保存')
  } finally { release.resolve() }
  const paused = await f.app.tasks.pause(taskId)
  assert.equal(paused.cursor, 1)
  await f.reopen(true)
  assert.equal(f.app.records.getTask(taskId).state, 'paused')
  await f.app.tasks.resume(taskId)
  const task = await f.wait(taskId)
  assert.equal(task.stats.reusedUnits, 2)
  assert.deepEqual(f.calls.slice(start).map(b => b.sourceText), [lines[1], lines[7], lines[8]])
  assert.equal(f.rows()[1].text, '翻译途中保存')
  assert.equal(f.rows()[3].text, '等待时保存')
  assert.equal(f.rows()[9].text, '自定义译名')
  assert.equal((await f.inspect()).refresh.count, 0)
})

test('a changed term or context at dispatch cannot overwrite the previous text or send a stale request', async t => {
  const f = await setup(t)
  await f.run()
  await f.confirm(await f.inspect(), 'Mara Vale', '玛拉')
  const report = await f.inspect()
  const start = f.calls.length
  const before = f.rows()
  f.preflight(async () => { await f.confirm(report, 'Mara Vale', '玛拉·维尔') })
  const { taskId } = await f.start(f.refresh(report))
  assert.equal((await f.app.tasks.wait(taskId)).state, 'failed')
  assert.equal(f.calls.length, start)
  await assert.rejects(f.app.tasks.resume(taskId), { code: 'CONFLICT' })
  const current = await f.inspect()
  await f.app.records.setConstraints(before[1].unit.id, { targetLang, effectiveContext: { before: 'changed' },
    effectiveTarget: { purpose: 'scientific translation', style: 'faithful' }, termConstraintSetId: 'none' })
  await assert.rejects(f.start(f.refresh(current)), { code: 'CONFLICT' })
  assert.deepEqual((await f.inspect()).refresh.orders, [3, 7, 8, 9])
  assert.equal(f.rows()[1].text, before[1].text)
})

test('plain chapter headings keep both context windows bounded, including long and non-text units', () => {
  const units = ['第一章 海岸', '船员出发。', '🚢'.repeat(850), '记录到此结束。', 'Chapter II: Mist', 'Morning.']
    .map((sourceText, id) => ({ kind: 'body', translatable: true, sourceText, id }))
  units.splice(2, 0, { kind: 'formula', id: 19, translatable: false, sourceText: 'a + b' })
  const windows = documentWindows(units)
  assert.equal(windows.get(3).sectionTitle, '第一章 海岸')
  assert.equal(windows.get(3).after, null)
  assert.equal(windows.get(3).before.length, 900)
  assert.equal(windows.get(3).earlier, '船员出发。')
  assert.equal(windows.get(4).before, null)
  assert.equal(windows.get(5).earlier, null)
  assert.equal(windows.has(19), false)
})

test('check scoped terms across sources, projects and conflicting libraries without translating', async t => {
  const f = await setup(t)
  const projectId = f.projectId
  const chosen = await f.confirm(await f.inspect(), 'Mara Vale', '玛拉')
  await f.confirm(await f.inspect(), 'North Cut', '北汊', 'project')
  const sibling = async (projectId, sourceId) => {
    const { document } = await f.app.records.importDocument({ format: 'txt', content: lines[1] },
      { language: 'en', projectId, sourceId })
    return (await f.invoke('inspectDocumentTerms', { projectId, docId: document.id, targetLang })).items
  }
  assert.deepEqual((await sibling(projectId, 'harbor-2')).map(row => row.source), ['North Cut'])
  const other = (await f.app.records.createProject('Other')).id
  await f.invoke('updateProjectTerms', { projectId: other, expectedSelectionId: null, libraryIds: [chosen.libraryId] })
  assert.deepEqual(await sibling(other, 'harbor-1'), [])
  await assert.rejects(f.inspect({ projectId: other }), { code: 'NOT_FOUND' })
  await assert.rejects(f.inspect({ targetLang: 'en' }), { code: 'INVALID_ARGUMENT' })
  assert.equal(f.calls.length, 0)
  await f.run()
  const { terms } = await f.invoke('getProjectTerms', { projectId })
  const { library } = await f.invoke('saveProjectTermLibrary', { name: 'Local geography',
    entries: [{ source: 'The cut', aliases: ['North Cut'], target: '北河口', sourceLanguage: 'en',
      targetLanguage: targetLang, category: 'general', status: 'confirmed' }] })
  await f.invoke('updateProjectTerms', { projectId, expectedSelectionId: terms.selectionId,
    libraryIds: [...terms.libraryIds, library.libraryId] })
  const report = await f.inspect()
  const term = report.items.find(r => r.source === 'North Cut')
  assert.equal(term.issue, 'conflict')
  assert.deepEqual(term.expected, ['北汊', '北河口'])
  assert.equal(term.editable, false)
  assert.equal(report.refresh.conflictCount, 2)
  assert.equal(report.refresh.count, 0)
  await assert.rejects(f.confirm(report, 'North Cut', '北岬'), { code: 'CONFLICT' })
  await assert.rejects(f.start(f.refresh(report)), { code: 'CONFLICT' })
  assert.equal(f.calls.length, lines.length)
})

test('a library change during generation discards the old answer and preserves every prior revision', async t => {
  const f = await setup(t)
  await f.run()
  const before = f.rows()
  await f.confirm(await f.inspect(), 'Mara Vale', '玛拉')
  const report = await f.inspect()
  f.hold(() => f.confirm(report, 'Mara Vale', '玛拉·维尔'))
  const { taskId } = await f.start(f.refresh(report))
  const task = await f.app.tasks.wait(taskId)
  assert.equal(task.state, 'failed')
  assert.equal(task.cursor, 0)
  assert.equal(task.stats.llmCalls, 1)
  assert.deepEqual(f.rows().map(row => row.decision), before.map(row => row.decision))
  await assert.rejects(f.app.tasks.resume(taskId), { code: 'CONFLICT' })
  f.hold(null)
  assert.equal((await f.run(f.refresh(await f.inspect()))).stats.llmCalls, 5)
})

test('Chinese subjects and places use local evidence, including sections with identical headings', async t => {
  const f = await setup(t)
  const { projectId } = f
  const { document } = await f.app.records.importDocument({ format: 'md',
    content: '# 港口\n\n林青来到北汊港。\n\n# 港口\n\n林青抵达北汊港。' }, { language: 'zh-CN', projectId })
  const { units } = f.app.records.record(document.id)
  const read = () => f.invoke('inspectDocumentTerms', { projectId, docId: document.id, targetLang: 'en' })
  const report = await read()
  assert.deepEqual(report.items.map(r => [r.source, r.kind, r.chapters]), [['林青', 'name', 2], ['北汊港', 'place', 2]])
  for (const [index, text] of [[1, 'Lin Qing arrived at North Port.'], [3, 'Qing Lin arrived at North Harbor.']])
    await f.app.records.writeRevision(units[index].id, { text, targetLang: 'en', baseRevisionId: null })
  const changed = await read()
  assert.equal(changed.flagged, 2)
  assert.deepEqual(changed.items.map(term => term.variants), [['Lin Qing', 'Qing Lin'], ['North Port', 'North Harbor']])
  assert.equal(f.calls.length, 0)
})
