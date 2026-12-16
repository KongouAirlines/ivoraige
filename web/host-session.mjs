let session = null

export const ownerSessionLost = () => session === null

export function subscribeOwnerLoss(listener) {
  window.addEventListener('ivoraige:owner-lost', listener)
  return () => window.removeEventListener('ivoraige:owner-lost', listener)
}

function expire(owner) {
  if (session !== owner || !owner) return
  session = null
  globalThis.window?.dispatchEvent(new Event('ivoraige:owner-lost'))
}

export function checkStreamGeneration(generation) {
  // Malformed frames follow the normal state-sync recovery path.
  if (session && typeof generation === 'string' && session.generation !== generation) expire(session)
  return !!session
}

function validSession(value) {
  return typeof value?.csrfToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.csrfToken)
    && typeof value.generation === 'string' && value.generation.length > 0
    && typeof value.dataDomainRef === 'string' && value.dataDomainRef.length > 0
}

function takeFragment(location, history) {
  if (!location.hash.startsWith('#owner=')) return null
  const credential = location.hash.slice('#owner='.length)
  // Remove the fragment before any request or UI initialization. It never
  // enters a query string, storage, Referer, diagnostic, or browser history.
  history.replaceState(history.state, '', `${location.pathname}${location.search}`)
  return /^[A-Za-z0-9_-]{43}$/.test(credential) ? credential : ''
}

export async function bootstrapOwnerSession({ location = globalThis.location,
  history = globalThis.history, fetchImpl = globalThis.fetch } = {}) {
  session = null
  let credential
  try {
    credential = takeFragment(location, history)
    if (credential === '') return { authorized: false }
    const response = credential !== null
      ? await fetchImpl('/api/host/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential }), credentials: 'same-origin', cache: 'no-store' })
      : await fetchImpl('/api/host/session/refresh', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
    credential = null
    if (!response.ok) return { authorized: false }
    const result = await response.json()
    if (!validSession(result)) return { authorized: false }
    session = result
    return { authorized: true, dataDomainRef: result.dataDomainRef, generation: result.generation }
  } catch { return { authorized: false } }
}

export async function ownerFetch(url, options = {}) {
  const target = new URL(url, globalThis.location.origin)
  if (target.origin !== globalThis.location.origin || !target.pathname.startsWith('/api/'))
    throw new Error('Owner request must remain on this page origin')
  const method = options.method ?? 'GET'
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  const owner = session
  const requireCurrent = () => {
    if (!owner || session !== owner) throw new Error('Local authorization required')
  }
  requireCurrent()
  const headers = new Headers(options.headers)
  // A new owner can use this page's origin and receive a newly paired cookie.
  headers.set('X-Ivoraige-Generation', owner.generation)
  const send = async () => {
    if (write) headers.set('X-Ivoraige-CSRF', owner.csrfToken)
    const result = await fetch(url, { ...options, method, headers, credentials: 'same-origin', cache: 'no-store' })
    requireCurrent()
    return result
  }
  let response = await send()
  // Retry only an explicit pre-dispatch CSRF rejection, once, for the exact
  // original owner. A late refresh must not restore a revoked session.
  if (write && response.status === 403 && response.headers.get('X-Ivoraige-CSRF-Refresh') === 'required' &&
      !(typeof ReadableStream !== 'undefined' && options.body instanceof ReadableStream)) {
    const refreshed = await fetch('/api/host/session/refresh', { method: 'POST',
      headers: { 'X-Ivoraige-Generation': owner.generation },
      credentials: 'same-origin', cache: 'no-store', signal: options.signal })
    if (refreshed.ok) {
      const result = await refreshed.json()
      if (!validSession(result) || result.generation !== owner.generation || result.dataDomainRef !== owner.dataDomainRef) {
        expire(owner)
      }
      requireCurrent()
      owner.csrfToken = result.csrfToken
      response = await send()
    } else if (refreshed.status === 401) response = refreshed
  }
  if (response.status === 401) expire(owner)
  return response
}

export function clearOwnerSession() { session = null }
