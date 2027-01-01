// SPDX-License-Identifier: MIT
import { EventSourceParserStream } from 'eventsource-parser/stream'

// A token stream can carry thousands of JSON envelopes. Bound the decoded
// text separately so those envelopes do not eat the translation budget.
const MAX_RESPONSE_BYTES = 131072
const MAX_STREAM_BYTES = 4 * 1024 * 1024

function boundedBody(body, limit, fail) {
  let bytes = 0
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > limit) throw fail('size')
      controller.enqueue(chunk)
    },
  }))
}

export async function* completionChunks(response, fail) {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw fail('response')
  }
  // Some compatible servers return a complete JSON reply even when asked
  // for SSE. Consume that reply in place, never resend the source.
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
    const body = boundedBody(response.body, MAX_RESPONSE_BYTES, fail)
    let payload
    try { payload = await new Response(body).json() }
    catch (error) {
      if (error instanceof SyntaxError) throw fail('response')
      throw error
    }
    const choice = payload?.choices?.[0]
    const text = choice?.message?.content
    if (choice?.finish_reason !== 'stop' || typeof text !== 'string' || !text.trim()) throw fail('text')
    yield { text, usage: payload.usage }
    return
  }

  const events = boundedBody(response.body, MAX_STREAM_BYTES, fail)
    .pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))
    .pipeThrough(new EventSourceParserStream({ onError() { throw fail('response') } }))
  let bytes = 0, hasText = false, stopped = false, done = false, usage
  for await (const { data, event } of events) {
    if (event === 'error' || done) throw fail('response')
    if (data.trim() === '[DONE]') {
      // Drain the HTTP body normally so undici can reuse its connection.
      done = true
      continue
    }
    let chunk
    try { chunk = JSON.parse(data) } catch { throw fail('response') }
    if (!chunk || chunk.error) throw fail('response')
    if (chunk.usage) usage = chunk.usage
    const choice = chunk.choices?.[0]
    if (!choice) continue // Usage-only frames may follow the final delta.
    if (stopped || (choice.finish_reason != null && choice.finish_reason !== 'stop')) throw fail('text')
    const text = choice.delta?.content
    if (text != null && typeof text !== 'string') throw fail('response')
    if (text) {
      bytes += Buffer.byteLength(text)
      if (bytes > MAX_RESPONSE_BYTES) throw fail('size')
      if (text.trim()) hasText = true
      yield { text }
    }
    stopped = choice.finish_reason === 'stop'
  }
  if (!stopped || !done || !hasText) throw fail('text')
  if (usage) yield { usage }
}
