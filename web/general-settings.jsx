import React, { useEffect, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { Select } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'

export function GeneralSettings({ available, api, useRemote, ErrorBox, beginSettingsWrite }) {
  const { t, preference, choose, loaded, saving, error, retry } = useLocale()
  return <div className="settings-preference-page">
    <SettingRow label={t('Interface language')}>
      <Select value={preference ?? ''} disabled={!available || !loaded || saving}
        onChange={event => void choose(event.target.value || null)}>
        <option value="">{t('Use system language')}</option>
        <option lang="zh-CN" value="zh">简体中文</option>
        <option lang="en" value="en">English</option>
        {preference && !['zh', 'en'].includes(preference) &&
          <option value={preference} disabled>{t('Unsupported language (using system language)')}</option>}
      </Select>
    </SettingRow>
    {error && <ErrorBox message={t('Could not load or save the interface language.')} onRetry={retry} />}
    {available && <DesktopPreferences {...{ api, useRemote, ErrorBox, beginSettingsWrite }} />}
  </div>
}

function DesktopPreferences({ api, useRemote, ErrorBox, beginSettingsWrite }) {
  const { t } = useLocale()
  const [revision, reload] = useState(0)
  useEffect(() => {
    const refresh = () => reload(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const current = useRemote(() => api('/desktop-preferences'), [revision])
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const prefs = current.value?.preferences
  const disabled = saving || current.loading || !!current.error
  async function change(field, value) {
    if (disabled) return
    const finish = beginSettingsWrite()
    setSaving(true)
    setFailed(false)
    try {
      current.setValue(await api('/desktop-preferences', { method: 'POST', body: { [field]: value } }))
    } catch {
      // A timed-out write may have succeeded. Read back without replaying it.
      setFailed(true)
      reload(n => n + 1)
    } finally { finish(); setSaving(false) }
  }
  const toggle = (field, label, note) => <SettingRow label={label} note={note}>
    <SettingSwitch data-preference={field} checked={prefs[field]} disabled={disabled} onChange={value => change(field, value)} />
  </SettingRow>
  return <>
    {(failed || current.error) && <ErrorBox message={t('Could not access tray preferences.')}
      onRetry={() => { setFailed(false); reload(n => n + 1) }} />}
    {prefs && <>
      {(prefs.desktop || prefs.web) && <SettingRow label={t('On graphical startup')}>
        <Select data-preference="startup" value={prefs.startup} disabled={disabled} onChange={event => change('startup', event.target.value)}>
          {prefs.desktop && <option value="desktop">{t('Open desktop workbench')}</option>}
          {prefs.web && <option value="web">{t('Open web workbench')}</option>}
          <option value="tray">{t('Show tray only')}</option>
        </Select>
      </SettingRow>}
      {prefs.startup === 'desktop' && toggle('startMinimized', t('Start the desktop minimized'))}
      {prefs.startup === 'tray' && toggle('autoHost', t('Start the host with the tray'))}
      {toggle('login', t('Start at sign-in'), t('Windows may disable this startup shortcut.'))}
      {prefs.desktop && <>
        {toggle('hide', t('Hide to tray on close'), t('Hidden windows keep using memory.'))}
        {toggle('minimize', t('Hide to tray on minimize'))}
        {toggle('desktopOnly', t('Quit desktop only and keep the host and tray running'))}
      </>}
    </>}
  </>
}
