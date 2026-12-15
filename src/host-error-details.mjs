// SPDX-License-Identifier: MIT
import { z } from 'zod'

// Only this documented business error carries structured recovery data through
// OwnerIPC. Use the same projection on both sides. Never forward arbitrary
// exception details, provider diagnostics, source text or a whole request.
const reasonId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/)
const versions = z.array(z.number().int().nonnegative()).min(1).max(128)
const label = z.string().min(1).max(256).regex(/^[^\p{Cc}\p{Cf}]+$/u).nullable()
const unit = z.string().regex(/^[a-f\d]{32}\.(?:0|[a-z1-9][a-z\d]{0,10})$/)
const task = z.string().regex(/^[a-f\d]{32}\.[a-f\d]{32}$/)
const blockedRetry = z.strictObject({
  reason: z.literal('blocked-retry-segments'),
  blocked: z.array(z.strictObject({
    taskId: task,
    provider: label, model: label, configurationTag: z.string().regex(/^[a-f\d]{8}$/).optional(),
    segments: z.array(z.strictObject({ unitId: unit, number: z.number().int().positive() })).min(1),
  })).min(1),
  availableUnitIds: z.array(unit),
})

function retryDocument(request) {
  const params = request?.params
  let input
  if (request?.action === 'business') {
    if (params?.method === 'translate') input = params.input
    if (params?.method === 'cli.invoke' && params.input?.operation === 'translate') input = params.input.input
  } else if (request?.action === 'mcp.call' && params?.name === 'ivoraige_translate') input = params.input
  if (input?.fillMissing !== true || input.mode !== 'careful' ||
      typeof input.docId !== 'string' || !/^[a-f\d]{32}$/.test(input.docId)) return
  const ids = input.retryFailedTaskIds ?? [input.retryFailedFrom]
  const prefix = input.docId + '.'
  if (!Array.isArray(ids) || input.retryFailedTaskIds !== undefined &&
      (ids.length < 2 || input.retryFailedFrom !== undefined) ||
      !ids.every(id => task.safeParse(id).success && id.startsWith(prefix)) || new Set(ids).size !== ids.length) return
  const selected = input.unitIds
  if (selected !== undefined && (!Array.isArray(selected) || selected.length === 0 ||
      new Set(selected).size !== selected.length)) return
  return { prefix, selected }
}

export function hostErrorDetails(code, details, request, maxBytes) {
  if (code === 'INTERNAL' || !reasonId.safeParse(details?.reason).success) return { reason: 'internal-error' }
  const { reason } = details
  if (reason === 'interface-version-unsupported' && details.supportedMinors?.length <= 128 &&
      versions.safeParse(details.supportedMinors).success)
    return { reason, supportedMinors: details.supportedMinors }
  if (reason !== 'blocked-retry-segments') return { reason }
  if (code !== 'PRECONDITION_FAILED') return { reason: 'internal-error' }
  const document = retryDocument(request)
  if (!document) return { reason }
  // Check counts before allocating schema issues or clones for dense arrays.
  // Every valid entry includes at least one 32-byte document id.
  const limit = Math.floor(maxBytes / 32)
  if (!Array.isArray(details.blocked) || !Array.isArray(details.availableUnitIds) ||
      details.blocked.length > limit || details.availableUnitIds.length > limit) return { reason }
  let count = details.availableUnitIds.length
  for (const group of details.blocked) {
    if (!Array.isArray(group?.segments)) return { reason }
    count += group.segments.length
    if (count > limit) return { reason }
  }
  const parsed = blockedRetry.safeParse(details)
  if (!parsed.success) return { reason }
  const { prefix, selected } = document
  const seen = new Set(parsed.data.availableUnitIds)
  const sources = new Set()
  if (seen.size !== parsed.data.availableUnitIds.length || [...seen].some(id => !id.startsWith(prefix))) return { reason }
  for (const group of parsed.data.blocked) {
    // A previous batch can refer back to its original frozen source tasks.
    if (!group.taskId.startsWith(prefix) || sources.has(group.taskId)) return { reason }
    sources.add(group.taskId)
    for (const { number, unitId } of group.segments) {
      if (unitId !== prefix + (number - 1).toString(36) || seen.has(unitId)) return { reason }
      seen.add(unitId)
    }
  }
  if (selected && (selected.length !== seen.size || !selected.every(id => seen.has(id)))) return { reason }
  // Errors remain single-frame. Drop the entire selection on overflow, never
  // imply that a partial selection is exhaustive.
  return Buffer.byteLength(JSON.stringify(parsed.data)) <= maxBytes ? parsed.data : { reason }
}
