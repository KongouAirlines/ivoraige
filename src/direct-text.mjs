// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto'
import { realpath, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KernelError } from './errors.mjs'
import { ordinaryTaskId } from './ordinary-request.mjs'
import { defaultServiceState, modelReference } from './translation-selection.mjs'

// A thin client of the same operations used by the text editor. Import and
// translation are separate admissions. A queued import is never resubmitted.
async function completed(call, taskId, kind) {
  for (;;) {
    const { task } = await call('getTask', { taskId, waitSeconds: 5 })
    if (task?.state === 'queued' || task?.state === 'running') continue
    if (task?.state === 'succeeded') return task
    const canceled = ['canceled', 'abandoned'].includes(task?.state)
    throw new KernelError(task?.state === 'paused' ? 'CONFLICT' : 'UPSTREAM_FAILURE',
      task?.error?.message || kind + ' ' + (task?.state ?? 'unavailable'), { taskId, canceled })
  }
}

// IPC requests are single 1 MiB frames. Leave room for Base64, metadata
// and the host envelope. A large pipe uses the normal local file importer.
// Keep this source private until the import (including queued TXT) completes.
async function importSource(text, attached, consume) {
  if (!attached || Buffer.byteLength(text) <= 700 * 1024)
    return consume({ contentBase64: Buffer.from(text).toString('base64') })
  const { ensurePrivateDirectory, createPrivateFile } = await import('./host-permissions.mjs')
  const directory = join(await realpath(tmpdir()), 'ivoraige-text-' + randomUUID())
  await ensurePrivateDirectory(directory)
  const path = join(directory, 'input.txt')
  try {
    await createPrivateFile(path, text)
    return await consume({ path, sourceId: 'manual:' + randomUUID() })
  } finally {
    try { await unlink(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
    await rmdir(directory)
  }
}

export async function directText(invoke, { text, source, target, signal, onTask, onSubmitting, modelRef, routesRevision, attached = false, origin = 'cli' }) {
  const call = async (operation, params = {}) => {
    signal?.throwIfAborted()
    return invoke(operation, params)
  }
  if (!source || !target) {
    const { preference } = await call('getTranslationEntry')
    source ??= preference.languages.source
    target ??= preference.languages.target
  }
  if (source.toLowerCase() === target.toLowerCase())
    throw new KernelError('INVALID_ARGUMENT', 'Choose different source and target languages.', { reason: 'same-language' })
  if (!modelRef) {
    const { settings } = await call('getSettings')
    const state = defaultServiceState(settings)
    if (state !== 'selected') {
      throw new KernelError('PRECONDITION_FAILED', state === 'unset'
        ? 'No default translation service.' : 'The default translation service is unavailable.', { reason: 'service-required' })
    }
    modelRef = modelReference(settings.selected)
    routesRevision = settings.revisions.routes
    if (settings.credentials?.[modelRef.connectionId]?.configured === false)
      throw new KernelError('PRECONDITION_FAILED', 'Missing service credential.', { reason: 'service-required' })
  }
  const document = await importSource(text, attached, async file => {
    const imported = await call('importDocument', {
      ...file, format: 'txt', language: source,
      title: text.trim().split(/\r\n|\n|\r/, 1)[0].slice(0, 72), origin,
    })
    onTask?.({ taskId: imported.taskId, kind: 'import' })
    return imported.document ?? (await completed(call, imported.taskId, 'Import')).result?.document
  })
  if (!document?.id) throw new KernelError('PRECONDITION_FAILED', 'The import returned no document.')
  const docId = document.id
  const requestId = randomUUID()
  const expected = { kind: 'translate', taskId: ordinaryTaskId(requestId, docId) }
  // The tray may stop its short-lived client before the owner can reply.
  // Announce the lookup ID separately from admission. Never replay the call.
  signal?.throwIfAborted()
  onSubmitting?.(expected)
  let reply
  try {
    reply = await call('translate', { docId, mode: 'direct', targetLang: target, modelRef, routesRevision, requestId })
  } catch (error) {
    if (signal?.aborted || !error.code || error.code === 'INTERNAL' ||
        ['outcome-unknown', 'request-cancelled', 'text-request-used'].includes(error.details?.reason))
      onTask?.({ ...expected, unconfirmed: true })
    throw error
  }
  return readDirectText(invoke, { taskId: reply.taskId, signal, onTask })
}

export async function readDirectText(invoke, { taskId, signal, onTask }) {
  const call = async (operation, params) => {
    signal?.throwIfAborted()
    return invoke(operation, params)
  }
  onTask?.({ taskId, kind: 'translate' })
  const task = await completed(call, taskId, 'Translation')
  const { docId, targetLang: target } = task
  if (task.kind !== 'translate' || task.mode !== 'direct' || !docId || !target)
    throw new KernelError('PRECONDITION_FAILED', 'Expected a direct translation task.')
  onTask?.({ taskId, docId, target, kind: 'translate' })
  const chunks = []
  const seen = new Set()
  let cursor, total, translated = false
  do {
    const page = await call('listDirectTranslationUnits',
      { docId, translationTaskId: taskId, ...(cursor ? { cursor } : {}) })
    if (page.coverage?.failed > 0)
      throw new KernelError('UPSTREAM_FAILURE', 'Translation incomplete. Some segments were kept after an error.',
        { reason: 'partial-translation', failed: page.coverage.failed, taskId })
    total ??= page.coverage?.total
    if (!Array.isArray(page.items) || total !== page.coverage?.total || page.targetLang !== target ||
        seen.has(page.nextCursor)) throw new KernelError('PRECONDITION_FAILED', 'Inconsistent translation page.')
    for (const item of page.items) {
      const value = item.readableText ?? item.text
      if (typeof value !== 'string') throw new KernelError('PRECONDITION_FAILED', 'Translation text unavailable.')
      const original = item.sourceText ?? item.unit?.sourceText
      if (page.coverage.translated > 0 && typeof original === 'string' && value.trim() !== original.trim())
        translated = true
      chunks.push(value)
    }
    cursor = page.nextCursor
    if (cursor) seen.add(cursor)
  } while (cursor)
  signal?.throwIfAborted()
  const result = chunks.join('\n\n')
  if (chunks.length !== total || !result.trim())
    throw new KernelError('PRECONDITION_FAILED', 'The translation is incomplete.')
  return { text: result, docId, taskId, target, translated }
}
