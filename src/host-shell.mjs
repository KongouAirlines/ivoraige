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
