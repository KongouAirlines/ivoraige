import { ownerFetch, checkStreamGeneration } from './host-session.mjs'
import { createStateSync } from '../src/state-sync.mjs'

export const api = async (path, { method = 'GET', body, file, timeout = 20000, keepalive = false, signal } = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await ownerFetch(`/api${path}`, {
      method,
      headers: file ? { 'Content-Type': 'application/octet-stream', 'X-Ivoraige-Import': encodeURIComponent(JSON.stringify(body)) } :
        body ? { 'Content-Type': 'application/json' } : {},
      body: file ?? (body ? JSON.stringify(body) : undefined),
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal, ...(keepalive ? { keepalive } : {}),
      cache: 'no-store',
    })
    const data = await response.json()
    if (!response.ok) {
      const error = new Error(data.error?.message || `请求失败 (${response.status})`)
      error.code = data.error?.code
      error.details = data.error?.details
      throw error
    }
    return data
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('请求超时，请检查内核连接后重试。')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export const query = values => {
  const q = new URLSearchParams()
  Object.entries(values).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
  })
  return `?${q}`
}

export async function allPages(path, params = {}, onPage) {
  const items = []
  let cursor
  do {
    const page = await api(path + query({ ...params, limit: 500, cursor }))
    onPage?.(page)
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

export function observeOwnerState({ onState, onStatus }) {
  return createStateSync({
    connect({ onReady, onNotice, onDisconnect }) {
      const stream = new EventSource('/api/events/state')
      const read = listener => event => {
        try {
          listener(JSON.parse(event.data))
        } catch {
          onDisconnect()
        }
      }
      stream.addEventListener('state.ready', read(value => {
        if (checkStreamGeneration(value.generation)) onReady(value)
      }))
      stream.addEventListener('state.invalidated', read(onNotice))
      stream.addEventListener('resync-required', read(onNotice))
      stream.onerror = onDisconnect
      return () => stream.close()
    },
    async snapshot(ready, { signal }) {
      const response = await ownerFetch(
        '/api/state?subscriptionId=' + encodeURIComponent(ready.subscriptionId),
        { signal, cache: 'no-store' }
      )
      if (!response.ok) throw new Error('State synchronization failed')
      return response.json()
    },
    onState,
    onStatus,
  })
}
