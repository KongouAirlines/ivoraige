import { readPreference, writePreference } from './preferences.mjs'

export const entryPreviewStorage = domain => 'ivoraige.entry-preview.' + domain

export function readEntryPreview(key, generation) {
  if (!key || !generation) return null
  try {
    const grant = JSON.parse(readPreference(key))
    return grant?.generation === generation && typeof grant.policy === 'string' && typeof grant.id === 'string'
      ? grant : null
  } catch { return null }
}

export function writeEntryPreview(key, generation, policy) {
  if (!key || !generation || !policy) return null
  const grant = { generation, policy, id: crypto.randomUUID() }
  writePreference(key, JSON.stringify(grant))
  return grant
}

export function clearEntryPreview(key, generation, grant) {
  if (grant && readEntryPreview(key, generation)?.id === grant.id) writePreference(key, null)
}
