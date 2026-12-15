// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'

const lang = { targetLang: 'zh-CN' }
const values = [
  ['West depth: −0.563 m.', '西侧深度为 0.563 米。'],
  ['East: +21.00%.', '东侧为 +21.0%。'],
  ['Use 1.25 mg.', '取 1.25 克。'],
  ['Keep the light on at night.', 'Keep the light on at night.'],
  ['Check $x_i = y$.', '检查 $x_i = z$。'],
  ['Over 4,100 km in 300 h.', '300 小时内超过 4100 公里。'],
  ['Range: 12.4% to 36.2%.', '范围为百分之12.4到36.2％。'],
]
async function fixture(t, pairs = values, model = true, lang = { targetLang: 'zh-CN' }) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-checks-'))
  const app = await createApp({ store: join(directory, 'records.sqlite') })
  t.after(async () => {
    await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const calls = []
  let wait
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    async translate({ basis }) {
      calls.push(basis)
      await wait?.()
      return { text: '西侧深度为 −0.563 米。', modelId: 'controlled' }
    }
  }
  if (model) await app.ctx.plugin(Model)
  const { id: projectId } = await app.records.createProject('Harbor')
  const { document: { id: docId } } = await app.records.importDocument({
    format: 'txt', content: pairs.map(entry => entry[0]).join('\n\n'),
  }, { language: 'en', projectId })
  const ref = { projectId, docId }
  const { items } = app.records.getCurrentTranslation(docId, lang)
  const units = items.filter(row => row.unit.translatable).map(row => row.unit)
  for (const [i, [, text]] of pairs.entries()) if (text)
    await app.records.writeRevision(units[i].id, { ...lang, text, baseRevisionId: null })
  const invoke = (name, input) => app.operations.invoke(name, { ...ref, ...input })
  const checks = extra => invoke('checkDocument', { ...lang, ...extra })
  const select = ({ unitId, baseRevisionId, basisKey }) => ({ ...lang, unitId, baseRevisionId, basisKey })
  return { app, calls, invoke, units, checks, select, ref, hold: callback => { wait = callback } }
}

test('document checks group issues, paginate and preserve precision, signs, units and formulas', async t => {
  const { checks, calls } = await fixture(t)
  const first = await checks({ limit: 2 })
  assert.equal(first.total, 5)
  assert.equal(first.canInspect, false)
  assert.deepEqual(first.counts, { number: 2, unit: 1, 'source-text': 1, formula: 1 })
  assert.equal(first.items.length, 2)
  assert.deepEqual(first.items[0].values, { source: '-0.563 m', target: '0.563 m' })
  assert.equal((await checks({ category: 'segments' })).items.length, values.length)
  assert.ok(first.nextCursor)
  const second = await checks({ cursor: first.nextCursor })
  assert.equal(second.items.length, 3)
  assert.equal((await checks({ category: 'unit' })).items[0].excerpt, 'Use 1.25 mg.')
  assert.equal(calls.length, 0)
})

test('checks recognize decimal commas without hiding wrong amounts or units', async t => {
  const { checks } = await fixture(t, [
    ['West depth: -0.563 m.', 'Tiefe im Westen: -0,563 m.'],
    ['East depth: 1.250 m.', 'Tiefe im Osten: 1,251 m.'],
    ['Use 2.50 mg.', 'Verwenden Sie 2,50 g.'],
    ['Cover 4,100 km.', 'Reisen Sie 4.100 km.'],
    ['Use 1.250 mm.', 'Verwenden Sie 1.250 mm.'],
  ], false, { targetLang: 'de-DE' })
  const result = await checks()
  assert.deepEqual(result.counts, { number: 2, unit: 1 })
  assert.deepEqual(result.items[0].values, { source: '1.250 m', target: '1.251 m' })
})

