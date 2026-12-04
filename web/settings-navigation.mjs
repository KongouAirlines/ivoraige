export const isSettingsPath = path => /^\/settings(?:\/|\?|$)/.test(path)
export const isModelManagerPath = path => path.split('?')[0] === '/models'
export const pdfPluginPath = '/plugins/pdf'
const isPdfPluginPath = path => path.split('?')[0] === pdfPluginPath
const legacyPdfSettingsPath = '/settings/pdf'
export const isLegacyPdfSettingsPath = path => path.split('?')[0] === legacyPdfSettingsPath
export const canonicalPdfDetail = path => pdfPluginPath + path.slice(legacyPdfSettingsPath.length)
export const isPdfDetailPath = path => isPdfPluginPath(path) || isLegacyPdfSettingsPath(path)
export const isSettingsOverlayPath = path => isSettingsPath(path) || isModelManagerPath(path) || isPdfPluginPath(path)
export const settingsPageId = path => isModelManagerPath(path) ? 'models'
  : isPdfDetailPath(path) ? 'pdf' : path.split('?')[0].split('/')[2] || ''
export const samePdfDetail = (current, next) => isPdfDetailPath(current) && isPdfDetailPath(next)

// Application settings keep the same registration order and omit resource-only pages.
// Unclassified contributions share one fallback instead of creating plugin tabs.
export function settingsNavigationGroups(pages) {
  return [
    { id: 'connections', label: '连接与运行',
      pages: pages.filter(page => page.id === 'models' || page.id === 'runtime') },
    { id: 'other', label: '其他设置', pages: pages.filter(page => !['models', 'runtime', 'pdf'].includes(page.id)) },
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
