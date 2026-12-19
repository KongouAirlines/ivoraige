import { modelReference } from '../src/translation-selection.mjs'
export { modelReference, serviceKey, defaultTranslationEntry, translationServiceChoices,
  initialTranslationModel } from '../src/translation-selection.mjs'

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
