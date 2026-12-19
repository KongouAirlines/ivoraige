import { defaultTranslationLanguages } from './translation-languages.mjs'

export function modelReference(item) {
  const connectionId = item?.connectionId ?? item?.provider
  return typeof connectionId === 'string' && connectionId && typeof item.model === 'string' && item.model
    ? { connectionId, model: item.model } : null
}

export const serviceKey = item => {
  const ref = modelReference(item)
  return ref ? JSON.stringify([ref.connectionId, ref.model]) : ''
}

export const defaultTranslationEntry = { mode: 'remember', fixed: null, last: null, languages: defaultTranslationLanguages }

export function translationServiceChoices(settings) {
  return (settings?.savedModels ?? []).flatMap(item => {
    const ref = modelReference(item)
    if (!ref || !Object.hasOwn(settings.routes ?? {}, ref.connectionId) || !settings.routes[ref.connectionId]) return []
    return [{ ...item, ...ref, key: serviceKey(ref) }]
  })
}

export function initialTranslationModel(settings, preference, allowOverride) {
  if (!allowOverride) return modelReference(settings?.selected)
  const preferred = preference.mode === 'fixed' ? preference.fixed : preference.last ?? settings?.selected
  const key = serviceKey(preferred)
  return modelReference(translationServiceChoices(settings).find(item => item.key === key))
}

// Setup and one-shot commands use the formal selection. An open editor
// applies its own preference above and never implicitly repairs a broken link.
export function defaultServiceState(settings) {
  if (!settings) return 'unavailable'
  if (!settings.selected) return 'unset'
  const key = serviceKey(settings.selected)
  return translationServiceChoices(settings).some(item => item.key === key) ? 'selected' : 'missing'
}

export function selectSavedService(settings, item) {
  const key = serviceKey(item)
  const saved = translationServiceChoices(settings).find(row => row.key === key)
  if (!saved) return null
  return { provider: saved.connectionId, model: saved.model, selectOnly: true,
    selectedRevision: settings.revisions.selected, routesRevision: settings.revisions.routes }
}
