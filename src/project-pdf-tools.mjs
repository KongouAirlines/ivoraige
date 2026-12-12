// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto'
import { Service } from '../dist/dsh.mjs'
import { createPdfTools } from './adapters/pdf-tools.mjs'
import { invokeAdapter } from './adapter-error.mjs'
import { KernelError } from './errors.mjs'

const ids = Object.freeze({ bookmarks: 'pdf-bookmarks', searchable: 'pdf-searchable' })
const version = '1.0.0'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const bad = message => { throw new KernelError('INVALID_ARGUMENT', message) }
const fail = message => { throw new KernelError('PRECONDITION_FAILED', message) }
function plain(value) { return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype }
function allow(value, keys) {
  if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) bad('Unexpected PDF tool parameters')
}
function pageList(value, limit) {
  if (!Array.isArray(value) || !value.length || value.length > limit ||
      value.some(n => !Number.isSafeInteger(n) || n < 1 || n > 5000)) bad('Choose valid one-based PDF page numbers')
  return [...new Set(value)].sort((a, b) => a - b)
}
function languages(value) {
  if (!Array.isArray(value) || !value.length || value.length > 8 ||
      value.some(name => typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name))) bad('Choose installed OCR languages')
  return [...new Set(value)]
}
function boolean(value, name) {
  if (value !== undefined && typeof value !== 'boolean') bad(`${name} must be true or false`)
}
function checkedHash(value) {
  if (value !== undefined && (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))) bad('Invalid PDF source digest')
  return value
}

function outputParameters(tool, options) {
  checkedHash(options?.sourceDigest)
  const sourceVersion = options?.sourceDigest === undefined ? {} : { sourceDigest: options.sourceDigest }
  if (tool === 'bookmarks') {
    allow(options, ['entries', 'replace', 'sourceDigest'])
    boolean(options.replace, 'replace')
    if (!Array.isArray(options.entries) || !options.entries.length || options.entries.length > 1000)
      bad('Provide one or more edited bookmarks')
    let previous = 0
    const entries = options.entries.map(entry => {
      // printedLabel may be passed back from the editor; only the explicitly
      // confirmed physical PDF page is persisted.
      allow(entry, ['title', 'level', 'page', 'printedLabel'])
      const { title, level, page } = entry
      if (typeof title !== 'string' || !title.trim() || title.length > 500) bad('Invalid bookmark title')
      if (!Number.isSafeInteger(level) || level < 1 || level > Math.min(previous + 1, 16))
        bad('Bookmark levels must not be skipped')
      if (!Number.isSafeInteger(page) || page < 1 || page > 5000) bad('Resolve each bookmark page before saving')
      previous = level
      return { title: title.trim(), level, page }
    })
    return { ...sourceVersion, entries, replace: options.replace === true }
  }
  if (tool === 'searchable') {
    allow(options, ['pages', 'languages', 'sourceDigest'])
    return {
      ...sourceVersion,
      ...(options.pages === undefined ? {} : { pages: pageList(options.pages, 5000) }),
      ...(options.languages === undefined ? {} : { languages: languages(options.languages) }),
    }
  }
  bad('Choose bookmarks or searchable PDF')
}

function suggestion(options) {
  allow(options, ['tocText', 'tocPages', 'pageOffset', 'ocrToc', 'languages'])
  const { tocText, tocPages, pageOffset, ocrToc, languages: wanted } = options
  if ((tocText === undefined) === (tocPages === undefined)) bad('Choose pasted text or explicit PDF directory pages')
  if (tocText !== undefined && (typeof tocText !== 'string' || !tocText.trim() || tocText.length > 150000))
    bad('Invalid or oversized table of contents')
  if (pageOffset !== undefined && (!Number.isSafeInteger(pageOffset) || Math.abs(pageOffset) > 5000))
    bad('Page offset must be an integer')
  boolean(ocrToc, 'ocrToc')
  if (ocrToc && tocPages === undefined) bad('Choose directory pages before running OCR')
  return {
    ...(tocText === undefined ? { tocPages: pageList(tocPages, 40) } : { tocText }),
    ...(pageOffset === undefined ? {} : { pageOffset }),
    ...(ocrToc ? { ocrToc: true } : {}),
    ...(wanted === undefined ? {} : { languages: languages(wanted) }),
  }
}

// Optional owner service. It only exists when a trusted runtime explicitly
// mounts it. Jobs use the existing export scheduler; we never start an
// independent queue or touch public entry transports here.
export class ProjectPdfTools extends Service {
  static inject = ['ivoraige.records', 'ivoraige.outputs', 'ivoraige.tasks']

  constructor(ctx, { command, args, timeoutMs } = {}) {
    super(ctx, 'ivoraige.projectPdfTools')
    this.tools = createPdfTools({ command, args, timeoutMs })
    this.records = ctx.get('ivoraige.records')
    this.outputs = ctx.get('ivoraige.outputs')
    this.tasks = ctx.get('ivoraige.tasks')
    ctx.effect(() => () => this.tools.close())
    for (const tool of Object.keys(ids)) {
      ctx.effect(() => this.outputs.register({
        id: ids[tool], version, formats: ['pdf'], explicitOnly: true,
        supports: (binding, mode) => Boolean(binding && mode === 'source'),
        validateExport: ({ provenance, outputPath, parameters, binding, contentMode }) => {
          if (!provenance?.projectId || provenance.format !== 'pdf' || contentMode !== 'source')
            fail('PDF tools require the original PDF in a project')
          if (outputPath !== undefined) fail('PDF tools can only write managed output copies')
          outputParameters(tool, parameters)
          this.originalAdapter(binding, provenance)
        },
        rebuild: (frozen, options) => this.rebuild(tool, frozen, options),
      }))
    }
  }

