import { zh } from './locales/zh.mjs'

export const isSettingsPath = path => /^\/settings(?:\/|\?|$)/.test(path)
export const isServicePath = path => path.split('?')[0] === '/services'
export const isModelManagerPath = path => isServicePath(path) || path.split('?')[0] === '/models'
export const pdfPluginPath = '/plugins/pdf'
export const isPluginListPath = path => /^\/plugins(?:\/[^/?]+)?(?:\?|$)/.test(path)
export const canonicalPluginPath = path => path.replace(/^\/(?:settings|plugins)\/pdf(?=\?|$)/, '/plugins/babeldoc')
const isPdfPluginPath = path => path.split('?')[0] === pdfPluginPath
const legacyPdfSettingsPath = '/settings/pdf'
export const isLegacyPdfSettingsPath = path => path.split('?')[0] === legacyPdfSettingsPath
export const canonicalPdfDetail = path => pdfPluginPath + path.slice(legacyPdfSettingsPath.length)
export const isPdfDetailPath = path => isPdfPluginPath(path) || isLegacyPdfSettingsPath(path)
export const isSettingsOverlayPath = path => isSettingsPath(path) || isModelManagerPath(path) || isPluginListPath(path)
export const translationSettingsPath = '/settings/translation'
export const translationPreviewSettingsPath = translationSettingsPath + '/preview'
export const isTranslationSettings = path => [translationSettingsPath, translationPreviewSettingsPath].includes(path.split('?')[0])
export const settingsPageId = path => isModelManagerPath(path) ? 'models'
  : isPdfDetailPath(path) ? 'pdf' : path.split('?')[0] === translationPreviewSettingsPath
    ? 'translation/preview' : path.split('?')[0].split('/')[2] || ''
export const samePdfDetail = (current, next) =>
  /^\/plugins\/babeldoc(?:\?|$)/.test(canonicalPluginPath(current)) &&
  /^\/plugins\/babeldoc(?:\?|$)/.test(canonicalPluginPath(next))

// Model/connection and PDF have their own workspace entries and remain deep
// linkable, but they are not application preference categories.
export function settingsNavigationItems(pages, { appearance = false, entries = false, translation = false, preview = false } = {},
  t = message => zh[message] || message, localize = (_labels, fallback) => fallback) {
  const supported = new Map(pages.filter(page => !['models', 'pdf', 'appearance', 'interfaces', 'translation', 'translation/preview'].includes(page.id))
    .map(page => [page.id, page]))
  const items = []
  const take = (id, label) => {
    if (supported.delete(id)) items.push({ id, label: t(label) })
  }
  take('general', 'General')
  if (appearance) items.push({ id: 'appearance', label: t('Appearance') })
  if (translation) items.push({ id: 'translation', label: t('Translation settings') })
  if (preview) items.push({ id: 'translation/preview', label: t('Preview'), nested: true })
  if (entries) items.push({ id: 'interfaces', label: t('Interfaces') })
  take('runtime', 'Connection and runtime')
  take('data', 'Data and storage')
  take('about', 'About and diagnostics')
  return [...items, ...[...supported.values()].map(page => ({ ...page, label: localize(page.labels, page.label) }))]
}

export function hashRoute(hash) {
  const path = hash.replace(/^#/, '') || '/'
  if (!path.startsWith('/')) return '/'
  try { decodeURI(path) } catch { return '/' }
  // URLSearchParams owns query decoding. Decoding here too corrupts literal %.
  const [base, query] = path.split('?')
  const params = new URLSearchParams(query)
  if (['/settings/models', '/models', '/services'].includes(base) && params.get('tab') === 'preview' &&
      !params.has('new') && !params.has('connection') && !params.has('provider') && !params.has('model'))
    return translationPreviewSettingsPath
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
