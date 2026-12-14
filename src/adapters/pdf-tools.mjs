// SPDX-License-Identifier: MIT
import { mkdtemp, readFile, realpath, rm, lstat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { KernelError } from '../errors.mjs'
import { SidecarClient } from '../sidecar.mjs'

const defaultRunner = fileURLToPath(new URL('../../sidecars/pdf-tools/runner.py', import.meta.url))
const maxPdfBytes = 128 * 1024 * 1024
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const invalid = message => new KernelError('INVALID_ARGUMENT', message)
const header = bytes => bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))

// Owner resolves a document/artifact before invoking this component. Inbound
// protocol data never supplies a command, options to a CLI, or a file path.
export function createPdfTools({ command, args = [defaultRunner], timeoutMs = 600_000 } = {}) {
  const client = new SidecarClient({ command, args, timeoutMs })
  async function document(method, request, keys, producesPdf = false) {
    const { content, signal, onProgress } = request ?? {}
    if (!Buffer.isBuffer(content) || content.length > maxPdfBytes || !header(content)) {
      throw invalid('PDF tools require valid PDF bytes of at most 128 MiB')
    }
    const root = await realpath(tmpdir())
    const directory = await mkdtemp(join(root, 'ivoraige-pdf-tool-'))
    try {
      const path = join(directory, 'source.pdf')
      const out = join(directory, 'result.pdf')
      await writeFile(path, content, { flag: 'wx', mode: 0o600 })
      const input = Object.fromEntries(keys.filter(key => request[key] !== undefined).map(key => [key, request[key]]))
      const result = await client.request(method, { path, ...(producesPdf ? { out } : {}), ...input }, { signal, onProgress })
      if (!producesPdf) return result
      const info = await lstat(out)
      if (!info.isFile() || info.size > maxPdfBytes || info.size !== result?.size || await realpath(out) !== resolve(out)) {
        throw new KernelError('UPSTREAM_FAILURE', 'PDF tool returned an invalid output')
      }
      const bytes = await readFile(out)
      if (!header(bytes) || sha256(bytes) !== result.sha256) {
        throw new KernelError('UPSTREAM_FAILURE', 'PDF tool output does not match its recorded digest')
      }
      const { size, sha256: digest, ...metadata } = result
      return { content: bytes, ...metadata }
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  }
  return {
    probe: ({ signal } = {}) => client.request('tools.probe', {}, { signal }),
    inspect: request => document('tools.inspect', request, []),
    suggestBookmarks: request => document('tools.suggestBookmarks', request,
      ['tocText', 'tocPages', 'pageOffset', 'ocrToc', 'languages']),
    writeBookmarks: request => document('tools.writeBookmarks', request, ['entries', 'replace'], true),
    makeSearchable: request => document('tools.makeSearchable', request, ['pages', 'languages'], true),
    close: () => client.close(),
  }
}