  async describe({ signal } = {}) { return this.tools.probe({ signal }) }

  async record(projectId, docId) {
    await this.records.ready
    this.records.getProject(projectId)
    const record = this.records.record(docId)
    if (record.document.projectId !== projectId)
      throw new KernelError('NOT_FOUND', 'Document not found in this project', { docId })
    if (record.document.format !== 'pdf') fail('Choose a PDF document')
    return record
  }

  originalAdapter(binding, provenance) {
    if (!/^[a-f0-9]{64}$/.test(binding?.sourceDigest ?? ''))
      fail('This PDF source does not expose the identity of its original bytes')
    return this.outputs.get('pdf', { binding, provenance, contentMode: 'source' })
  }

  async original(frozen, signal) {
    const { sourceBinding, document } = frozen
    const adapter = this.originalAdapter(sourceBinding, document)
    const views = adapter.requiredViews ?? []
    const view = views.length
      ? this.ctx.get('ivoraige.parse').projectOutputView(frozen, { views })
      : frozen
    signal?.throwIfAborted()
    const value = await invokeAdapter(adapter.rebuild, undefined, [view, Object.freeze({ format: 'pdf', signal })])
    signal?.throwIfAborted()
    const content = Buffer.isBuffer(value) ? value : value?.content
    if (!Buffer.isBuffer(content))
      throw new KernelError('UPSTREAM_FAILURE', 'Source output did not return original PDF bytes')
    const sourceDigest = digest(content)
    if (sourceDigest !== sourceBinding.sourceDigest) fail('Original PDF bytes do not match the stored source')
    return { content, sourceDigest }
  }

  // Read-only preflight uses the stored source binding and the same verified
  // source-mode adapter as export. It does not create snapshots or artifacts.
  async originalForRead(projectId, docId, signal) {
    const record = await this.record(projectId, docId)
    return this.original({
      document: structuredClone(record.document), sourceBinding: structuredClone(record.sourceBinding),
      ...(record.sourceIR ? { sourceIR: structuredClone(record.sourceIR) } : {}),
      snapshot: { docId, contentMode: 'source' },
      units: record.units.map(unit => ({
        unit: structuredClone(unit), decision: { type: 'source' }, text: unit.sourceText,
      })),
    }, signal)
  }

  async inspect(projectId, docId, { signal } = {}) {
    const { content, sourceDigest } = await this.originalForRead(projectId, docId, signal)
    return { ...await this.tools.inspect({ content, signal }), sourceDigest }
  }

  async suggest(projectId, docId, options, { signal } = {}) {
    const parameters = suggestion(options)
    const { content, sourceDigest } = await this.originalForRead(projectId, docId, signal)
    return { ...await this.tools.suggestBookmarks({ content, signal, ...parameters }), sourceDigest }
  }

  async submit(projectId, docId, request) {
    if (!plain(request) || !Object.hasOwn(ids, request.tool)) bad('Choose bookmarks or searchable PDF')
    const { tool, ...options } = request
    const parameters = outputParameters(tool, options)
    await this.record(projectId, docId)
    const capability = await this.describe()
    if (!capability[tool])
      throw new KernelError('COMPONENT_MISSING', `Optional PDF tool is not ready: ${tool}`,
        { tool, missing: capability.missing })
    return this.tasks.exportDocument(docId, {
      contentMode: 'source', outputs: [{ format: 'pdf', adapterId: ids[tool], parameters }],
    })
  }

  async rebuild(tool, frozen, { parameters, signal } = {}) {
    if (frozen.snapshot.contentMode !== 'source' || !frozen.document.projectId || frozen.document.format !== 'pdf')
      fail('PDF tools require a frozen project PDF source')
    const { sourceDigest: expected, ...options } = outputParameters(tool, parameters)
    const { content, sourceDigest } = await this.original(frozen, signal)
    if (expected !== undefined && expected !== sourceDigest) fail('Original PDF changed; inspect it again')
    if (tool === 'bookmarks') return {
      content: (await this.tools.writeBookmarks({ content, signal, ...options })).content,
    }
    try {
      const result = await this.tools.makeSearchable({ content, signal, ...options })
      return { content: result.content, warnings: result.failedPages.length
        ? [`Local OCR incomplete; no searchable layer added on PDF pages: ${result.failedPages.join(', ')}`] : [] }
    } catch (error) {
      const pages = error?.details?.sidecarData?.failedPages
      if (Array.isArray(pages) && pages.length && pages.every(n => Number.isSafeInteger(n) && n > 0 && n <= 5000))
        throw new KernelError('PRECONDITION_FAILED', `Local OCR failed on PDF pages: ${pages.join(', ')}`, {}, { cause: error })
      throw error
    }
  }
}
