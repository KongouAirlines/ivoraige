// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPdfTools } from '../src/adapters/pdf-tools.mjs'
import { Context, Storage, StorageSqlite, StorageDomain, JobsLocal } from '../dist/dsh.mjs'
import { Records } from '../src/records.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'
import { Pdf } from '../src/adapters/pdf.mjs'
import { Parse } from '../src/parse.mjs'
import { Outputs } from '../src/outputs.mjs'
import { Exporter } from '../src/export.mjs'
import { SettingsPages } from '../src/settings-pages.mjs'
import { Tasks } from '../src/tasks.mjs'
import { ProjectPdfTools } from '../src/project-pdf-tools.mjs'

const python = process.env.IVORAIGE_PDF_TOOLS_TEST_PYTHON || 'python'
const runner = process.env.IVORAIGE_PDF_TOOLS_TEST_RUNNER
const runtime = runner ? { command: python, args: [runner] } : { command: python }
const requiredMode = process.env.IVORAIGE_PDF_TOOLS_TEST_REQUIRE
const requireBookmarks = requiredMode === 'bookmarks' || requiredMode === 'both'
const requireOcr = requiredMode === 'both'
function command(executable, args) {
  const child = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  assert.equal(child.status, 0, child.error?.message || child.stderr)
  return child.stdout
}
function available(executable, args) {
  return spawnSync(executable, args, { windowsHide: true, timeout: 10_000 }).status === 0
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-p11-'))
  const tools = createPdfTools({ ...runtime, timeoutMs: 90_000 })
  t.after(async () => {
    await tools.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, tools, file: name => join(dir, name) }
}
const hasPypdf = available(python, ['-c', 'import pypdf; assert pypdf.__version__.split(".")[0] == "6"'])

// A real small PDF independently assembled with content streams, page tree,
// font resources, explicit printed page labels, and no writer dependency.
function directoryPdf() {
  const stream = text => {
    const content = `BT /F1 16 Tf 25 250 Td (${text}) Tj ET`
    return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
  }
  const page = id => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents ${id} 0 R /Resources << /Font << /F1 9 0 R >> >> >>`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /P (Cover) >> 1 << /S /r >> 2 << /S /D >>] >> >>',
    '<< /Type /Pages /Count 3 /Kids [3 0 R 5 0 R 7 0 R] >>',
    page(4), stream('Cover'), page(6), stream('Preface ..... i'), page(8), stream('1 Chapter ..... 1'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let contents = '%PDF-1.7\n'
  const offsets = ['0000000000 65535 f \n']
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(contents.length).padStart(10, '0')} 00000 n \n`)
    contents += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  return Buffer.from(contents + `xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${contents.length}\n%%EOF\n`)
}
const toc = [
  { title: 'Preface', level: 1, printedLabel: 'i', page: 2 },
  { title: '1 Chapter', level: 1, printedLabel: '1', page: 3 },
  { title: '1.1 Detail', level: 2, printedLabel: '1', page: 3 },
]
test('PDF tools are optional and reject an invalid binary before spawning any subprocess', async () => {
  const tools = createPdfTools({ command: 'ivoraige-test-nonexistent-python' })
  try {
    await assert.rejects(tools.inspect({ content: Buffer.from('not a PDF') }), { code: 'INVALID_ARGUMENT' })
    await assert.rejects(tools.probe(), { code: 'COMPONENT_MISSING' })
  } finally { await tools.close() }
})
test('editor-ready TOC resolves explicit Roman labels and calibrated targets; writes a derived hierarchy and preserves originals', {
  skip: !requireBookmarks && !hasPypdf && 'Optional pypdf 6.x unavailable',
}, async t => {
  assert.ok(hasPypdf, 'Packaged-runner bookmark acceptance requires pypdf 6.x')
  const { tools, file } = await fixture(t)
  const source = directoryPdf()
  const original = Buffer.from(source)
  const inspector = await tools.inspect({ content: source })
  const alreadySearchable = await tools.makeSearchable({ content: source, pages: [3, 1, 3] })
  assert.deepEqual(alreadySearchable, { content: source, processedPages: [], skippedPages: [1, 3],
    failedPages: [], complete: true })
  assert.deepEqual(inspector, { pageCount: 3, explicitPageLabels: true, pages: [
    { page: 1, label: 'Cover', textLayer: 'text' }, { page: 2, label: 'i', textLayer: 'text' },
    { page: 3, label: '1', textLayer: 'text' },
  ] })
  assert.deepEqual((await tools.suggestBookmarks({ content: source, tocPages: [2, 3] })).entries, toc.slice(0, 2))
  assert.deepEqual((await tools.suggestBookmarks({
    content: source, tocText: 'Preface ..... i\n1 Chapter ..... 1\n  1.1 Detail ..... 1\nUnmapped ..... 2',
  })).entries, [...toc, { title: 'Unmapped', level: 1, printedLabel: '2', page: null }])
  assert.equal((await tools.suggestBookmarks({ content: source, tocText: 'Chapter ..... 1', pageOffset: 1 })).entries[0].page, 2)
  await assert.rejects(tools.writeBookmarks({ content: source, entries: [{ title: 'oops', level: 2, page: 2 }] }),
    { code: 'PRECONDITION_FAILED' })
  await assert.rejects(tools.writeBookmarks({ content: source, entries: [{ title: 'oops', level: 1, page: null }] }),
    { code: 'PRECONDITION_FAILED' })

  const existing = await tools.writeBookmarks({ content: source, entries: [{ title: 'Existing', level: 1, page: 1 }] })
  const added = await tools.writeBookmarks({ content: existing.content, entries: toc })
  assert.equal(added.addedBookmarks, 3)
  await writeFile(file('added.pdf'), added.content)
  const replaced = await tools.writeBookmarks({ content: existing.content, entries: toc, replace: true })
  await writeFile(file('replaced.pdf'), replaced.content)
  assert.deepEqual(source, original)
  const independent = available(python, ['-c', 'import fitz'])
  if (requireBookmarks) assert.ok(independent, 'Packaged-runner acceptance requires an independent PyMuPDF reader')
  if (independent) {
    const list = path => JSON.parse(command(python, ['-c',
      'import fitz,json,sys; print(json.dumps(fitz.open(sys.argv[1]).get_toc()))', path]))
    assert.deepEqual(list(file('added.pdf')), [[1, 'Existing', 1], [1, 'Preface', 2], [1, '1 Chapter', 3], [2, '1.1 Detail', 3]])
    assert.deepEqual(list(file('replaced.pdf')), [[1, 'Preface', 2], [1, '1 Chapter', 3], [2, '1.1 Detail', 3]])
  } else {
    t.diagnostic('Independent PyMuPDF outline validation not installed')
    assert.equal((await tools.inspect({ content: replaced.content })).pageCount, 3)
  }
})

