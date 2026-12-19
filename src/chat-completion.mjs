// SPDX-License-Identifier: MIT
// Bound the decompressed body before decoding untrusted model output.
const MAX_RESPONSE_BYTES = 131072

export async function readCompletion(response, modelFailure) {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw modelFailure('response')
  }
  const reader = response.body.getReader()
  let bytes = 0, text = ''
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw modelFailure('size')
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally { reader.releaseLock() }
  let payload
  try { payload = JSON.parse(text + decoder.decode()) }
  catch { throw modelFailure('response') }
  const choice = payload?.choices?.[0]
  const result = choice?.message?.content
  if (choice?.finish_reason !== 'stop' || typeof result !== 'string' || !result.trim())
    throw modelFailure('text')
  return { text: result, usage: payload.usage }
}
