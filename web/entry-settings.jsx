import { UpdateNotice } from './update-notice.jsx'
import { useLocale } from './interface-locale.jsx'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { ErrorBox } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'

export function EntrySettings({ beginSettingsWrite, version }) {
  const { t } = useLocale()
  const [row, setRow] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const running = useRef(false)
  const sequence = useRef(0)
  const active = useRef(false)
  const refresh = useCallback(async () => {
    if (running.current || !active.current) return
    const ticket = ++sequence.current
    try {
      const state = await api('/entries')
      if (ticket !== sequence.current) return
      setRow(state.mcp)
      setReadError('')
    } catch (error) {
      if (ticket === sequence.current) setReadError(error)
    }
  }, [])
  // Paired snapshots invalidate the row on both edges of a change, including
  // a tray operation that finishes after this window has regained focus.
  useEffect(() => {
    active.current = true
    window.addEventListener('focus', refresh)
    return () => {
      active.current = false
      ++sequence.current
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])
  useEffect(() => { void refresh() }, [refresh, version])
  async function toggle(enabled) {
    if (!row?.available || row.busy || running.current || readError) return
    const finishWrite = beginSettingsWrite()
    running.current = true
    ++sequence.current // An older GET cannot undo the write or report a stale error.
    setPending(true); setError('')
    try {
      const state = await api('/entries/mcp', { method: 'POST', body: { enabled } })
      setRow(state.mcp)
    } catch (error) { setError(error) }
    finally {
      running.current = false
      setPending(false)
      finishWrite()
      // A later invalidation may have arrived during the POST. Only read back.
      void refresh()
    }
  }
  return <section aria-label={t('Local interfaces')}>
    {!readError && !row && <p role="status">{t('Loading interface status…')}</p>}
    <ErrorBox message={error || readError} onRetry={() => { setError(''); void refresh() }} />
    {row && <>
      <SettingRow label={t('MCP HTTP interface')} note={!row.available ? t('This host has no MCP component.') : undefined}>
        <SettingSwitch checked={Boolean(row.enabled)} disabled={!row.available || pending || row.busy || !!readError}
          onChange={toggle} />
      </SettingRow>
      {row.address && <SettingRow label={t('Local address')}>
        <input data-ui="input" readOnly value={row.address} />
      </SettingRow>}
    </>}
    <UpdateNotice settings />
  </section>
}