const hasOcrFixtures = hasPypdf && available(python, ['-c', 'import PIL,reportlab']) &&
  available('ocrmypdf', ['--version']) && available('pdftotext', ['-v']) && available('pdftoppm', ['-v'])
const makeScan = String.raw`
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas
import sys
out = Canvas(sys.argv[1], pagesize=(420, 300))
if sys.argv[2] == 'mixed':
    out.setFont("Helvetica", 21)
    out.drawString(40, 210, "Native tree branch")
    out.bookmarkPage("original")
    out.addOutlineEntry("Existing native bookmark", "original")
    out.showPage()
for label in ("Searchable orchard", "Second printed line", ""):
    image = Image.new("RGB", (1260, 900), "#ffffff")
    if label:
        font = ImageFont.truetype("DejaVuSans.ttf", 75)
        ImageDraw.Draw(image).text((135, 245), label, font=font, fill="#000000")
    out.drawImage(ImageReader(image), 0, 0, 420, 300)
    out.showPage()
out.save()
`
test('real local OCR adds searchable aligned text without replacing scanned imagery or duplicating the native page', {
  skip: !requireOcr && !hasOcrFixtures && 'Requires optional OCRmyPDF/Pillow/reportlab/poppler test tools',
}, async t => {
  assert.ok(hasOcrFixtures, 'Packaged-runner OCR acceptance requires OCRmyPDF/Pillow/reportlab/Poppler')
  const { tools, file } = await fixture(t)
  const probe = await tools.probe()
  if (!probe.searchable || !probe.languages.includes('eng')) {
    if (requireOcr) assert.fail('Local OCR and English language pack must be ready')
    return t.skip('Local OCR and English language pack not ready')
  }
  for (const kind of ['mixed', 'scanned']) {
    const sourceFile = file(kind + '.pdf')
    command(python, ['-c', makeScan, sourceFile, kind])
    const source = await readFile(sourceFile)
    const start = kind === 'mixed' ? 2 : 1
    const output = await tools.makeSearchable({ content: source, languages: ['eng'] })
    assert.deepEqual(output.processedPages, [start, start + 1])
    assert.deepEqual(output.skippedPages, kind === 'mixed' ? [1] : [])
    assert.deepEqual(output.failedPages, [start + 2], 'blank image is not falsely reported to have gained an OCR layer')
    assert.equal(output.complete, false)
    const result = file(kind + '-result.pdf')
    await writeFile(result, output.content)
    const before = command('pdftotext', [sourceFile, '-'])
    const after = command('pdftotext', [result, '-'])
    assert.doesNotMatch(before, /Searchable orchard/i)
    assert.match(after, /Searchable orchard[\s\S]*Second printed line/i)
    if (kind === 'mixed') assert.equal(after.match(/Native tree branch/g)?.length, 1)
    const bbox = command('pdftotext', ['-bbox', result, '-'])
    const word = bbox.match(/<word xMin="([^"]+)" yMin="([^"]+)"[^>]+>Searchable<\/word>/i)
    assert.ok(word, 'independent reader displays an aligned text box')
    assert.ok(+word[1] >= 40 && +word[1] <= 55 && +word[2] >= 75 && +word[2] <= 110)
    for (const page of [start, start + 1]) {
      const rendered = []
      for (const [index, path] of [sourceFile, result].entries()) {
        const dest = file(`raster-${kind}-${page}-${index}`)
        command('pdftoppm', ['-r', '72', '-f', String(page), '-l', String(page), '-singlefile', path, dest])
        rendered.push(await readFile(dest + '.ppm'))
      }
      assert.deepEqual(rendered[0], rendered[1], 'a new invisible layer does not change observed page pixels')
    }
    assert.deepEqual(await readFile(sourceFile), source)
  }
})

