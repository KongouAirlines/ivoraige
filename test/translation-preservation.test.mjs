import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.mjs'
import BabelDOCSource from '../plugins/babeldoc/index.mjs'
import * as builtinPdf from '../src/adapters/pdf-text.mjs'
import * as pluginPdf from '../plugins/babeldoc/pdf-text.mjs'

const provenance = (id, version = '0.1.0') => ({ sourceAdapterId: id,
  sourceAdapterVersion: version, bindingSchemaVersion: 1 })
const unit = (sourceText, kind = 'body') => ({ order: 0, kind, sourceText, translatable: true })
const pdfBinding = (sourceText, payloads = [], extra = {}) => ({ adapterId: 'babeldoc', records: [
  { order: 0, requestText: sourceText, callback: true, placeholderPayloads: payloads, ...extra },
] })

test('TXT and Markdown preserve only explicit numeric or mathematical source units', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-preserve-text-'))
  const app = await createApp({ store: join(dir, 'store.sqlite') })
  t.after(async () => { await app.dispose(); await rm(dir, { recursive: true, force: true }) })
  const txt = { adapterId: 'txt' }
  for (const value of ['42', '3.14 × 2', '1 + 2 = 3'])
    assert.equal(app.parse.shouldKeepOriginal(txt, unit(value), provenance('txt')), true)
  for (const value of ['Figure 1', 'NaCl', 'x + y', '123 kg', 'A', '1. Result'])
    assert.equal(app.parse.shouldKeepOriginal(txt, unit(value), provenance('txt')), false)
  const raw = '# 3.14 × 2\n\nA label.\n'
  const parsed = await app.parse.parse({ format: 'md', content: raw })
  const number = parsed.units[0]
  assert.equal(app.parse.shouldKeepOriginal(parsed.sourceBinding, number, parsed), true)
  assert.equal(app.parse.shouldKeepOriginal(parsed.sourceBinding, { ...number, sourceText: '42' }, parsed), false)
  assert.equal(app.parse.shouldKeepOriginal(parsed.sourceBinding, parsed.units[1], parsed), false)
})

test('Parse checks source compatibility and optional callback contract', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-preserve-contract-'))
  const app = await createApp({ store: join(dir, 'store.sqlite') })
  t.after(async () => { await app.dispose(); await rm(dir, { recursive: true, force: true }) })
  const binding = { adapterId: 'txt' }
  assert.throws(() => app.parse.shouldKeepOriginal(binding, unit('42'), provenance('txt', 'old')),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(app.parse.shouldKeepOriginal(binding, unit('42'), {}), false)
  assert.equal(app.parse.shouldKeepOriginal(binding, unit('42'), { sourceAdapterId: 'txt' }), false)
  assert.throws(() => app.parse.shouldKeepOriginal({ adapterId: 'missing' }, unit('42'), provenance('missing')),
    { code: 'COMPONENT_MISSING' })
  assert.throws(() => app.parse.register({ id: 'bad-keep', match: () => 1, parse: () => {},
    shouldKeepOriginal: true }), { code: 'INVALID_ARGUMENT' })
  const unregister = app.parse.register({ id: 'without-keep', version: '1', match: () => 1,
    parse: () => {} })
  assert.equal(app.parse.shouldKeepOriginal({ adapterId: 'without-keep' }, unit('42'),
    provenance('without-keep', '1')), false)
  unregister()
  assert.throws(() => app.parse.shouldKeepOriginal({ adapterId: 'without-keep' }, unit('42'),
    provenance('without-keep', '1')), { code: 'COMPONENT_MISSING' })
  const invalid = app.parse.register({ id: 'invalid-keep', version: '1', match: () => 1,
    parse: () => {}, shouldKeepOriginal: () => Promise.resolve(true) })
  assert.throws(() => app.parse.shouldKeepOriginal({ adapterId: 'invalid-keep' }, unit('42'),
    provenance('invalid-keep', '1')), { code: 'INTERNAL' })
  invalid()
})

