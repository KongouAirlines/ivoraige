import { reportFailure } from './diagnostics.mjs'
import { ERROR_STATUSES, KernelError } from './errors.mjs'

export const API_VERSION = '2.0'
export const serialize = value => JSON.stringify(value)
export function errorEnvelope(error) {
  const code = error instanceof KernelError && Object.hasOwn(ERROR_STATUSES, error.code) ? error.code : 'INTERNAL'
  const canceled = error?.details?.canceled === true
  const traceId = code === 'INTERNAL' ? reportFailure(error) : undefined
  const details = traceId ? { traceId, ...(canceled ? { canceled: true } : {}) } : error?.details ?? {}
  const status = ERROR_STATUSES[code]
  return { status, body: { apiVersion: API_VERSION, error: { code,
    message: code === 'INTERNAL' ? 'Internal operation failed' : error.message, details } },
    exitCode: details.canceled ? 5 : status < 404 ? 2 : status < 500 || status === 503 ? 3 : 4 }
}
