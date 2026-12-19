// SPDX-License-Identifier: MIT
import React, { useRef, useState } from 'react'
import { initialTranslationModel, modelReference, selectSavedService, serviceKey,
  translationServiceChoices } from '../src/translation-selection.mjs'
import { translationServiceLabel } from './translation-service-preferences.mjs'
import { useLocale } from './interface-locale.jsx'
import { api } from './client.mjs'
import { Button, ErrorBox, Select } from './ui.jsx'

// The checklist reflects what a new editor can actually use, including a
// fixed or remembered choice. Never silently replace a broken reference.
export function editorService({ settings, preference, overrides, loading, error, capabilities }) {
  if (error) return { state: 'error' }
  if (loading || !settings) return { state: loading ? 'loading' : 'error' }
  const choices = translationServiceChoices(settings)
  const current = initialTranslationModel(settings, preference, overrides)
  const referenced = overrides && (preference.mode === 'fixed' || preference.last)
  const enabled = id => capabilities?.operations?.some(op => op.id === id && op.available)
  const available = item => settings.credentials?.[item.connectionId]?.configured !== false
  const label = item => translationServiceLabel(settings, item)
  if (current && available(current) && choices.some(row => row.key === serviceKey(current))) {
    return { state: 'ready', model: current.model, label: label(current) }
  }
  if (referenced || modelReference(settings.selected) || settings.savedModels?.length && !choices.length) {
    return { state: 'missing' }
  }
  if (choices.length) return { state: 'saved', choices: choices.filter(available), label, canSelect: enabled('updateSettings') }
  const preset = enabled('selectModelPreset') && settings.publicPresets?.find(p => p.id === 'bilibili-index-translate')
  return { state: 'empty', preset }
}

export function FirstService({ service, settings, beginSettingsWrite, refresh, locked, onBusy, onAdd }) {
  const { t } = useLocale()
  const [choice, select] = useState('')
  const [failed, fail] = useState(false)
  const [writing, setWriting] = useState(false)
  const pending = useRef(false)
  const disabled = locked || writing
  const { state, preset, choices = [] } = service
  const selected = choices.find(item => item.key === choice)
  const apply = async () => {
    if (disabled || pending.current) return
    const body = preset ? { presetId: preset.id, confirmed: true, selectedRevision: settings.revisions.selected,
      routesRevision: settings.revisions.routes } : selectSavedService(settings, selected)
    if (!body) return
    pending.current = true
    const end = beginSettingsWrite()
    onBusy?.(true)
    setWriting(true)
    fail(false)
    try {
      const path = '/settings/modelconfig' + (preset ? '/preset' : '')
      await api(path, { method: preset ? 'POST' : 'PATCH', body })
    } catch (cause) {
      // A lost acknowledgement can follow a successful write. Only re-read.
      fail(cause.details?.partialSave?.connectionId ? 'connection' : 'unknown')
    } finally {
      pending.current = false
      end()
      setWriting(false)
      onBusy?.(false)
      refresh()
    }
  }
  if (!onAdd && !preset && !failed && !writing) return null
  return <div className="first-service">
    {failed && <ErrorBox message={failed === 'connection'
      ? t('The connection was saved. Reload and choose it from the saved models to confirm the default.')
      : t('Could not confirm the change. Check the saved service before trying again.')}
      onRetry={() => { fail(false); refresh() }} />}
    {state === 'loading' ? <p role="status">{t('Loading services…')}</p> :
      state === 'error' ? <ErrorBox message={t('Could not read the current service.')} onRetry={refresh} /> :
      state === 'missing' ? <p>{t('The selected service needs attention. Check its connection and credentials.')}</p> :
      state === 'ready' ? <p role="status" title={service.label}>
        {t('Text translation will use {model}.', { model: service.model })}</p> :
      preset ? <p>{t('Use Bilibili {model} as your default translation service?', { model: preset.model })}</p> :
      <p>{t('Choose a service to translate text, or keep writing without one.')}</p>}
    {service.canSelect && choices.length > 0 && <Select value={selected?.key ?? ''} disabled={disabled}
      aria-label={t('Translation service')} onChange={e => select(e.target.value)}>
      <option value="" disabled>{t('Select a translation service')}</option>
      {choices.map(item => <option key={item.key} value={item.key}>{service.label(item)}</option>)}
    </Select>}
    <div className="first-service-actions">
      {(preset || selected) && <Button data-default-service="" busy={writing} disabled={disabled || failed}
        onClick={apply}>{t('Set as default')}</Button>}
      {onAdd && state !== 'loading' && <Button variant="secondary" disabled={disabled} onClick={onAdd}
        data-service-form="">{state === 'missing' ? t('Manage services') : t('Add another service')}</Button>}
    </div>
  </div>
}
