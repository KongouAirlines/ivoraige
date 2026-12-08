import React from 'react'
import { useLocale } from './interface-locale.jsx'
import { Select } from './ui.jsx'
import { SettingRow } from './settings-row.jsx'

export function GeneralSettings({ available, ErrorBox }) {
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
  </div>
}
