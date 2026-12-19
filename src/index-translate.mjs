// SPDX-License-Identifier: MIT
import { fetch } from 'undici'
import { KernelError } from './errors.mjs'
import { readCompletion } from './chat-completion.mjs'

// The public endpoint accepts a single non-streamed chat completion. The
// adapter supplies the documented client identity, never a provider login.
const id = 'bilibili-index-translate'
const model = 'Index-Translate-35B-A3B'
const baseURL = 'https://index-translate.bilibili.com/v1'
const headers = { 'User-Agent': 'Index-Translate-Client/1.0' }
const body = { temperature: 0, chat_template_kwargs: { enable_thinking: false } }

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
      body: JSON.stringify({ ...body, model, stream: false, max_tokens: Math.min(4096, maxTokens ?? 4096),
        messages: messagesFor(system, content[0].text) }),
    })
    if (response.status === 429) {
      await response.body?.cancel()
      throw new KernelError('UPSTREAM_FAILURE', 'Translation service rate limit reached',
        { stage: 'model', reason: 'rate-limited' })
    }
    const { text, usage } = await readCompletion(response, failure)
    signal?.throwIfAborted()
    yield { type: 'text-delta', index: 0, text }
    if (Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens > 0 &&
        Number.isSafeInteger(usage.completion_tokens) && usage.completion_tokens > 0) {
      yield { type: 'usage', usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  },
}
