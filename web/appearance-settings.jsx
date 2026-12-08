import React from 'react'
import { Select } from './ui.jsx'

export function AppearanceSettings({ theme, setTheme, water, setWater }) {
  return <div className="appearance-settings">
    <label>
      <span>主题</span>
      <Select value={theme} onChange={event => setTheme(event.target.value)}>
        <option value="system">跟随系统</option>
        <option value="light">浅色</option>
        <option value="dark">深色</option>
      </Select>
    </label>
    <label>
      <span>首页水纹</span>
      <Select value={water} onChange={event => setWater(event.target.value)}>
        <option value="off">关闭</option>
        <option value="little">少量</option>
        <option value="many">大量</option>
      </Select>
    </label>
  </div>
}
