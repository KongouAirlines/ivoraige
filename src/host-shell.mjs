// Keep the action contract usable by the independent tray without loading the
// application or its runtime dependencies until an actual control is requested.
const exitLocal = async options => (await import('./host-client.mjs')).exitAndObserve(options)

export function isHostUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
}

// An old window must never stop a newly elected owner. Consume just one
// acceptance and its matching proof, even if the reply was lost or is late.
export async function stopHostGeneration({ store, expectedGeneration }, stop = exitLocal) {
  if (!isHostUuid(expectedGeneration)) return 'unknown'
  try {
    const answer = await stop({ store, expectedGeneration, budgetMs: 15_000 })
    const proof = answer?.exitObservation
    if (answer?.accepted !== true || answer.generation !== expectedGeneration || !isHostUuid(answer.operationId) ||
        proof?.generation !== expectedGeneration || proof.operationId !== answer.operationId) return 'unknown'
    if (answer.operationStatus === 'blocked') return 'blocked'
    if (proof.observation !== 'stopped' || proof.processExited !== true || proof.ownerReleased !== true)
      return 'pending-stop'
    return proof.cleanupOutcome === 'confirmed' ? 'stopped' : 'stopped-unconfirmed'
  } catch (error) {
    return error?.details?.reason === 'stale-generation' ? 'changed' : 'unknown'
  }
}

// Never toggle from a cached bit. A command sets one explicit value on the
// paired generation. If acknowledgement is lost, only a fresh read may follow.
export async function setHostMcp({ store, expectedGeneration, enabled }, {
  attach = async options => (await import('./host-client.mjs')).attachHost(options),
  summary = async options => (await import('./host-client.mjs')).observeHostSummary(options),
} = {}) {
  if (!isHostUuid(expectedGeneration) || typeof enabled !== 'boolean') return { status: 'unknown' }
  let owner
  try {
    owner = await attach({ store, timeoutMs: 5000 })
    if (owner.generation !== expectedGeneration) return { status: 'changed' }
    const { state, ownerProcess } = owner.attached
    if (state?.generation !== expectedGeneration || state.lifetime !== 'resident' ||
        state.state !== 'ready' || !state.acceptingBusiness || state.storeOwnership !== 'held' ||
        !Number.isInteger(ownerProcess?.pid) || ownerProcess.pid < 1) return { status: 'unknown' }
    try { await owner.client.request('shellMcp', { enabled }, { timeoutMs: 5000 }) }
    catch (error) {
      if (error?.details?.reason === 'stale-generation') return { status: 'changed' }
      // The request may have taken effect. Do not reconnect to write again.
    }
    const current = await summary({ store, timeoutMs: 5000 })
    if (current?.generation && current.generation !== expectedGeneration) return { status: 'changed' }
    if (current?.status !== 'ready' || current.generation !== expectedGeneration ||
        current.ownerPid !== ownerProcess.pid) return { status: 'unknown' }
    const mcp = current.mcp
    if (mcp?.available !== true || mcp.busy !== false || mcp.enabled !== enabled)
      return { status: 'mcp-failed' }
    return current
  } catch (error) {
    if (!owner && error?.details?.reason === 'owner-absent') return { status: 'absent' }
    if (!owner && error?.details?.reason === 'temporary-owner') return { status: 'temporary' }
    return { status: 'unknown' }
  } finally { await owner?.dispose() }
}
