// SPDX-License-Identifier: MIT
import { KernelError } from './errors.mjs'
import { defaultServiceState, modelReference, selectSavedService, serviceKey,
  translationServiceChoices } from './translation-selection.mjs'

export const setupSamples = {
  en: 'The afternoon train leaves at three.', 'zh-CN': '下午三点发车。', 'zh-TW': '下午三點發車。',
  ja: '午後の列車は三時に出発します。', ko: '오후 열차는 세 시에 출발합니다.',
  fr: 'Le train part à trois heures cet après-midi.', de: 'Der Zug fährt heute Nachmittag um drei Uhr ab.',
  es: 'El tren sale a las tres de la tarde.',
}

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
    const host = site(settings.routes[item.connectionId].baseURL)
    const suffix = connection?.explicit ? ' · ' + item.connectionId.replace(/^ivoraige-connection-/, '').slice(0, 8) : ''
    return { kind: 'saved', key: item.key, ref: modelReference(item),
      label: [provider, item.model, host].filter(Boolean).join(' · ') + suffix,
      available: settings.credentials[item.connectionId]?.configured !== false }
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

// The service and endpoint come from the snapshot shown before confirmation.
// Never reuse a provider's credential for a newly added connection.
export async function saveSetupService(invoke, settings, { key, model, secret }, onSaved = () => {}) {
  const choice = setupServices(settings).find(row => row.key === key)
  if (!choice?.available) throw changed()
  const revisions = { routesRevision: settings.revisions.routes, selectedRevision: settings.revisions.selected }
  if (choice.kind === 'public') {
    return (await invoke('selectModelPreset', { ...revisions, presetId: choice.preset.id, confirmed: true })).settings
  }
  let ref = choice.ref
  if (choice.kind === 'provider') {
    const entry = setupModel(choice.preset, model)
    const value = secret || choice.preset.placeholderCredential
    if (!entry || !value) throw new KernelError('INVALID_ARGUMENT', 'Enter a model and credential.')
    const credentialRef = 'IVORAIGE_' + crypto.randomUUID().replaceAll('-', '').toUpperCase()
    const { api, baseURL, contextWindow, maxTokens } = entry
    const { settings: created } = await invoke('updateSettings', {
      ...revisions, provider: choice.preset.id, model, newConnection: true, select: false,
      api, baseURL, contextWindow, maxTokens, credentialRef,
    })
    ref = { connectionId: created.createdConnectionId, model }
    onSaved('connection')
    if (created.routes[ref.connectionId]?.apiKeyEnv !== credentialRef ||
        serviceKey(created.selected) !== serviceKey(settings.selected)) throw changed()
    const status = await invoke('setCredential', { ref: credentialRef, value })
    if (!status.configured) throw new KernelError('UPSTREAM_FAILURE', 'Credential not saved.')
    onSaved('credential')
    settings = created
  }
  if (serviceKey(settings.selected) === serviceKey(ref)) return settings
  const params = selectSavedService(settings, ref)
  if (!params) throw changed()
  return (await invoke('updateSettings', params)).settings
}

export async function markSetup(invoke, entry, state) {
  const { progress } = await invoke('getFirstRun', {})
  if (progress[entry] === state || progress[entry] === 'complete') return progress
  return (await invoke('updateFirstRun', { action: 'save', revision: progress.revision,
    changes: { [entry]: state } })).progress
}

export async function saveSetup(invoke, before, draft, entry, onSaved) {
  const current = await readSetup(invoke)
  const { selected, routes } = current.settings.revisions
  if (current.locale !== before.locale || pairKey(current.languages) !== pairKey(before.languages) ||
      selected !== before.settings.revisions.selected || routes !== before.settings.revisions.routes)
    throw new KernelError('CONFLICT', 'Reload before saving.', { reason: 'setup-stale' })
  const selectedSettings = draft.service
    ? await saveSetupService(invoke, current.settings, draft.service, onSaved) : current.settings
  if (draft.locale !== current.locale) await invoke('updateInterfaceLocale', { preference: draft.locale })
  if (pairKey(draft.languages) !== pairKey(current.languages))
    await invoke('updateTranslationEntry', { languages: draft.languages })
  const saved = await readSetup(invoke)
  if (saved.locale !== draft.locale || pairKey(saved.languages) !== pairKey(draft.languages) ||
      serviceKey(saved.settings.selected) !== serviceKey(selectedSettings.selected) ||
      (draft.service && !activeService(saved.settings)?.available)) throw changed()
  saved.progress = await markSetup(invoke, entry, 'complete')
  return saved
}
