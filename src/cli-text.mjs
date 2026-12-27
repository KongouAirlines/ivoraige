// SPDX-License-Identifier: MIT
import { KernelError } from './errors.mjs'
import { resourcePolicy } from './resource-policy.mjs'
import { directText, readDirectText } from './direct-text.mjs'

export const textUsage = `ivoraige text "The afternoon train leaves at three." [--from en --to zh-CN]
ivoraige text [--from LANG] [--to LANG] < input.txt
ivoraige text --task ID  (read an existing direct translation without sending text again)
Use one argument or UTF-8 stdin (up to 7 MiB). Use -- before text starting with --.
Defaults come from the saved language pair and default service. Configure with ivoraige setup.
The source and tasks are saved locally. Only complete translated text goes to stdout.
`

function invalid(message) { throw new KernelError('INVALID_ARGUMENT', message) }

function language(code) {
  if (!code) return
  if (/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(code)) {
    try { return Intl.getCanonicalLocales(code)[0] } catch {}
  }
  invalid('Use a language code such as en or zh-CN with --from and --to.')
}

export async function readText(args, options, stdin, signal) {
  if (args.length > 1 || Object.keys(options).some(key =>
    !['store', 'registry-root', 'settings-dir', 'plugin-release', 'url', 'from', 'to', 'task'].includes(key)))
    invalid(textUsage.trimEnd())
  if (options.task && (options.from || options.to || args.length || !/^[a-z0-9._-]+$/i.test(options.task)))
    invalid('Use ivoraige text --task ID without text or language overrides.')
  const source = language(options.from), target = language(options.to)
  if (source && source === target) invalid('Choose different --from and --to languages.')
  let text = args[0]
  const limit = resourcePolicy.uploadFileBytes
  if (text !== undefined && Buffer.byteLength(text) > limit) invalid('Text exceeds the 7 MiB import limit.')
  signal.throwIfAborted()
  if (!stdin.isTTY) {
    const chunks = []
    let size = 0
    const stop = () => stdin.destroy()
    signal.addEventListener('abort', stop, { once: true })
    try {
      for await (const value of stdin) {
        const chunk = Buffer.from(value)
        if (!chunk.length) continue
        if (options.task) invalid('The --task option cannot be combined with stdin text.')
        if (text !== undefined) invalid('Supply text either as an argument or via stdin, not both.')
        size += chunk.length
        if (size > limit) invalid('Text exceeds the 7 MiB import limit.')
        chunks.push(chunk)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof KernelError) throw error
      invalid('Unable to read text from stdin.')
    } finally { signal.removeEventListener('abort', stop) }
    signal.throwIfAborted()
    if (chunks.length) {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
      catch { invalid('Expected UTF-8 text on stdin.') }
    }
  }
  if (options.task) return { taskId: options.task }
  if (!text?.trim()) invalid('Enter non-empty text.\n' + textUsage.trimEnd())
  if (text.includes('\0') || !text.isWellFormed()) invalid('Expected plain UTF-8 text.')
  return { text, source, target }
}

export async function printText(invoke, input, { stdout, stderr, signal, store, attached }) {
  let job
  try {
    const run = input.taskId ? readDirectText : directText
    const result = await run(invoke, { ...input, attached, signal, onTask: task => { job = task } })
    if (input.sample && !result.translated) {
      stderr.write('No translated sample. The result kept the original text.\n')
      return 4
    }
    stdout.write(result.text + '\n')
    return 0
  } catch (error) {
    if (signal.aborted || error.details?.reason === 'request-cancelled')
      stderr.write('Stopped waiting. Check your tasks before submitting again.\n')
    else if (error.details?.reason === 'service-required')
      stderr.write('Configure a default service with ivoraige setup.\n')
    else if (error.details?.reason === 'same-language')
      stderr.write('Set both --from and --to to override the saved pair.\n')
    if (job?.unconfirmed) stderr.write('Translation request unconfirmed. Check this task before trying again.\n')
    if (job?.taskId) {
      if (store) stderr.write('Use the same --store for the commands below.\n')
      stderr.write('Inspect with ivoraige task ' + job.taskId + '\n')
      if (job.kind === 'translate' && error.details?.reason !== 'partial-translation')
        stderr.write('Read the result with ivoraige text --task ' + job.taskId + '\n')
    }
    if (job?.kind === 'translate' && error.details?.reason === 'partial-translation')
      stderr.write('Retry failed segments with ivoraige translate ' + job.docId + ' --target-lang ' + job.target +
        ' --mode direct --retry-failed-from ' + job.taskId + '\n')
    if (signal.aborted) return 5
    throw error
  }
}
