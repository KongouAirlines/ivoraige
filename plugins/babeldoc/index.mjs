// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdir, mkdtemp, rm, stat, copyFile, realpath, rename } from 'node:fs/promises'
import { constants, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { KernelError } from './errors.mjs'
import { readablePdfText, renderPdfMarkdown, validatePdfTranslation,
  shouldKeepPdfOriginal, pdfReplaySnapshot } from './pdf-text.mjs'

// Resolve aliases in existing ancestors without requiring a newly configured
// resource directory to exist. The managed root itself must not be a symlink.
function canonicalPath(value) {
  let path = resolve(value)
  const suffix = []
  for (;;) {
    try { return resolve(realpathSync.native(path), ...suffix) }
    catch (error) {
      if (error.code !== 'ENOENT' || dirname(path) === path) throw error
      suffix.unshift(basename(path))
      path = dirname(path)
    }
  }
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fail = message => { throw new KernelError('PRECONDITION_FAILED', message) }
// Cleanup must not replace the operation's code, cancellation or termination
// details. On success, a cleanup failure still fails the operation. Retain any
// secondary failures on the original Error for local diagnostics.
function recordCleanupError(primary, error) {
  if (primary instanceof Error && Object.isExtensible(primary)) {
    const descriptor = Object.getOwnPropertyDescriptor(primary, 'cleanupErrors')
    if (!descriptor || descriptor.configurable) Object.defineProperty(primary, 'cleanupErrors', {
      value: [...(Array.isArray(descriptor?.value) ? descriptor.value : []), error], configurable: true,
    })
  }
}
async function cleanupPath(path, options, primary) {
  try { await rm(path, options) } catch (error) {
    if (primary === undefined) throw error
    recordCleanupError(primary, error)
  }
}
const ENGINE_VERSION = '0.7.1+ivoraige.3'
const ADAPTER_VERSION = '0.1.1'
const LAYOUT_FIT_POLICY = 'fit-box-v1'
const UNDERSCORE_LINE_POLICY = 'ascii-alnum-base-v1'
const compatibleBinding = binding => binding?.engineVersion === ENGINE_VERSION &&
  binding.captureConfig?.babeldoc === ENGINE_VERSION &&
  binding.captureConfig?.layoutFitPolicy === LAYOUT_FIT_POLICY &&
  binding.captureConfig?.underscoreLinePolicy === UNDERSCORE_LINE_POLICY
const chinese = new Set(['zh', 'zh-CN', 'zh-Hans'])
const validateSourceLanguage = language => {
  if (language !== 'en' && !chinese.has(language)) fail('PDF source capture supports only en, zh, zh-CN or zh-Hans')
}
const validatePdfExport = ({ contentMode, targetLang, provenance, binding }, deliveryId) => {
  if (contentMode === 'source') return
  if (!compatibleBinding(binding)) {
    fail(`BabelDOC translated replay requires ${ENGINE_VERSION} source bindings with ${LAYOUT_FIT_POLICY} and ${UNDERSCORE_LINE_POLICY}; reimport with the matching runtime and explicitly reconcile revisions`)
  }
  if (binding.deliveryId !== deliveryId)
    fail('BabelDOC translated replay requires the original plugin and runtime package. Restore it or reimport the original and reconcile revisions.')
  const { sourceAdapterId, sourceAdapterVersion, bindingSchemaVersion } = provenance ?? {}
  if ((deliveryId || sourceAdapterId !== undefined || sourceAdapterVersion !== undefined || bindingSchemaVersion !== undefined) &&
      (sourceAdapterId !== 'babeldoc' || sourceAdapterVersion !== ADAPTER_VERSION || bindingSchemaVersion !== 1))
    fail('BabelDOC source adapter or binding version differs. Restore the original plugin or reimport the original and reconcile revisions.')
  const source = provenance?.language
  validateSourceLanguage(source)
  if (binding?.captureConfig?.sourceLanguage !== (source === 'en' ? undefined : source)) {
    fail('PDF capture source language differs from the document source language')
  }
  if (source === 'en' ? !chinese.has(targetLang) : targetLang !== 'en') {
    fail('Translated PDF replay supports only en → zh/zh-CN/zh-Hans or zh/zh-CN/zh-Hans → en')
  }
}

// This runtime owns files and a subprocess only. It has no Cordis context or model access.
class PdfRuntime {
  constructor({ directory, storePath, client, deliveryId }) {
    this.directory = directory
    this.deliveryId = deliveryId
    // The canonical store is exclusively locked for this runtime's lifetime.
    // Different databases may share the PDF directory, but must never share a
    // newly published file: cleanup can only inspect this store's references.
    // Standalone plugin mounts can inspect availability without a database.
    // Source capture still requires an owning store.
    this.sourceOwner = storePath ? hash(storePath) : null
    this.client = client
    this.verified = new Map()
    this.sourceLocks = new Map()
    this.status = { state: 'unchecked', message: 'PDF component configured; verified on first import or export' }
  }

  async probe() {
    try {
      const capabilities = await this.client.probe()
      if (!['parse', 'rebuild'].every(key => Array.isArray(capabilities?.[key]) && capabilities[key].includes('pdf')))
        throw new KernelError('COMPONENT_MISSING', 'The installed engine must support PDF import and replay')
      this.status = { state: 'ready' }
    } catch {
      // Never forward process diagnostics or paths to a capabilities response.
      this.status = { state: 'unavailable', message: 'Check the PDF engine and its resources or reinstall the plugin' }
    }
  }

  async request(method, params, options) {
    try {
      const result = await this.client.request(method, params, options)
      this.status = { state: 'ready', message: 'PDF component handshake and configuration succeeded' }
      return result
    } catch (error) {
      if (error.code === 'COMPONENT_MISSING') this.status = { state: 'unavailable', message: error.message }
      throw error
    }
  }

  async verifySource(path, expected) {
    let info, actual
    try { info = await stat(path); actual = await realpath(path) }
    catch { fail('Managed PDF source is missing; import the original again') }
    if (!info.isFile() || actual !== resolve(path)) fail('Managed PDF source escapes its managed directory')
    const identity = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    const cached = this.verified.get(path)
    if (cached?.identity === identity && cached.digest === expected) return
    if (hash(await readFile(path)) !== expected) fail('Managed PDF source changed; import the original again')
    this.verified.set(path, { identity, digest: expected })
  }

  async managedRoot() {
    const root = join(this.directory, 'sources')
    let parent, actual
    try { parent = await realpath(this.directory); actual = await realpath(root) }
    catch { fail('Managed PDF source directory is missing; import the original again') }
    if (actual !== join(parent, 'sources') || parent !== resolve(this.directory)) {
      fail('Managed PDF source directory escapes the current store')
    }
    return root
  }

  async exportSource(binding) {
    if (binding?.adapterId !== 'babeldoc') fail('BabelDOC cannot replay another engine source binding')
    const { sourcePath, sourceDigest } = binding
    if (typeof sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(sourceDigest) ||
        typeof sourcePath !== 'string' || !isAbsolute(sourcePath) ||
        basename(dirname(sourcePath)) !== 'sources' ||
        basename(dirname(dirname(sourcePath))) !== basename(this.directory)) {
      fail('PDF source binding has an invalid managed path')
    }
    const savedName = basename(sourcePath)
    if (savedName !== `${sourceDigest}.pdf` &&
        !new RegExp(`^[a-f0-9]{64}-${sourceDigest}\\.pdf$`).test(savedName)) {
      fail('PDF source binding filename does not match its digest')
    }
    const root = await this.managedRoot()
    const owned = join(root, `${this.sourceOwner}-${sourceDigest}.pdf`)
    const local = join(root, savedName)
    // An owned copy takes precedence. The saved basename also supports legacy
    // digest-only records and stores moved together with their PDF directory.
    let path = owned
    try { await stat(owned) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      path = local
    }
    await this.verifySource(path, sourceDigest)
    return path
  }

  async capture(file, temporary) {
    validateSourceLanguage(file.language ?? 'en')
    if (!this.sourceOwner) fail('PDF import requires a store-owned source directory')
    if ((file.path === undefined) === (file.content === undefined)) {
      throw new KernelError('INVALID_ARGUMENT', 'PDF requires exactly one of path or binary content')
    }
    if (file.content !== undefined && !Buffer.isBuffer(file.content)) {
      throw new KernelError('INVALID_ARGUMENT', 'PDF content must be binary')
    }
    const bytes = file.content ?? await readFile(file.path)
    if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      throw new KernelError('INVALID_ARGUMENT', 'Input is not a PDF file')
    }
    const sourceDigest = hash(bytes)
    const sourcePath = join(this.directory, 'sources', `${this.sourceOwner}-${sourceDigest}.pdf`)
    await writeFile(temporary, bytes)
    const { doc } = await this.request('parse', { path: temporary,
      options: { language: file.language ?? 'en' } }, { signal: file.signal, onProgress: file.onProgress })
    // Only a live capture can invalidate the running engine. An older saved
    // binding can block its own replay without affecting other documents.
    if (doc?.sourceBinding?.adapterId === 'babeldoc' && !compatibleBinding(doc.sourceBinding)) {
      this.status = { state: 'unavailable',
        message: `PDF component returned invalid source bindings. Install the matching BabelDOC ${ENGINE_VERSION} runtime.` }
      throw new KernelError('UPSTREAM_FAILURE', this.status.message)
    }
    if (doc?.format !== 'pdf' || doc.sourceBinding?.adapterId !== 'babeldoc' ||
        Object.hasOwn(doc.sourceBinding, 'deliveryId') ||
        !Array.isArray(doc.sourceBinding.records) || !Array.isArray(doc.units) || !doc.units.length) {
      throw new KernelError('UPSTREAM_FAILURE', 'PDF component returned invalid source bindings')
    }
    const orders = new Set(doc.sourceBinding.records.map(item => item.order))
    if (orders.size !== doc.units.length || doc.sourceBinding.records.length !== doc.units.length) {
      fail('PDF source bindings are missing or duplicated')
    }
    for (const unit of doc.units) validatePdfTranslation(doc.sourceBinding, unit, unit.sourceText)
    return { ...doc, title: file.title ?? (file.path ? basename(file.path) : file.name ?? 'PDF document'),
      sourceBinding: { ...doc.sourceBinding, sourcePath, sourceDigest,
        ...(this.deliveryId && { deliveryId: this.deliveryId }) } }
  }

  async publish(temporary, sourcePath, sourceDigest) {
    await mkdir(join(this.directory, 'sources'), { recursive: true })
    await this.managedRoot()
    let created = false
    try { await copyFile(temporary, sourcePath, constants.COPYFILE_EXCL); created = true } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    try { await this.verifySource(sourcePath, sourceDigest) } catch (error) {
      if (created) {
        await cleanupPath(sourcePath, { force: true }, error)
        throw error
      }
      // Capture has already hashed the original. Publish the validated bytes
      // beside the destination and replace the damaged file with one rename.
      const replacement = `${sourcePath}.${randomUUID()}.repair`
      let failure
      try {
        await copyFile(temporary, replacement, constants.COPYFILE_EXCL)
        await this.verifySource(replacement, sourceDigest)
        await rename(replacement, sourcePath)
      } catch (error) { failure = error; throw error } finally {
        try { await cleanupPath(replacement, { force: true }, failure) }
        finally { this.verified.delete(replacement) }
      }
      this.verified.delete(sourcePath)
      await this.verifySource(sourcePath, sourceDigest)
    }
    return created
  }

  async withSourceLock(sourceDigest, operation) {
    const previous = this.sourceLocks.get(sourceDigest) ?? Promise.resolve()
    let release
    const next = new Promise(resolve => { release = resolve })
    this.sourceLocks.set(sourceDigest, next)
    await previous
    try { return await operation() } finally {
      if (this.sourceLocks.get(sourceDigest) === next) this.sourceLocks.delete(sourceDigest)
      release()
    }
  }

  async parse(file) {
    validateSourceLanguage(file.language ?? 'en')
    const work = join(this.directory, 'work')
    await mkdir(work, { recursive: true })
    const temporary = await mkdtemp(join(work, 'import-'))
    let failure
    try {
      const input = join(temporary, 'source.pdf')
      const parsed = await this.capture(file, input)
      const { sourcePath, sourceDigest } = parsed.sourceBinding
      file.signal?.throwIfAborted()
      await this.withSourceLock(sourceDigest, () => this.publish(input, sourcePath, sourceDigest))
      return parsed
    } catch (error) { failure = error; throw error } finally {
      await cleanupPath(temporary, { recursive: true, force: true }, failure)
    }
  }

  async import(file, persist, isReferenced) {
    validateSourceLanguage(file.language ?? 'en')
    const work = join(this.directory, 'work')
    await mkdir(work, { recursive: true })
    const temporary = await mkdtemp(join(work, 'import-'))
    let failure
    try {
      const input = join(temporary, 'source.pdf')
      const parsed = await this.capture(file, input)
      const { sourcePath, sourceDigest } = parsed.sourceBinding
      return await this.withSourceLock(sourceDigest, async () => {
        file.signal?.throwIfAborted()
        const created = await this.publish(input, sourcePath, sourceDigest)
        try { return await persist(parsed) } catch (error) {
          // This path belongs to the locked store. Legacy digest-only sources
          // remain readable through saved bindings and are never cleanup targets.
          if (created) {
            // Persistence may have committed before throwing. If its synchronous
            // reference check also fails, retain the source rather than risk
            // deleting committed data, and preserve the persistence error.
            let referenced = true
            try { referenced = isReferenced(sourcePath) }
            catch (lookupError) { recordCleanupError(error, lookupError) }
            if (!referenced) {
              await cleanupPath(sourcePath, { force: true }, error)
              this.verified.delete(sourcePath)
            }
          }
          throw error
        }
      })
    } catch (error) { failure = error; throw error } finally {
      await cleanupPath(temporary, { recursive: true, force: true }, failure)
    }
  }

  async rebuild(frozen, { signal } = {}) {
    const { sourceBinding } = frozen
    validatePdfExport({ contentMode: frozen.snapshot.contentMode ?? 'accepted-translation',
      targetLang: frozen.snapshot.targetLang, provenance: frozen.document, binding: sourceBinding }, this.deliveryId)
    if (frozen.snapshot.contentMode === 'source') {
      signal?.throwIfAborted()
      const sourcePath = await this.exportSource(sourceBinding)
      const content = await readFile(sourcePath)
      if (hash(content) !== sourceBinding.sourceDigest) fail('Managed PDF source changed; import the original again')
      signal?.throwIfAborted()
      return { content }
    }
    for (const item of frozen.units) validatePdfTranslation(sourceBinding, item.unit, item.text)
    const sourcePath = await this.exportSource(sourceBinding)
    const effectiveBinding = { ...sourceBinding, sourcePath }
    const jobs = join(this.directory, 'work')
    await mkdir(jobs, { recursive: true })
    const temporary = await mkdtemp(join(jobs, 'export-'))
    let failure
    try {
      const docRef = join(temporary, 'source.json')
      const revisionsRef = join(temporary, 'snapshot.json')
      const out = join(temporary, 'result.pdf')
      await writeFile(docRef, JSON.stringify({ document: frozen.document, sourceBinding: effectiveBinding }))
      await writeFile(revisionsRef, JSON.stringify(pdfReplaySnapshot({ ...frozen, sourceBinding: effectiveBinding })))
      const result = await this.request('rebuild', { docRef, revisionsRef, out, format: 'pdf' }, { signal })
      if (result?.path !== out) fail('PDF component returned an unexpected output path')
      const content = await readFile(out)
      if (!content.subarray(0, 1024).includes(Buffer.from('%PDF-'))) fail('PDF component returned invalid output')
      return { content, warnings: result.evidence?.warnings ?? [] }
    } catch (error) { failure = error; throw error } finally {
      await cleanupPath(temporary, { recursive: true, force: true }, failure)
    }
  }
}

export function BabelDOCSource(ctx, config = {}) {
  const storePath = ctx.get('ivoraige.storePath')
  if ((config.deliveryId === undefined && (typeof config.directory !== 'string' || !config.directory)) ||
      typeof storePath !== 'string' || !storePath ||
      (config.storePath !== undefined && (typeof config.storePath !== 'string' || !config.storePath ||
        canonicalPath(config.storePath) !== canonicalPath(storePath)))) {
    throw new KernelError('INVALID_ARGUMENT', 'BabelDOC requires a directory and the host-owned store path')
  }
  const { directory: configured, storePath: _ignored, deliveryId, ...transport } = config
  if (deliveryId !== undefined && (typeof deliveryId !== 'string' || !/^[a-f0-9]{64}$/.test(deliveryId)))
    throw new KernelError('INVALID_ARGUMENT', 'Invalid BabelDOC package identity')
  // A shared profile can retain a different store's directory from installation.
  // Managed originals always belong to the current host's store.
  const directory = deliveryId === undefined ? configured : join(dirname(storePath), 'pdf')
  try {
    if (lstatSync(resolve(directory)).isSymbolicLink()) fail('BabelDOC directory must not be a symlink')
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const root = canonicalPath(directory)
  const client = ctx.get('ivoraige.sidecarFactory').create({ timeoutMs: 600_000, ...transport })
  const runtime = new PdfRuntime({ directory: root, storePath, client, deliveryId })
  ctx.effect(() => () => runtime.client.close())
  ctx.effect(() => ctx.get('ivoraige.parse').register({
    id: 'babeldoc',
    version: ADAPTER_VERSION, bindingSchemaVersion: 1,
    formats: ['pdf'],
    inputKinds: ['bytes', 'managed-resource'], cancellable: true,
    importMode: 'queued',
    ...(deliveryId && { probe: () => runtime.probe() }),
    status: () => ({ ...runtime.status, engineVersion: ENGINE_VERSION }),
    match: file => file.format !== undefined ? (file.format.toLowerCase() === 'pdf' ? 1 : 0) :
      /\.pdf$/i.test(file.path ?? file.name ?? '') ? 0.9 : 0,
    parse: file => runtime.parse(file),
    import: (file, persist, isReferenced) => runtime.import(file, persist, isReferenced),
    validateSourceLanguage,
    validateTranslation: validatePdfTranslation,
    shouldKeepOriginal: shouldKeepPdfOriginal,
    readableText: readablePdfText,
    renderMarkdown: renderPdfMarkdown,
  }))
  ctx.effect(() => ctx.get('ivoraige.outputs').register({
    id: 'pdf', formats: ['pdf'],
    version: ADAPTER_VERSION,
    canRunUnavailable: contentMode => contentMode === 'source',
    supports: (binding, contentMode) => binding?.adapterId === 'babeldoc' &&
      (contentMode === 'source' || runtime.status.state !== 'unavailable'),
    status: () => ({ ...runtime.status }),
    validateExport: request => validatePdfExport(request, deliveryId),
    rebuild: (frozen, options) => runtime.rebuild(frozen, options),
  }))
}
BabelDOCSource.inject = ['ivoraige.parse', 'ivoraige.outputs', 'ivoraige.sidecarFactory', 'ivoraige.storePath']
export default BabelDOCSource
