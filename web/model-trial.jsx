// SPDX-License-Identifier: MIT
import React, { useEffect, useRef, useState } from 'react'
import { trialSamples } from '../src/setup-samples.mjs'
import { modelReference } from '../src/translation-selection.mjs'
import { useLocale } from './interface-locale.jsx'
import { Button, Select } from './ui.jsx'

export function ModelTrial({ api, item, revisions, disabled, reload }) {
  const { t, languageName } = useLocale()
  const shortName = tag => languageName(tag.split('-')[0])
  const [sample, setSample] = useState(trialSamples[0])
  const [state, setState] = useState({})
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  function stop() {
    request.current?.abort()
    request.current = null
    setState({ stopped: true })
  }

  async function send() {
    if (request.current || disabled || state.stale) return
    const controller = new AbortController()
    request.current = controller
    setState({ pending: true })
    try {
      const { text } = await api('/operations/trialTranslation', { method: 'POST', signal: controller.signal,
        timeout: 35000, body: { modelRef: modelReference(item), sampleId: sample.id, confirmed: true,
          routesRevision: revisions.routes, selectedRevision: revisions.selected } })
      if (!controller.signal.aborted) setState({ text })
    } catch (failure) {
      if (controller.signal.aborted) return
      if (failure.code === 'CONFLICT') setState({ stale: true })
      else setState({ failed: true, reason: failure.details?.reason })
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  function status() {
    if (state.text) return <p className="trial-output" lang={sample.targetLang} dir="auto">{state.text}</p>
    if (state.pending) return t('Translating the sample…')
    if (state.stopped) return t('Stopped waiting. The service may have received the sample.')
    if (state.stale) return t('Settings changed. Reload before testing this service.')
    if (state.reason === 'rate-limited') return t('Rate limit reached. Try again later.')
    if (state.reason === 'upstream-timeout') return t('The translation service timed out. Try again later.')
    if (state.failed) return t('No translation received. Check the connection, model and credentials.')
    return t('Only this sample is sent. Your default service stays the same.')
  }

  return <section className="model-trial" aria-label={t('Test translation')}>
    <div className="row">
      <Select aria-label={t('Translation direction')} value={sample.id} disabled={disabled || state.pending}
        onChange={event => {
          setSample(trialSamples.find(row => row.id === event.target.value))
          setState({ stale: state.stale })
        }}>
        {trialSamples.map(row => <option key={row.id} value={row.id}>
          {shortName(row.sourceLang)} → {shortName(row.targetLang)}
        </option>)}
      </Select>
      <span className="trial-source" lang={sample.sourceLang}>{sample.sourceText}</span>
      {state.stale ? <Button variant="secondary" disabled={disabled} onClick={reload}>{t('Reload settings')}</Button>
        : <Button disabled={disabled || state.pending} onClick={send}>{state.failed ? t('Retry') : t('Send sample')}</Button>}
      {state.pending && <Button variant="quiet" onClick={stop}>{t('Stop waiting')}</Button>}
    </div>
    <div role="status" aria-live="polite" aria-atomic="true">
      {status()}
    </div>
  </section>
}
