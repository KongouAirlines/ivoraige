// SPDX-License-Identifier: MIT
// Opt-in. Use a fresh directory with the local OCR models, pikepdf and
// samples from mineru-live-samples.py. The table model is a local fixture.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import MinerUSource from '../plugins/mineru/index.mjs'

if (process.argv.length !== 3) throw new Error('Usage: node scripts/mineru-complex-live.mjs RUN_DIR')
const root = resolve(process.argv[2])
const work = join(root, 'complex-acceptance')
const python = join(root, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const store = join(work, 'store.sqlite')
await mkdir(work)
const targetLang = 'zh-CN'
const evidence = []
const open = async () => {
  const app = await createApp({ store, exportDir: join(work, 'exports'), mcp: false, events: false })
  try {
    await app.ctx.plugin(MinerUSource, { directory: join(work, 'data'), command: python,
      ocrMode: 'auto', tier: 'flash', ocrTier: 'basic', timeoutMs: 900_000 })
    return app
  } catch (error) { await app.dispose(); throw error }
}

async function registerTableModel(app) {
  const labels = [
    ['Water levels at the winter moorings', '冬季泊位水位'], ['(continued)', '（续）'],
    ['Readings at the two stations', '两处测站的水位记录'], ['Table 1.', '表 1.'],
    ['Field checks', '现场核查'], ['Daily summary', '每日汇总'],
    ['Leave a space for the next observer when a measurement cannot be completed.', '如无法完成测量，请留空交由下一位观测员填写。'],
    ['The next crew may adjust the float only after signing the station log.', '接班人员须在测站日志上签字后方可调整浮子。'],
    ['The watch desk checks the figures before the next crew takes over.', '值班台会在换班前核对数据。'],
    ['Measurements from different stations are never added together.', '不得将不同测站的读数相加。'],
    ['Each crew checks the gauge at high and low tide.', '各班组分别在高潮和低潮时核查水尺。'],
    ['Compare the float against the mark on the pier.', '对照码头上的标记检查浮子位置。'],
    ['Table 2. Harbour readings and observations', '表 2. 港口水位与观测记录'],
    ['Codes identify one observation per row.', '每行记录一次观测，编号唯一。'],
    ['Photograph any change in the reading.', '若读数有变化，请拍照留存。'],
    ['The last column records field notes.', '最后一栏记录现场备注。'],
    ['Water levels are measured in metres.', '水位以米为单位。'],
    ['Notes from the tide stations', '潮位站观测日志'],
    ['Inspection method', '检查方法'],
    ['Handover', '交接班'],
  ]
  const columns = [
    ['Date', '日期'], ['Code', '编号'], ['Station', '站点'], ['Level', '水位'], ['Status', '状态'],
    ['Checked', '已核对'], ['Pending', '待核对'], ['East Pier', '东码头'], ['North Cut', '北汊'],
  ]
  const ledgerColumns = [
    ['Reset the float after the tide turns at noon.', '正午潮汐转向后，重新调整浮子。'],
    ['Check the mooring.', '检查系泊装置。'],
    ['The float is free.', '浮子活动自如。'],
    ['The pier is clear.', '码头畅通。'],
    ['The gauge is dry.', '水尺干燥。'],
    ['Clean the scale.', '擦净刻度。'],
    ['Water level', '水位'],
    ['Field notes', '观测备注'],
    ['East Pier', '东码头'],
    ['North Cut', '北汊'],
    ['Station', '测站'],
    ['High', '高潮'],
    ['Code', '编号'],
    ['Low', '低潮'],
  ]
  const calls = []
  class FixtureModel extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    translate({ basis: { sourceText } }) {
      const grid = sourceText.includes('| ---')
      const dictionary = !grid ? labels : sourceText.startsWith('| Code |') ? ledgerColumns : columns
      let text = sourceText
      for (const [en, zh] of dictionary) text = text.replaceAll(en, zh)
      if (grid) {
        calls.push(sourceText)
        text = text.replace(/(\d+) February 2026/g, (_, d) => '2026-02-' + d.padStart(2, '0'))
          .replace('0.563', '0.5630').replace('007', '7').replace('1.460 m', '1.46 m').replace('1.551 m', '1.551 km')
      }
      return { text, modelId: 'local-fixture' }
    }
  }
  await app.ctx.plugin(FixtureModel)
  return calls
}

