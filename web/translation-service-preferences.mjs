import { defaultTranslationLanguages } from '../src/translation-languages.mjs'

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
    if (!ref || !settings.routes?.[ref.connectionId]) return []
    return [{ ...item, ...ref, key: serviceKey(ref) }]
  })
}

export function initialTranslationModel(settings, preference, allowOverride) {
  if (!allowOverride) return modelReference(settings?.selected)
  const preferred = preference.mode === 'fixed' ? preference.fixed : preference.last ?? settings?.selected
  const key = serviceKey(preferred)
  return modelReference(translationServiceChoices(settings).find(item => item.key === key))
}

export function translationServiceLabel(settings, item) {
  const ref = modelReference(item)
  if (!ref) return ''
  const { connectionId, model } = ref
  const connection = settings?.connections?.find(row => row.id === connectionId)
  let endpoint = ''
  try {
    const url = new URL(item.baseURL ?? settings?.routes?.[connectionId]?.baseURL)
    endpoint = url.origin + url.pathname
  } catch { /* A provider-managed endpoint need not have a URL here. */ }
  return [model, connection?.provider ?? connectionId, endpoint,
    connection?.explicit && connectionId.slice('ivoraige-connection-'.length, 28)].filter(Boolean).join(' · ')
}
