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

export function PreviewSwitch({ preview, checked, disabled, onChange, loading, freshLanguages, currentLanguages, error, unverifiedGrant }) {
  const { t, languageName } = useLocale()
  const scope = freshLanguages ? t('Only for new text in {source} → {target} while this host is running.', {
    source: languageName(freshLanguages.source), target: languageName(freshLanguages.target),
  }) : currentLanguages ? t('Current text · {source} → {target}. Turning this on can send existing text when you return to the editor.', {
    source: languageName(currentLanguages.source), target: languageName(currentLanguages.target),
  }) : ''
  const note = loading ? t('Loading service…') : error && unverifiedGrant ?
    t('Cannot verify the service right now. Previous permission is still on; you can turn it off here.') :
    error ? t('Could not load translation services.') : preview?.unavailableReason ||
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

export function DefaultPreviewSettings({ model, languages, version, loading, contextError, grant, setGrant, revokeGrant }) {
  const { t } = useLocale()
  const request = model ? JSON.stringify([model.connectionId, model.model, version]) : null
  const state = useRemote(() => model ? api('/ordinary/preview' + query(model))
    .then(({ preview }) => ({ request, preview })) : Promise.resolve(null), [request])
  const preview = state.value?.request === request ? state.value?.preview : null
  const policy = previewPolicyKey(preview, model, languages.source, languages.target)
  const waiting = loading || Boolean(model && (state.loading || (!state.error && state.value?.request !== request)))
  const error = contextError || state.error
  const unverified = waiting || Boolean(error)
  // This switch displays authorization, not connectivity. If the route read
  // fails, the previous grant may still match in a fresh editor: let it be revoked.
  const checked = Boolean(grant && (unverified || (policy && grant.policy === policy)))
  // A failed read is not proof that the model or destination changed.
  useEffect(() => {
    if (grant && !unverified && grant.policy !== policy) revokeGrant(grant)
  }, [grant, policy, unverified, revokeGrant])
  return <section aria-label={t('Live preview for new text')}>
    <PreviewSwitch preview={preview} checked={checked} loading={waiting} freshLanguages={languages} error={error}
      unverifiedGrant={checked && unverified} disabled={!checked && (unverified || !policy)}
      onChange={enabled => enabled ? setGrant(policy) : revokeGrant(grant)} />
  </section>
}
