// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPdfTools } from '../src/adapters/pdf-tools.mjs'

const python = process.env.IVORAIGE_PDF_TOOLS_TEST_PYTHON || 'python'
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
  const tools = createPdfTools({ command: python, timeoutMs: 90_000 })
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
  skip: !hasPypdf && 'Optional pypdf 6.x unavailable',
}, async t => {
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
  skip: !hasOcrFixtures && 'Requires optional OCRmyPDF/Pillow/reportlab/poppler test tools',
}, async t => {
  const { tools, file } = await fixture(t)
  const probe = await tools.probe()
  if (!probe.searchable || !probe.languages.includes('eng')) return t.skip('Local OCR and English language pack not ready')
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