test('combined source and revision findings survive filtering and page reuse', async t => {
  const { app, checks, units } = await fixture(t, [
    ['Keep the light on until dark.', 'Keep the light on until dark.'],
    ['West depth: 2.0 m.', '2 m'],
  ], false)
  const parser = app.ctx.get('ivoraige.parse')
  let scans = 0
  parser.reviewSource = () => {
    scans++
    return { issues: [
      { unitId: units[0].id, codes: ['figure-label'] },
      { unitId: units[0].id, codes: ['figure-label'] },
    ], positions: new Map([[units[0].id, { page: 2 }]]), pageCount: 2, canInspect: true }
  }
  const first = await checks({ limit: 1 })
  assert.equal(first.total, 2)
  assert.equal(first.counts['figure-label'], 1)
  for (const category of ['source-text', 'figure-label', 'segments']) {
    const row = (await checks({ category })).items.find(item => item.unitId === units[0].id)
    assert.equal(row.page, 2)
    assert.deepEqual(row.codes, ['source-text', 'figure-label'])
  }
  assert.equal((await checks({ limit: 1, cursor: first.nextCursor })).items[0].unitId, units[1].id)
  assert.equal(scans, 1)
  await app.records.writeRevision(units[0].id, {
    ...lang, text: 'Rester allume.', baseRevisionId: first.items[0].baseRevisionId,
  })
  assert.deepEqual((await checks({ category: 'figure-label' })).items[0].codes, ['figure-label'])
  assert.equal(scans, 2)
})

test('checks and single-segment proposals cannot commit, accept, or change other drafts', async t => {
  const { app, calls, checks, invoke, ref, select } = await fixture(t)
  const original = app.records.getCurrentTranslation(ref.docId, lang).items
  const current = select((await checks()).items[0])
  await app.records.acceptRevision(current.baseRevisionId, { expectedAcceptedRevisionId: null })
  const input = { ...current, reading: 'West depth: -0.563 m.' }
  const { text } = await invoke('suggestSegmentTranslation', input)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sourceText, input.reading)
  assert.equal(app.records.listRevisions(current.unitId, lang).length, 1)
  const { revision } = await invoke('saveSegmentCorrection', { ...current, text })
  const unit = app.records.getUnit(current.unitId, lang)
  assert.equal(unit.unit.sourceText, values[0][0])
  assert.equal(unit.accepted.id, current.baseRevisionId)
  assert.equal(unit.draft.id, revision.id)
  assert.equal(unit.draft.origin, 'human')
  assert.equal((await checks()).total, 4)
  assert.deepEqual(app.records.getCurrentTranslation(ref.docId, lang).items.slice(1), original.slice(1))
  await assert.rejects(invoke('saveSegmentCorrection', { ...current, text: 'late' }), { code: 'CONFLICT' })
  await assert.rejects(invoke('suggestSegmentTranslation', current), { code: 'CONFLICT' })
  assert.equal(calls.length, 1)
})

test('missing model, invalid page/crop and stale or out-of-scope checks cannot perform actions', async t => {
  const { checks, invoke, select } = await fixture(t, [['Harbor']], false)
  const [row] = (await checks()).items
  assert.deepEqual(row.codes, ['missing'])
  assert.equal(row.baseRevisionId, null)
  const input = select(row)
  await assert.rejects(checks({ projectId: 'other' }), { code: 'NOT_FOUND' })
  await assert.rejects(invoke('inspectSourcePage', { page: 0 }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(invoke('inspectSourcePage', { page: 1, region: [0, 0, 0, 0] }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(invoke('inspectSourcePage', { page: 1 }), { code: 'COMPONENT_MISSING' })
  await assert.rejects(invoke('suggestSegmentTranslation', input), { code: 'COMPONENT_MISSING' })
  await assert.rejects(invoke('saveSegmentCorrection', { ...input, projectId: 'other', text: 'x' }), { code: 'NOT_FOUND' })
  await assert.rejects(invoke('saveSegmentCorrection', { ...input, basisKey: 'f'.repeat(64), text: 'x' }), { code: 'CONFLICT' })
  await invoke('saveSegmentCorrection', { ...input, text: '港口' })
  assert.equal((await checks()).total, 0)
})

test('a concurrent manual edit wins while a model suggestion is in flight', async t => {
  const { checks, invoke, select, hold, app } = await fixture(t, [values[0]])
  const current = select((await checks()).items[0])
  const arrived = Promise.withResolvers(), release = Promise.withResolvers()
  hold(async () => { arrived.resolve(); await release.promise })
  const pending = invoke('suggestSegmentTranslation', current)
  await arrived.promise
  await invoke('saveSegmentCorrection', { ...current, text: '手动核实 −0.563 m' })
  release.resolve()
  await assert.rejects(pending, { code: 'CONFLICT' })
  assert.equal(app.records.getUnit(current.unitId, lang).draft.text, '手动核实 −0.563 m')
})
