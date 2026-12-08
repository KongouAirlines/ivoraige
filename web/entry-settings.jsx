import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { ErrorBox, useRemote } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'

export function EntrySettings() {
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
    running.current = true
    setPending(true); setError('')
    try {
      const state = await api('/entries/mcp', { method: 'POST', body: { enabled } })
      status.setValue(state)
    } catch (error) { setError(error.message); setTick(value => value + 1) }
    finally { running.current = false; setPending(false) }
  }
  return <section aria-label="本机接口">
    {status.loading && !row && <p role="status">读取接口状态…</p>}
    <ErrorBox message={error || status.error} onRetry={() => setTick(value => value + 1)} />
    {row && <>
      <SettingRow label="MCP HTTP 接口" note={!row.available ? '当前宿主未安装 MCP。' : undefined}>
        <SettingSwitch checked={Boolean(row.enabled)} disabled={!row.available || pending || row.busy || !!status.error}
          onChange={toggle} />
      </SettingRow>
      {row.address && <SettingRow label="本机地址">
        <input data-ui="input" readOnly value={row.address} />
      </SettingRow>}
    </>}
  </section>
}
