// SPDX-License-Identifier: MIT
import { KernelError } from './errors.mjs'
import { saveProgress } from './first-run-choices.mjs'
import { defaultServiceState, modelReference, selectSavedService, serviceKey,
  translationServiceChoices } from './translation-selection.mjs'

import { setupSamples } from './setup-samples.mjs'
export { setupSamples }

const changed = () => new KernelError('CONFLICT', 'Settings changed. Reload before continuing.')
const pairKey = pair => pair.source + '/' + pair.target

export async function readSetup(invoke) {
  const [{ settings }, { preference }, { preference: entry }, { progress }] = await Promise.all([
    'getSettings', 'getInterfaceLocale', 'getTranslationEntry', 'getFirstRun',
  ].map(name => invoke(name, {})))
  return { settings, locale: preference, languages: entry.languages, progress }
}

function site(baseURL) {
  try { return new URL(baseURL).host } catch { return '' }
}

export function setupServices(settings) {
  const saved = translationServiceChoices(settings).map(item => {
    const connection = settings.connections.find(row => row.id === item.connectionId)
    const provider = connection?.provider ?? item.connectionId
    const route = settings.routes[item.connectionId]
    const available = settings.credentials[item.connectionId]?.configured !== false
    const preset = !available && connection?.explicit && settings.presets.find(row => row.id === provider)
    const model = preset && setupModel(preset, item.model)
    // Never offer to fill an arbitrary, shared or redirected credential
    // from a setup screen. A custom route belongs in service management.
    const repair = model && route.api === model.api && route.baseURL === model.baseURL &&
      /^IVORAIGE_[A-F0-9]{32}$/.test(route.apiKeyEnv) && !Object.keys(route.headers ?? {}).length &&
      !Object.entries(settings.routes).some(([id, other]) => id !== item.connectionId && other?.apiKeyEnv === route.apiKeyEnv)
    const suffix = connection?.explicit ? ' · ' + item.connectionId.replace(/^ivoraige-connection-/, '').slice(0, 8) : ''
    return { kind: repair ? 'repair' : 'saved', key: item.key, ref: modelReference(item), available,
      ...(repair ? { preset } : {}),
      label: [provider, item.model, repair ? model.baseURL : site(route.baseURL)].filter(Boolean).join(' · ') + suffix }
  })
  const preset = (kind, row) => ({ kind, key: kind + '/' + row.id, preset: row, available: true,
    label: kind === 'public' ? row.label + ' · ' + row.model : row.label })
  return [...saved, ...settings.publicPresets.map(row => preset('public', row)),
    ...settings.presets.map(row => preset('provider', row))]
}

export function activeService(settings) {
  if (defaultServiceState(settings) !== 'selected') return null
  return setupServices(settings).find(item => item.key === serviceKey(settings.selected))
}

export function setupModel(preset, id) {
  if (!id?.trim()) return null
  return preset.models.length ? preset.models.find(row => row.id === id)
    : { ...preset.defaults, id }
}

// A route and the saved model list are two DSH writes. The IPC error
// projection intentionally omits provider details. Read back only the
// new route that matches this request, without retrying any write.
async function addConnection(invoke, before, operation, input, onSaved) {
  try {
    const { settings } = await invoke(operation, input)
    const id = settings.createdConnectionId
    if (id) onSaved('connection', id)
    return settings
  } catch (error) {
    const latest = await invoke('getSettings', {}).catch(() => null)
    const saved = latest && translationServiceChoices(latest.settings).find(item => {
      if (Object.hasOwn(before.routes, item.connectionId)) return false
      if (input.credentialRef) return latest.settings.routes[item.connectionId].apiKeyEnv === input.credentialRef
      return item.credentialRequired === false && latest.settings.connections.some(
        row => row.id === item.connectionId && row.provider === input.presetId)
    })
    if (saved) onSaved('connection', saved.connectionId)
    throw error
  }
}

