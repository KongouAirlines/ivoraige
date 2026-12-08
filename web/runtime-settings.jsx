import { useLocale } from './interface-locale.jsx'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isTranslationTimeout } from '../src/request-timeout.mjs'
import { SettingRow } from './settings-row.jsx'

const PATH = '/settings/runtime'
const savedDraft = settings => settings.translationTimeout.overrideMs === null ? '' : String(settings.translationTimeout.overrideMs)

export function RuntimeSettings({ api, ErrorBox, onGuardChange, available = true, refreshKey = 0 }) {
  const { t, number } = useLocale()
  const [settings, setSettings] = useState(null)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [readTick, setReadTick] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const writing = useRef(false)
  const serial = useRef(0)
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false; serial.current += 1 }
  }, [])
  useEffect(() => {
    if (!available || busy) return
    const request = ++serial.current
    api(PATH).then(({ settings }) => {
      if (active.current && request === serial.current) {
        setSettings(settings)
      }
    }, failure => { if (active.current && request === serial.current) setError(failure.message) })
    return () => { serial.current += 1 }
  }, [api, available, busy, refreshKey, readTick])

  const value = draft?.value ?? (settings ? savedDraft(settings) : '')
  const dirty = !!draft
  useLayoutEffect(() => { onGuardChange?.({ dirty, busy }) }, [dirty, busy, onGuardChange])
  useLayoutEffect(() => () => onGuardChange?.({ dirty: false, busy: false }), [onGuardChange])
  useEffect(() => {
    if (!dirty && !busy) return
    const warn = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, busy])

  function edit(value) {
    setNotice(''); setError('')
    setDraft(previous => {
      const baseline = previous?.baseline ?? savedDraft(settings)
      const revision = previous?.revision ?? settings.revision
      return value === baseline && revision === settings.revision ? null : { value, baseline, revision }
    })
  }
  const timeoutMs = value.trim() === '' ? null : Number(value)
  const valid = timeoutMs === null || isTranslationTimeout(timeoutMs)
  const stale = !!draft && draft.revision !== settings?.revision
  async function save(event) {
    event.preventDefault()
    if (!available || !draft || !valid || stale || writing.current) return
    writing.current = true
    serial.current += 1
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await api(PATH, { method: 'PATCH', body: { timeoutMs, revision: draft.revision } })
      if (!active.current) return
      setSettings(result.settings)
      setDraft(null)
      setNotice('Saved. Applies to new translation tasks.')
    } catch (failure) {
      if (active.current) setError(failure.code === 'CONFLICT'
        ? t('Runtime settings changed in another window. Reload before saving.') : failure.message)
    } finally {
      writing.current = false
      if (active.current) setBusy(false)
    }
  }
  const reload = () => {
    setDraft(null); setError(''); setNotice(''); setReadTick(tick => tick + 1)
  }
  return <section className="settings-preference-page" aria-label={t('Runtime settings')}>
    {error && <ErrorBox message={error}/>}
    {notice && <p role="status">{t(notice)}</p>}
    {!settings ? <button type="button" data-ui="secondary" onClick={reload} disabled={!available}>{t('Reload')}</button>
      : <form className="form" onSubmit={save}>
        <SettingRow label={t('Default translation timeout (ms)')} note={t('Currently {ms} ms. Leave blank to use the built-in default.', { ms: number(settings.translationTimeout.effectiveMs) })}>
          <input data-ui="input" type="number" min="1" step="1" max={settings.translationTimeout.maximumMs}
            placeholder={String(settings.translationTimeout.builtInMs)} value={value}
            onChange={event => edit(event.target.value)} disabled={!available || busy} />
        </SettingRow>
        {stale && <p role="status">{t('Runtime settings changed elsewhere. Reload before saving.')}</p>}
        <div className="row">
          <button data-ui="primary" type="submit" disabled={!available || busy || !dirty || !valid || stale}>
            {busy ? t('Saving…') : t('Save')}
          </button>
          <button data-ui="quiet" type="button" onClick={() => edit('')}
            disabled={!available || busy || value === ''}>{t('Restore built-in default')}</button>
          {(stale || error) && <button data-ui="secondary" type="button" onClick={reload}
            disabled={!available || busy}>{t('Reload and discard draft')}</button>}
        </div>
      </form>}
  </section>
}
