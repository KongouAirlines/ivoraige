import { UpdateNotice } from './update-notice.jsx'
import { useLocale } from './interface-locale.jsx'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { Button, ErrorBox } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'

function CopyConnection({ address, disabled, ...attributes }) {
  const { t } = useLocale()
  const [notice, setNotice] = useState('')
  const [fallback, setFallback] = useState('')
  const [pending, setPending] = useState(false)
  const active = useRef(false)
  // A visible copy button must accept the very first click. Deactivate
  // it in the same commit that removes the target or invalidates the row.
  useLayoutEffect(() => {
    active.current = !disabled
    return () => { active.current = false }
  }, [disabled])
  async function copy() {
    if (pending || !active.current) return
    setPending(true)
    setFallback('')
    setNotice('')
    try {
      let value
      if (address) {
        const { mcp } = await api('/entries')
        if (!mcp.enabled || mcp.busy || mcp.address !== address) {
          setNotice(t('The address changed. Check the host again.'))
          return
        }
        value = address
      } else {
        const { configuration } = await api('/entries/mcp/configuration')
        value = JSON.stringify(configuration, null, 2)
        if (!value) throw new Error()
      }
      if (!active.current) return
      try {
        await navigator.clipboard.writeText(value)
        setNotice(t('Copied.'))
      } catch {
        if (!address) setFallback(value)
        setNotice(t('Clipboard unavailable. Select and copy the text manually.'))
      }
    } catch { setNotice(t('Check the installation and MCP component, then try again.')) }
    finally { setPending(false) }
  }
  return <div className="mcp-copy">
    {address && <input {...attributes} data-ui="input" readOnly value={address} />}
    <Button {...(address ? {} : attributes)} variant="secondary" busy={pending} disabled={disabled} onClick={copy}>
      {address ? t('Copy address') : t('Copy stdio configuration')}
    </Button>
    {notice && <small role="status">{notice}</small>}
    {fallback && <textarea data-ui="editor" aria-label={t('Client configuration')} rows={7} readOnly value={fallback}
      onFocus={event => event.target.select()} />}
  </div>
}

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
      {row.available && <SettingRow label={t('Connect an AI client')}
        note={t('Paste the configuration into your client. Keep the host running while you use it.')}>
        <CopyConnection disabled={!!readError} />
      </SettingRow>}
      <SettingRow label={t('MCP HTTP interface')} note={!row.available ? t('To connect an AI client, add MCP in installation maintenance.') : undefined}>
        <SettingSwitch checked={Boolean(row.enabled)} disabled={!row.available || pending || row.busy || !!readError}
          onChange={toggle} />
      </SettingRow>
      {row.enabled && row.address && !pending && !row.busy && !readError &&
        <SettingRow label={t('Local address')} note={t('The address alone does not grant access.')}>
        <CopyConnection key={row.address} address={row.address} />
      </SettingRow>}
    </>}
    <UpdateNotice settings />
  </section>
}
