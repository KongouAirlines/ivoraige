export const isSettingsPath = path => /^\/settings(?:\/|\?|$)/.test(path)
export const isModelManagerPath = path => path.split('?')[0] === '/models'
export const isSettingsOverlayPath = path => isSettingsPath(path) || isModelManagerPath(path)
export const settingsPageId = path => isModelManagerPath(path) ? 'models' : path.split('?')[0].split('/')[2] || ''

// Presentation only: page identities, registration order and routes stay intact.
// Unclassified contributions share one fallback instead of creating plugin tabs.
export function settingsNavigationGroups(pages) {
  return [
    { id: 'connections', label: '连接与运行', pages: pages.filter(page => page.id === 'models') },
    { id: 'compatibility', label: '兼容设置',
      description: 'PDF 保留原有设置与操作，尚未迁移至插件详情。',
      pages: pages.filter(page => page.id === 'pdf') },
    { id: 'other', label: '其他设置', pages: pages.filter(page => page.id !== 'models' && page.id !== 'pdf') },
  ].filter(group => group.pages.length)
}

export function hashRoute(hash) {
  const path = hash.replace(/^#/, '') || '/'
  if (!path.startsWith('/')) return '/'
  try { decodeURI(path) } catch { return '/' }
  // URLSearchParams owns query decoding. Decoding here too corrupts literal %.
  return path
}

// Settings is an overlay route; its background is a separate, mounted view.
export function settingsLocation(previous, path) {
  return { path, background: isSettingsOverlayPath(path) ? previous.background : path }
}

export function initialSettingsLocation(path) {
  return { path, background: isSettingsOverlayPath(path) ? '/' : path }
}

const HISTORY_KEY = '__ivoraigeSettings'

export function readSettingsHistory(state) {
  const value = state?.[HISTORY_KEY]
  return Number.isSafeInteger(value?.index) && value.index >= 0
    ? { index: value.index, origin: Number.isSafeInteger(value.origin) ? value.origin : null,
        background: typeof value.background === 'string' ? value.background : '/' }
    : null
}

export function settingsHistoryState(state, meta) {
  return { ...(state && typeof state === 'object' ? state : {}), [HISTORY_KEY]: meta }
}

export function nextSettingsHistory(current, location, next, replace = false) {
  const entering = !isSettingsOverlayPath(location.path) && isSettingsOverlayPath(next)
  return {
    index: current.index + (replace ? 0 : 1),
    origin: isSettingsOverlayPath(next) ? (entering ? current.index : current.origin) : null,
    background: isSettingsOverlayPath(next) ? location.background : next,
  }
}

export function reverseSettingsTraversal(current, target) {
  return current.index - target.index
}