test('project PDF preflight is read-only and managed output resumes with the same frozen parameters after SQLite reopen', {
  skip: !requireBookmarks && !hasPypdf && 'Optional pypdf 6.x unavailable',
}, async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige-p11-durable-'))
  const store = join(dir, 'records.sqlite')
  const storage = join(dir, 'pdf-originals')
  const exports = join(dir, 'export-artifacts')
  const original = directoryPdf()
  const sha = bytes => createHash('sha256').update(bytes).digest('hex')
  const sourceDigest = sha(original)
  const path = join(storage, 'sources', `${sha(store)}-${sourceDigest}.pdf`)
  await mkdir(join(storage, 'sources'), { recursive: true })
  await writeFile(path, original, { flag: 'wx' })
  const contexts = new Set()
  t.after(async () => {
    for (const ctx of contexts) await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  async function start({ configured = true } = {}) {
    const ctx = new Context()
    contexts.add(ctx)
    const gate = inspectRetentionDomain(store)
    await ctx.plugin(Outputs)
    await ctx.plugin(Parse)
    await ctx.plugin(SettingsPages)
    await ctx.plugin(JobsLocal, { maxConcurrentJobsPerOwner: 1 })
    await ctx.plugin(Storage)
    await ctx.plugin(StorageSqlite, { path: store })
    await ctx.plugin(StorageDomain, { backend: 'sqlite' })
    await ctx.plugin(Records, {
      storageVersion: gate.version, activateRetention: gate.activateRetention,
      activatePromptTrace: gate.activatePromptTrace, activateProjects: gate.activateProjects,
      activateDirectTranslation: gate.activateDirectTranslation,
      activateProjectTerms: gate.activateProjectTerms,
    })
    // Real BabelDOC source-output adapter performs original path/digest checks.
    // The fixture is a previously saved source binding; nothing starts BabelDOC.
    await ctx.plugin(Pdf, { directory: storage, storePath: store, command: 'no-babeldoc-process-needed' })
    await ctx.plugin(Exporter, { root: exports })
    await ctx.plugin(Tasks)
    const tasks = ctx.get('ivoraige.tasks')
    await tasks.ready
    if (configured) await ctx.plugin(ProjectPdfTools, runtime)
    return { ctx, tasks, records: ctx.get('ivoraige.records'), pdf: ctx.get('ivoraige.projectPdfTools'),
      outputs: ctx.get('ivoraige.outputs') }
  }
  const first = await start()
  const { id: project } = await first.records.createProject('PDF tools')
  const { id: other } = await first.records.createProject('Another project')
  const { document } = await first.records.persistParsed({}, {
    projectId: project, sourceId: 'fixture-source', language: 'en', origin: 'manual',
  }, {
    format: 'pdf', title: 'PDF source with printed labels', sourceAdapterId: 'babeldoc',
    sourceAdapterVersion: '0.1.0', bindingSchemaVersion: 1, availableOutputs: ['pdf'],
    sourceBinding: { adapterId: 'babeldoc', sourceDigest, sourcePath: path },
    units: [{ kind: 'body', sourceText: 'Cover', translatable: true }],
  })
  const scope = { binding: { adapterId: 'babeldoc' }, provenance: document, contentMode: 'source' }
  assert.deepEqual(first.outputs.listAdapters(scope), ['pdf'])
  assert.equal(first.outputs.get('pdf', scope).id, 'pdf')
  await assert.rejects(first.pdf.inspect(other, document.id), { code: 'NOT_FOUND' })
  await assert.rejects(first.pdf.suggest(project, document.id, { tocPages: [3], command: 'anything' }),
    { code: 'INVALID_ARGUMENT' })
  const preflight = await first.pdf.inspect(project, document.id)
  assert.equal(preflight.sourceDigest, sourceDigest)
  assert.equal(preflight.pageCount, 3)
  const suggestions = await first.pdf.suggest(project, document.id, { tocPages: [2, 3] })
  assert.deepEqual(suggestions.entries, toc.slice(0, 2))
  assert.deepEqual(first.records.listSnapshots(document.id), [])
  assert.deepEqual(first.records.listArtifacts(document.id), [])
  await assert.rejects(first.pdf.submit(project, document.id, { tool: 'bookmarks', entries: toc, out: path }),
    { code: 'INVALID_ARGUMENT' })
  await assert.rejects(first.tasks.exportDocument(document.id, {
    contentMode: 'source', outputs: [{ format: 'pdf', adapterId: 'pdf-bookmarks', parameters: { entries: toc }, out: path }],
  }), { code: 'PRECONDITION_FAILED' })
  assert.deepEqual(first.records.listSnapshots(document.id), [])
  assert.equal(inspectRetentionDomain(store).version, 4, 'read-only tools do not upgrade Records')
  first.tasks.scheduling = true
  const submitted = await first.pdf.submit(project, document.id, {
    tool: 'bookmarks', entries: toc, sourceDigest: preflight.sourceDigest,
  })
  assert.equal(inspectRetentionDomain(store).version, 6, 'older owners must not strip pending P11 options')
  const paused = await first.tasks.pause(submitted.taskId)
  assert.equal(paused.state, 'paused')
  const originalParameters = paused.outputs[0].parameters
  assert.equal(originalParameters.sourceDigest, sourceDigest)
  assert.equal(originalParameters.entries[2].level, 2)
  first.tasks.scheduling = false
  await first.ctx.fiber.dispose()
  contexts.delete(first.ctx)

  const missingRuntime = await start({ configured: false })
  assert.ok(!missingRuntime.pdf)
  await assert.rejects(missingRuntime.tasks.resume(submitted.taskId), { code: 'COMPONENT_MISSING' })
  await missingRuntime.ctx.fiber.dispose()
  contexts.delete(missingRuntime.ctx)

  const reopened = await start()
  assert.deepEqual(reopened.records.getProjectTask(project, submitted.taskId).outputs[0].parameters, originalParameters)
  await reopened.tasks.resume(submitted.taskId)
  const done = await reopened.tasks.wait(submitted.taskId)
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error))
  assert.equal(done.stats.llmCalls, 0)
  assert.equal(done.snapshotId, submitted.snapshotId)
  const [artifact] = reopened.records.listArtifacts(document.id)
  assert.equal(artifact.adapterId, 'pdf-bookmarks')
  assert.equal(artifact.taskId, submitted.taskId)
  assert.equal(artifact.snapshotId, submitted.snapshotId)
  assert.equal(artifact.contentMode, 'source')
  assert.equal(artifact.managedFile, true)
  assert.ok(artifact.path.startsWith(exports))
  assert.notEqual(artifact.path, path)
  assert.deepEqual(await readFile(path), original)
  const bytes = await readFile(artifact.path)
  assert.equal(artifact.fileDigest, sha(bytes))
  if (available(python, ['-c', 'import fitz'])) assert.deepEqual(JSON.parse(command(python, ['-c',
    'import fitz,json,sys; print(json.dumps(fitz.open(sys.argv[1]).get_toc()))', artifact.path])),
  [[1, 'Preface', 2], [1, '1 Chapter', 3], [2, '1.1 Detail', 3]])
})
