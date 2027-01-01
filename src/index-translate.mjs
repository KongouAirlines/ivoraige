// SPDX-License-Identifier: MIT
import { fetch } from 'undici'
import { KernelError } from './errors.mjs'
import { completionChunks } from './chat-completion.mjs'

// Receive long completions as they are generated. No local relay or login
// is needed for the public endpoint.
const id = 'bilibili-index-translate'
const model = 'Index-Translate-35B-A3B'
const baseURL = 'https://index-translate.bilibili.com/v1'
const headers = { 'User-Agent': 'Index-Translate-Client/1.0' }
const body = { stream: true, stream_options: { include_usage: true },
  temperature: 0, chat_template_kwargs: { enable_thinking: false } }

// Follow the single-user-turn API while preserving the kernel's exact
// instruction and data envelope for translation, preview and rewriting.
function messagesFor(system, text) {
  return [{ role: 'user', content: system ? system + '\n\n' + text : text }]
}

export const indexTranslate = {
  descriptor: { id, label: 'bilibili', model, baseURL },
  defaults: { provider: id, model, api: 'openai-completions', baseURL, contextWindow: 8192, maxTokens: 4096 },
  request: { headers, body, messagesFor },
  async *stream({ messages, system, maxTokens, signal }) {
    const failure = () => new KernelError('UPSTREAM_FAILURE', 'Invalid translation response', { stage: 'model' })
    const content = messages[0]?.content
    if (messages.length !== 1 || messages[0].role !== 'user' || !Array.isArray(content) ||
        content.length !== 1 || content[0].type !== 'text') throw failure()
    signal?.throwIfAborted()
    const response = await fetch(baseURL + '/chat/completions', {
      method: 'POST', signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ ...body, model, max_tokens: Math.min(4096, maxTokens ?? 4096),
        messages: messagesFor(system, content[0].text) }),
    })
    if (response.status === 429) {
      await response.body?.cancel()
      throw new KernelError('UPSTREAM_FAILURE', 'Translation service rate limit reached',
        { stage: 'model', reason: 'rate-limited' })
    }
    if (response.status === 504) {
      await response.body?.cancel()
      throw new KernelError('UPSTREAM_FAILURE', 'Translation service timed out',
        { stage: 'model', reason: 'upstream-timeout' })
    }
    let usage
    for await (const chunk of completionChunks(response, failure)) {
      signal?.throwIfAborted()
      if (chunk.text) yield { type: 'text-delta', index: 0, text: chunk.text }
      if (chunk.usage) usage = chunk.usage
    }
    signal?.throwIfAborted()
    if (Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens > 0 &&
        Number.isSafeInteger(usage.completion_tokens) && usage.completion_tokens > 0) {
      yield { type: 'usage', usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  },
}