for (const [name, pdf] of [['built-in', builtinPdf], ['independent', pluginPdf]]) {
  test(`${name} PDF keeps only complete formula or numeric payloads`, () => {
    const formula = [{ type: 'formula', placeholder: '<b1>', formula_chars: 'x + y' }]
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', formula), unit('<b1>')), true)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('2 + <b1>', formula), unit('2 + <b1>')), true)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('42'), unit('42')), true)
    for (const label of ['A1', '第1', '3年'])
      assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding(label), unit(label)), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('Results <b1>', formula), unit('Results <b1>')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('A', formula), unit('A')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', [{ ...formula[0], formula_chars: 'translated label' }]),
      unit('<b1>')), false)
    for (const hidden of ['中文', '年'])
      assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', [{ ...formula[0], formula_chars: hidden }]),
        unit('<b1>')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', [{ type: 'rich_text',
      left_placeholder: '<b1>', right_placeholder: '</b1>', composition_chars: 'hidden prose' }]),
    unit('<b1>')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', []), unit('<b1>')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', formula,
      { placeholders: [{ token: '<b1>', text: 'hidden words' }] }), unit('<b1>')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('<b1>', formula,
      { requestText: 'other source' }), unit('<b1>')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('42'), unit('42', 'heading')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('42'), { ...unit('42'), translatable: false }), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('42', [], { callback: false }), unit('42')), false)
    assert.equal(pdf.shouldKeepPdfOriginal(pdfBinding('42', [], { callback: undefined }), unit('42')), false)
    assert.equal(pdf.shouldKeepPdfOriginal({ adapterId: 'mineru', records: [] }, unit('42')), false)
  })

  test(`${name} PDF marks only candidate placeholder mismatches`, () => {
    const binding = pdfBinding('A <b1> B')
    assert.throws(() => pdf.validatePdfTranslation(binding, unit('A <b1> B'), 'A B'), error => {
      assert.equal(error.code, 'PRECONDITION_FAILED')
      assert.equal(error.details.diagnostic, 'placeholder-mismatch')
      return true
    })
    assert.throws(() => pdf.validatePdfTranslation(binding, unit('different'), 'A B'), error => {
      assert.equal(error.code, 'PRECONDITION_FAILED')
      assert.equal(error.details.diagnostic, undefined)
      return true
    })
  })

  test(`${name} PDF replay converts only eligible direct decisions for the sidecar`, () => {
    const original = unit('42')
    const base = { snapshot: { contentMode: 'direct-translation' },
      sourceBinding: pdfBinding('42'), units: [
        { unit: original, text: '42', decision: { type: 'keepOriginal', reason: 'not-needed' } },
      ] }
    const converted = pdf.pdfReplaySnapshot(base)
    assert.deepEqual(converted.units[0].decision, { type: 'skip' })
    assert.equal(base.units[0].decision.type, 'keepOriginal')
    for (const reason of ['placeholder-mismatch', 'request-envelope', 'model-failure', 'context-echo']) {
      const input = { ...base, units: [{ ...base.units[0], decision: { type: 'keepOriginal', reason } }] }
      assert.equal(pdf.pdfReplaySnapshot(input).units[0].decision.type, 'skip')
    }
    for (const change of [
      { snapshot: { contentMode: 'accepted-translation' } },
      { units: [{ ...base.units[0], text: 'changed' }] },
      { units: [{ ...base.units[0], decision: { type: 'keepOriginal' } }] },
      { units: [{ ...base.units[0], unit: { ...original, translatable: false } }] },
      { sourceBinding: pdfBinding('42', [], { callback: false }) },
      { sourceBinding: pdfBinding('changed') },
    ]) assert.equal(pdf.pdfReplaySnapshot({ ...base, ...change }).units[0].decision.type, 'keepOriginal')
  })
}