export async function saveSetupService(invoke, settings, { key, model, secret }, onSaved = () => {}) {
  const choices = setupServices(settings)
  const choice = choices.find(row => row.key === key)
  if (!choice || (!choice.available && choice.kind !== 'repair')) throw changed()
  const revisions = { routesRevision: settings.revisions.routes, selectedRevision: settings.revisions.selected }
  if (choice.kind === 'public') {
    return addConnection(invoke, settings, 'selectModelPreset',
      { ...revisions, presetId: choice.preset.id, confirmed: true }, onSaved)
  }
  let ref = choice.ref
  if (choice.kind === 'provider' || choice.kind === 'repair') {
    const value = secret || choice.preset.placeholderCredential
    if (!value) throw new KernelError('INVALID_ARGUMENT', 'Enter a credential.')
    if (choice.kind === 'provider') {
      const entry = setupModel(choice.preset, model)
      if (!entry) throw new KernelError('INVALID_ARGUMENT', 'Enter a model.')
      if (choices.some(row => row.kind === 'repair' && row.preset.id === choice.preset.id && row.ref.model === model))
        throw new KernelError('CONFLICT', 'Finish the saved connection first.', { reason: 'setup-repair-required' })
      const credentialRef = 'IVORAIGE_' + crypto.randomUUID().replaceAll('-', '').toUpperCase()
      const { api, baseURL, contextWindow, maxTokens } = entry
      const created = await addConnection(invoke, settings, 'updateSettings', {
        ...revisions, provider: choice.preset.id, model, newConnection: true, select: false,
        api, baseURL, contextWindow, maxTokens, credentialRef,
      }, onSaved)
      ref = { connectionId: created.createdConnectionId, model }
      if (created.routes[ref.connectionId]?.apiKeyEnv !== credentialRef ||
          serviceKey(created.selected) !== serviceKey(settings.selected)) throw changed()
      settings = created
    }
    const status = await invoke('setCredential', { ref: settings.routes[ref.connectionId].apiKeyEnv, value,
      expectedConnection: { ...ref, routesRevision: settings.revisions.routes } })
    if (!status.configured) throw new KernelError('UPSTREAM_FAILURE', 'Credential not saved.')
    onSaved('credential')
  }
  if (serviceKey(settings.selected) === serviceKey(ref)) return settings
  const params = selectSavedService(settings, ref)
  if (!params) throw changed()
  return (await invoke('updateSettings', params)).settings
}

export async function markSetup(invoke, entry, state) {
  const { progress } = await invoke('getFirstRun', {})
  if (progress[entry] === state || progress[entry] === 'complete') return progress
  const changes = { [entry]: state }
  return (await saveProgress(progress, changes, () => invoke('getFirstRun', {}),
    revision => invoke('updateFirstRun', { action: 'save', revision, changes }))).progress
}

export async function saveSetup(invoke, before, draft, entry, onSaved) {
  const current = await readSetup(invoke)
  const { selected, routes } = current.settings.revisions
  if (current.locale !== before.locale || pairKey(current.languages) !== pairKey(before.languages) ||
      selected !== before.settings.revisions.selected || routes !== before.settings.revisions.routes)
    throw new KernelError('CONFLICT', 'Reload before saving.', { reason: 'setup-stale' })
  const selectedSettings = draft.service
    ? await saveSetupService(invoke, current.settings, draft.service, onSaved) : current.settings
  if (draft.locale !== current.locale) await invoke('updateInterfaceLocale', { preference: draft.locale, expected: current.locale })
  if (pairKey(draft.languages) !== pairKey(current.languages))
    await invoke('updateTranslationEntry', { languages: draft.languages, expectedLanguages: current.languages })
  const saved = await readSetup(invoke)
  if (saved.locale !== draft.locale || pairKey(saved.languages) !== pairKey(draft.languages) ||
      serviceKey(saved.settings.selected) !== serviceKey(selectedSettings.selected) ||
      (draft.service && !activeService(saved.settings)?.available)) throw changed()
  saved.progress = await markSetup(invoke, entry, 'complete')
  return saved
}
