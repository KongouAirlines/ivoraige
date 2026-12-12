// SPDX-License-Identifier: MIT
// Opt-in. Use a fresh directory with the local OCR models, pikepdf and
// samples from mineru-live-samples.py. No model service or credentials.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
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
    evidence.push({ name, docId, snapshotId: exported.snapshotId, pagePlan, pdf: pdf.path })
  }
  await app.dispose()
  app = await open()
  for (const { docId, snapshotId, pdf } of evidence) {
    const replay = await app.tasks.exportDocument(docId, {
      snapshotId, targetLang, outputs: [{ format: 'pdf' }],
    })
    const task = await app.tasks.wait(replay.taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    assert.equal(task.stats.llmCalls, 0)
    assert.ok((await readFile(pdf)).equals(await readFile(task.artifacts[0].path)))
  }
  await writeFile(join(work, 'evidence.json'), JSON.stringify(evidence, null, 2))
  console.log('Mixed page OCR, rotation, deskew, blank page, structural recovery and frozen PDF replay passed')
} finally {
  await app.dispose()
}