test('built-in and independent BabelDOC adapters expose the same Parse callback', async t => {
  for (const independent of [false, true]) {
    const dir = await mkdtemp(join(tmpdir(), 'ivoraige-preserve-babeldoc-'))
    const store = join(dir, 'store.sqlite')
    const app = await createApp({ store, ...(!independent ? { pdf: { directory: join(dir, 'pdf'),
      command: process.execPath, args: [] } } : {}) })
    try {
      if (independent) await app.ctx.plugin(BabelDOCSource, { directory: join(dir, 'pdf'),
        command: process.execPath, args: [] })
      const adapter = app.parse.adapters.get('babeldoc')
      const source = pdfBinding('<b1>', [{ type: 'formula', placeholder: '<b1>', formula_chars: 'x + y' }])
      assert.equal(app.parse.shouldKeepOriginal(source, unit('<b1>'),
        provenance('babeldoc', adapter.version)), true)
      assert.equal(app.parse.shouldKeepOriginal(source, unit('Figure <b1>'),
        provenance('babeldoc', adapter.version)), false)
    } finally { await app.dispose(); await rm(dir, { recursive: true, force: true }) }
  }
})

test('both PDF rebuild paths send skip only in the sidecar copy of a direct snapshot', async t => {
  const digest = data => createHash('sha256').update(data).digest('hex')
  for (const independent of [false, true]) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'ivoraige-preserve-replay-')))
    const store = join(dir, 'store.sqlite')
    const pdfDir = join(dir, 'pdf')
    const engine = join(dir, 'engine.mjs')
    const fixture = await readFile(new URL('./fixtures/pdf-engine.mjs', import.meta.url), 'utf8')
    await writeFile(join(dir, 'pdf-email-cases.mjs'),
      await readFile(new URL('./fixtures/pdf-email-cases.mjs', import.meta.url)))
    await writeFile(engine, fixture.replace(
      'units: frozen.units.map(({ unit, text }) => ({ order: unit.order, page: unit.locator.page, text }))',
      'units: frozen.units.map(({ unit, text, decision }) => ({ order: unit.order, page: unit.locator.page, text, decision }))'))
    const app = await createApp({ store, ...(!independent ? { pdf: { directory: pdfDir,
      command: process.execPath, args: [engine] } } : {}) })
    try {
      if (independent) await app.ctx.plugin(BabelDOCSource, { directory: pdfDir,
        command: process.execPath, args: [engine] })
      const bytes = Buffer.from('%PDF-test-source\n')
      const sourceDigest = digest(bytes)
      const sourceOwner = digest(app.ctx.get('ivoraige.storePath'))
      const sources = join(pdfDir, 'sources')
      await mkdir(sources, { recursive: true })
      const sourcePath = join(sources, `${sourceOwner}-${sourceDigest}.pdf`)
      await writeFile(sourcePath, bytes)
      const sourceUnit = { ...unit('42'), locator: { page: 1 } }
      const sourceBinding = { ...pdfBinding('42'), sourcePath, sourceDigest,
        ...(independent ? { engineVersion: '0.7.1+ivoraige.3' } : {}),
        captureConfig: independent ? { babeldoc: '0.7.1+ivoraige.3',
          layoutFitPolicy: 'fit-box-v1', underscoreLinePolicy: 'ascii-alnum-base-v1' } : {} }
      const frozen = { document: { language: 'en' }, sourceBinding,
        snapshot: { id: 'snapshot', contentMode: 'direct-translation', targetLang: 'zh' },
        units: [{ unit: sourceUnit, text: '42', decision: { type: 'keepOriginal', reason: 'not-needed' } }] }
      const result = await app.outputs.adapters.get('pdf').rebuild(frozen)
      const sent = JSON.parse(result.content.toString().split('\n')[1])
      assert.deepEqual(sent.units[0].decision, { type: 'skip' })
      assert.deepEqual(frozen.units[0].decision, { type: 'keepOriginal', reason: 'not-needed' })
    } finally { await app.dispose(); await rm(dir, { recursive: true, force: true }) }
  }
})
