import { useLocale } from './interface-locale.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { ErrorBox, useRemote } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'

export function EntrySettings({ beginSettingsWrite }) {
  const { t } = useLocale()
  const [tick, setTick] = useState(0)
  const status = useRemote(() => api('/entries'), [tick])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  const row = status.value?.mcp
  // Refresh on return to the window, including desktop settings alongside WebUI.
  useEffect(() => {
    const refresh = () => { if (!running.current) setTick(value => value + 1) }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  async function toggle(enabled) {
    if (!row?.available || running.current) return
    const finishWrite = beginSettingsWrite()
    running.current = true
    setPending(true); setError('')
    try {
      const state = await api('/entries/mcp', { method: 'POST', body: { enabled } })
      status.setValue(state)
    } catch (error) { setError(error.message); setTick(value => value + 1) }
    finally {
      running.current = false
      setPending(false)
      finishWrite()
    }
  }
  return <section aria-label={t('Local interfaces')}>
    {status.loading && !row && <p role="status">{t('Loading interface status…')}</p>}
    <ErrorBox message={error || status.error} onRetry={() => setTick(value => value + 1)} />
    {row && <>
      <SettingRow label={t('MCP HTTP interface')} note={!row.available ? t('This host has no MCP component.') : undefined}>
        <SettingSwitch checked={Boolean(row.enabled)} disabled={!row.available || pending || row.busy || !!status.error}
          onChange={toggle} />
      </SettingRow>
      {row.address && <SettingRow label={t('Local address')}>
        <input data-ui="input" readOnly value={row.address} />
      </SettingRow>}
    </>}
  </section>
}
