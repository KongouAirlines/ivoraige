import { useLocale } from './interface-locale.jsx'
import React from 'react'
import { Select } from './ui.jsx'
import { SettingRow } from './settings-row.jsx'

export function AppearanceSettings({ theme, setTheme, globe, setGlobe }) {
  const { t } = useLocale()
  return <div className="appearance-settings">
    <SettingRow label={t('Theme')}>
      <Select value={theme} onChange={event => setTheme(event.target.value)}>
        <option value="system">{t('System default')}</option>
        <option value="light">{t('Light')}</option>
        <option value="dark">{t('Dark')}</option>
      </Select>
    </SettingRow>
    <SettingRow label={t('Home language globe')}>
      <Select value={globe} onChange={event => setGlobe(event.target.value)}>
        <option value="animated">{t('Animated')}</option>
        <option value="static">{t('Static')}</option>
        <option value="off">{t('Off')}</option>
      </Select>
    </SettingRow>
  </div>
}