async function checkTableLayout(app, name, calls) {
  const ledger = name === 'harbour-ledger'
  const start = calls.length
  const source = join(work, name + '.pdf')
  const fixture = (...args) => {
    const script = fileURLToPath(new URL('./mineru-table-live.py', import.meta.url))
    const r = spawnSync(python, ['-B', script, ...ledger ? ['--ledger'] : [], source, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  fixture()
  const input = await readFile(source)
  const imported = await app.operations.invoke('importDocument', {
    format: 'pdf', adapterId: 'mineru', language: 'en', sourceId: name, contentBase64: input.toString('base64'),
  })
  const ready = await app.tasks.wait(imported.taskId)
  assert.equal(ready.state, 'succeeded', ready.error?.message)
  const docId = ready.result.document.id
  const units = app.records.listUnits(docId, { targetLang })
  const tables = units.filter(u => u.locator.grid)
  assert.deepEqual(tables.map(u => u.locator.pageIndex), ledger ? [0] : [0, 1])
  assert.equal(app.records.record(docId).sourceBinding.projectionVersion, ledger ? 4 : 3)
  if (ledger) {
    assert.match(tables[0].sourceText, /129 \| East Pier \| 2\.217 \| 0\.563 \| Reset the float after the tide turns at noon\./)
    assert.doesNotMatch(JSON.stringify(ready.warnings ?? []), /no translatable text/)
  }
  const ticket = await app.operations.invoke('translate', { docId, targetLang, mode: 'careful', fillMissing: true })
  const task = await app.tasks.wait(ticket.taskId)
  assert.equal(task.state, 'succeeded', task.error?.message)
  assert.deepEqual(calls.slice(start).sort(), tables.map(u => u.sourceText).sort())
  assert.deepEqual(task.warnings.map(s => s.match(/(?:P\d+)?R\d+C\d+/g)?.join(',')).sort(),
    ledger ? ['P2R3C4'] : ['R2C2,R2C4', 'R2C4'])
  const options = { targetLang, contentMode: 'current-translation', outputs: ['pdf', 'md', 'json'].map(format => ({ format })) }
  const { taskId, snapshotId } = await app.tasks.exportDocument(docId, options)
  const result = await app.tasks.wait(taskId)
  assert.equal(result.state, 'succeeded', result.error?.message)
  assert.equal(result.stats.llmCalls, 0)
  assert.ok(result.artifacts.every(a => a.snapshotId === snapshotId))
  const paths = Object.fromEntries(result.artifacts.map(a => [a.format, a.path]))
  assert.deepEqual(Object.keys(paths).sort(), ['json', 'md', 'pdf'])
  const layout = JSON.parse(fixture(paths.pdf, paths.md, paths.json))
  assert.ok(input.equals(await readFile(app.records.record(docId).sourceBinding.sourcePath)))
  return { name, docId, snapshotId, contentMode: options.contentMode, ...paths, layout, grids: calls.length - start }
}

let app = await open()
try {
  for (const name of ['locked', 'irregular', 'missing-xref']) {
    const input = await readFile(join(root, 'samples', name + '.pdf'))
    const ticket = await app.operations.invoke('importDocument', {
      format: 'pdf', adapterId: 'mineru', language: 'en', sourceId: name, contentBase64: input.toString('base64'),
    })
    const task = await app.tasks.wait(ticket.taskId)
    if (name === 'locked') {
      assert.equal(task.state, 'failed')
      assert.match(task.error.message, /locked/i)
      assert.deepEqual(app.records.listDocuments(), [])
      continue
    }
    assert.equal(task.state, 'succeeded', task.error?.message)
    const docId = task.result.document.id
    const { pagePlan, projectionVersion, sourcePath } = app.records.record(docId).sourceBinding
    assert.ok(input.equals(await readFile(sourcePath)))
    assert.equal(projectionVersion, 3)
    assert.deepEqual(pagePlan.ocr, [1, 3, 4, 5])
    assert.deepEqual(pagePlan.deskewed, [4])
    assert.deepEqual(pagePlan.rotations, [[0, 0], [3, 180], [4, 0]])
    assert.equal(pagePlan.repaired || pagePlan.normalized, name === 'missing-xref')
    const units = app.records.listUnits(docId, { targetLang })
    const selected = units.filter(u => u.translatable && u.sourceText === 'Abstract')
    assert.deepEqual(selected.map(u => u.locator.pageIndex), [0, 1, 3, 4, 5])
    assert.ok(units.some(u => u.locator.pageIndex === 5 && u.sourceText.includes('pasted in as a photograph')))
    assert.ok(units.every(u => u.locator.pageIndex !== 2 && !u.sourceText.includes('Obsolete search text')))
    for (const unit of selected) {
      await app.records.writeRevision(unit.id, { targetLang, text: '摘要', baseRevisionId: null })
    }
    const original = await app.exporter.exportDocument(docId, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
    assert.ok(input.equals(await readFile(original.artifacts[0].path)))
    // Only the selected labels were edited. All other regions keep their original text.
    const saved = await app.tasks.exportDocument(docId, { targetLang, contentMode: 'accepted-translation',
      onMissingAccepted: 'skip', outputs: [{ format: 'pdf' }] })
    const unaccepted = await app.tasks.wait(saved.taskId)
    assert.equal(unaccepted.state, 'succeeded', unaccepted.error?.message)
    assert.ok(input.equals(await readFile(unaccepted.artifacts[0].path)))
    for (const unit of selected) {
      const draft = app.records.getUnit(unit.id, { targetLang }).draft
      await app.records.acceptRevision(draft.id, { expectedAcceptedRevisionId: null })
    }
    const options = { targetLang, onMissingAccepted: 'skip', outputs: ['pdf', 'md', 'json'].map(format => ({ format })) }
    const exported = await app.tasks.exportDocument(docId, options)
    const result = await app.tasks.wait(exported.taskId)
    assert.equal(result.state, 'succeeded', result.error?.message)
    assert.equal(result.stats.llmCalls, 0)
    assert.ok(result.artifacts.every(a => a.snapshotId === exported.snapshotId))
    const pdf = result.artifacts.find(a => a.format === 'pdf')
    assert.equal(pdf.adapterId, 'mineru-pdf')
    const verify = spawnSync(python, ['-c', [
      'import sys',
      'from pypdf import PdfReader',
      'pages = PdfReader(sys.argv[1]).pages',
      'assert len(pages)==6 and round(pages[2].mediabox.width)==420 and round(pages[2].mediabox.height)==640',
      'assert all(p.mediabox.height > p.mediabox.width for p in pages)',
      'assert not pages[2].extract_text().strip()',
      'assert round(pages[4].mediabox.width)==579 and round(pages[4].mediabox.height)==826',
    ].join('\n'), pdf.path], { encoding: 'utf8' })
    assert.equal(verify.status, 0, verify.stderr)
    evidence.push({ name, docId, snapshotId: exported.snapshotId, contentMode: 'accepted-translation',
      pagePlan, pdf: pdf.path })
  }
  const calls = await registerTableModel(app)
  for (const name of ['station-log', 'harbour-ledger']) evidence.push(await checkTableLayout(app, name, calls))
  await app.dispose()
  app = await open()
  for (const entry of evidence) {
    const { docId, snapshotId } = entry
    const outputs = ['pdf', 'md', 'json'].filter(format => entry[format]).map(format => ({ format }))
    const replay = await app.tasks.exportDocument(docId, {
      snapshotId, targetLang, contentMode: entry.contentMode, outputs,
    })
    const task = await app.tasks.wait(replay.taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    assert.equal(task.stats.llmCalls, 0)
    assert.equal(task.artifacts.length, outputs.length)
    for (const { format, path } of task.artifacts) {
      assert.ok((await readFile(entry[format])).equals(await readFile(path)), format)
    }
  }
  await writeFile(join(work, 'evidence.json'), JSON.stringify(evidence, null, 2))
  console.log('Mixed OCR, rotation, deskew, blank page, structural recovery, grids, split observation and frozen replay passed')
} finally {
  await app.dispose()
}
