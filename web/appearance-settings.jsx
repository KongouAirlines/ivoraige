import React from 'react'
import { Select } from './ui.jsx'
import { SettingRow } from './settings-row.jsx'

export function AppearanceSettings({ theme, setTheme, water, setWater }) {
  return <div className="appearance-settings">
    <SettingRow label="主题">
      <Select value={theme} onChange={event => setTheme(event.target.value)}>
        <option value="system">跟随系统</option>
        <option value="light">浅色</option>
        <option value="dark">深色</option>
      </Select>
    </SettingRow>
    <SettingRow label="首页水纹">
      <Select value={water} onChange={event => setWater(event.target.value)}>
        <option value="off">关闭</option>
        <option value="little">少量</option>
        <option value="many">大量</option>
      </Select>
    </SettingRow>
  </div>
}
