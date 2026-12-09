import React, { useEffect } from 'react'
import { api, query } from './client.mjs'
import { ErrorBox, useRemote } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'
import { serviceKey } from './translation-service-preferences.mjs'
import { useLocale } from './interface-locale.jsx'

export function previewPolicyKey(preview, model, source, target) {
  if (!preview?.revision || !preview.destination || preview.unavailableReason || !model ||
      serviceKey(preview) !== serviceKey(model) || !source || !target || source === target) return null
  return JSON.stringify([preview.connectionId, preview.model, preview.destination, preview.revision, source, target])
}

export function PreviewSwitch({ preview, checked, disabled, onChange, loading, freshLanguages, error }) {
  const { t, languageName } = useLocale()
  const scope = freshLanguages ? t('Only for new text in {source} → {target} while this host is running.', {
    source: languageName(freshLanguages.source), target: languageName(freshLanguages.target),
  }) : ''
  const note = loading ? t('Loading service…') : preview?.unavailableReason ||
    (preview?.destination ? <>{scope && <>{scope}{' '}</>}{t('After you pause typing, send the source and language pair to {model} ({destination}). Charges may apply.', {
      model: preview.model, destination: preview.destination,
    })}</> : t('Configure an available translation service first.'))
  return <>
    <SettingRow label={t('Live preview')} note={note}>
      <SettingSwitch checked={checked} disabled={disabled} onChange={onChange} />
    </SettingRow>
    {error && <ErrorBox message={error} />}
  </>
}

export function DefaultPreviewSettings({ model, languages, version, loading, grant, setGrant, revokeGrant }) {
  const { t } = useLocale()
  const request = model ? JSON.stringify([model.connectionId, model.model, version]) : null
  const state = useRemote(() => model ? api('/ordinary/preview' + query(model))
    .then(({ preview }) => ({ request, preview })) : Promise.resolve(null), [request])
  const preview = state.value?.request === request ? state.value?.preview : null
  const policy = previewPolicyKey(preview, model, languages.source, languages.target)
  const waiting = loading || Boolean(model && (state.loading || (!state.error && state.value?.request !== request)))
  const checked = Boolean(!waiting && !state.error && policy && grant?.policy === policy)
  // Revoke a stale authorization once the current entry choice has settled.
  // A temporary read failure is not a different model or destination.
  useEffect(() => {
    if (grant && !waiting && !state.error && grant.policy !== policy) revokeGrant(grant)
  }, [grant, policy, waiting, state.error, revokeGrant])
  return <section aria-label={t('Live preview for new text')}>
    <PreviewSwitch preview={preview} checked={checked} loading={waiting} freshLanguages={languages} error={state.error}
      disabled={waiting || (!checked && (!policy || Boolean(state.error)))}
      onChange={enabled => enabled ? setGrant(policy) : revokeGrant(grant)} />
  </section>
}
