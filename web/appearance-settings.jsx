import { useLocale } from './interface-locale.jsx'
import React from 'react'
import { Select } from './ui.jsx'
import { SettingRow } from './settings-row.jsx'

export function AppearanceSettings({ theme, setTheme, water, setWater }) {
  const { t } = useLocale()
  return <div className="appearance-settings">
    <SettingRow label={t('Theme')}>
      <Select value={theme} onChange={event => setTheme(event.target.value)}>
        <option value="system">{t('System default')}</option>
        <option value="light">{t('Light')}</option>
        <option value="dark">{t('Dark')}</option>
      </Select>
    </SettingRow>
    <SettingRow label={t('Home page ripples')}>
      <Select value={water} onChange={event => setWater(event.target.value)}>
        <option value="off">{t('Off')}</option>
        <option value="little">{t('A few')}</option>
        <option value="many">{t('Many')}</option>
      </Select>
    </SettingRow>
  </div>
}
