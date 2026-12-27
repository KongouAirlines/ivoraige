import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'

export function UpdateNotice({ settings = false }) {
  const { t } = useLocale()
  const [status, setStatus] = useState(null)
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState(false)
  const serial = useRef(0)
  useEffect(() => {
    if (working || status?.available === false) return
    let timer
    const refresh = async () => {
      clearTimeout(timer)
      const request = ++serial.current
      try {
        const result = await api('/desktop-updates')
        if (request !== serial.current) return
        setStatus(result)
        if (result.available) timer = setTimeout(refresh, 60000)
      } catch { /* Older hosts may not provide an update channel. */ }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('ivoraige:updates', refresh)
    return () => {
      serial.current++
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('ivoraige:updates', refresh)
    }
  }, [working, status?.available])
  async function act(action) {
    if (working) return
    serial.current++
    setWorking(true); setFailure(false)
    try {
      const next = await api('/desktop-updates', { method: 'POST', body: { action }, timeout: 150000 })
      setStatus(next)
      setFailure(Boolean(next.busy || next.error))
      window.dispatchEvent(new Event('ivoraige:updates'))
    } catch { setFailure(true) }
    finally { setWorking(false) }
  }
  if (!status?.available) return null
  const ready = status.phase === 'ready'
  const pending = status.phase === 'pending'
  const actionable = ready || status.phase === 'available'
  if (!settings && (!status.remind || !(actionable || pending))) return null
  const install = status.scope === 'machine' ? t('Update as administrator…') :
    status.scope === 'user' ? t('Update now…') : t('Install on restart')
  const label = pending ? t('Installs on next full start') : ready ? install :
    actionable ? t('Download update') : status.phase === 'current' ? t('Up to date') : t('Application updates')
  const action = actionable && <button type="button" data-ui="quiet" disabled={working}
    onClick={() => act(ready ? 'install' : 'download')}>{label} · {status.version}</button>
  const notice = <div role="status" className="update-notice">
    {action || <span>{label} · {status.version || status.current}</span>}
    {settings && ready && status.scope && <button type="button" data-ui="quiet" disabled={working}
      onClick={() => act('download')}>{t('Download update again')}</button>}
    {working && <span>{t('Updating…')}</span>}
    {status.held && <span>{t('This version was rolled back. You can install it manually.')}</span>}
    {(failure || status.error) && <span>{t('Update incomplete. Check again.')}</span>}
  </div>
  if (!settings) return notice
  const toggle = (key, title) => <SettingRow label={title}>
    <SettingSwitch checked={status[key]} disabled={working}
      onChange={value => act(key + (value ? '-on' : '-off'))} />
  </SettingRow>
  return <section aria-label={t('Application updates')}>
    {notice}
    <SettingRow label={t('Application updates')}>
      <button type="button" data-ui="quiet" disabled={working} onClick={() => act('check')}>{t('Check for updates')}</button>
    </SettingRow>
    {toggle('download', t('Automatically download updates'))}
    {status.canSchedule !== false && toggle('nextStart', t('Install downloads on next full start'))}
    {toggle('remind', t('Show update reminders'))}
    {status.remind && status.canNotify !== false && toggle('windows', t('Also use Windows notifications'))}
  </section>
}
