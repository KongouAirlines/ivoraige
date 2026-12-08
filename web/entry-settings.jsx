import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { Button, ErrorBox, useRemote } from './ui.jsx'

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
  async function toggle() {
    if (!row?.available || running.current) return
    running.current = true
    setPending(true); setError('')
    try {
      const state = await api('/entries/mcp', { method: 'POST', body: { enabled: !row.enabled } })
      status.setValue(state)
    } catch (error) { setError(error.message); setTick(value => value + 1) }
    finally { running.current = false; setPending(false) }
  }
  return <section aria-label="本机接口">
    <h2>MCP</h2>
    {status.loading && !row && <p role="status">正在读取接口状态…</p>}
    <ErrorBox message={error || status.error} onRetry={() => setTick(value => value + 1)} />
    {row && <>
      <p role="status">{!row.available ? '当前宿主未安装 MCP 能力' : row.enabled ? 'HTTP 接口已开启' : 'HTTP 接口已关闭'}</p>
      {row.address && <label>本机连接地址 <input data-ui="input" readOnly value={row.address} /></label>}
      {row.available && <Button variant="secondary" disabled={pending || row.busy || !!status.error} onClick={toggle}>
        {row.enabled ? '关闭 HTTP 接口' : '开启 HTTP 接口'}
      </Button>}
      <p className="muted">仅管理本机 HTTP 接口，不影响 WebUI、任务或命令行的 stdio 连接。</p>
    </>}
  </section>
}
