import React from 'react'
import { PdfSettings } from './pdf-settings.jsx'
import './plugin-catalog.css'

const detailViews = new Map([['babeldoc', PdfSettings]])
const readyLabels = new Map([
  ['ready', '已就绪'],
  ['configured', '已配置，尚未验证'],
  ['unavailable', '不可用'],
])
const categoryLabels = new Map([['pdf', 'PDF']])
const pluginLink = id => '#/plugins/' + encodeURIComponent(id)

function pluginId(path) {
  const fragment = /^\/plugins\/([^/]+)$/.exec(path.split('?')[0])
  if (!fragment) return null
  try { return decodeURIComponent(fragment[1]) } catch { return '' }
}

function PluginState({ plugin }) {
  const label = (value, yes, no) => value === true ? yes : value === false ? no : '未知'
  return <dl className="plugin-state">
    <div><dt>安装</dt><dd>{label(plugin.installed, '已安装', '未安装')}</dd></div>
    <div><dt>启用</dt><dd>{label(plugin.enabled, '已启用', '未启用')}</dd></div>
    <div><dt>运行</dt><dd>{readyLabels.get(plugin.readiness) ?? '未知'}</dd></div>
  </dl>
}

export function PluginCatalog({ capabilities, path = '/plugins', api, Button, ErrorBox, refreshCapabilities,
  refreshKey, onGuardChange, confirmation, answerConfirmation }) {
  const plugins = Array.isArray(capabilities?.plugins) ? capabilities.plugins : []
  const selected = pluginId(path)
  const plugin = selected === null ? null : plugins.find(item => item.id === selected)
  const Detail = plugin && detailViews.get(plugin.id)
  const readable = Array.isArray(capabilities?.plugins)
  if (selected !== null) return <main className="page plugin-catalog" aria-label={plugin?.label ?? '插件详情'}>
    <a data-ui="text-link" href="#/plugins">返回插件</a>
    {!plugin ? <>
      <h2>{capabilities ? '插件详情不可用' : '正在读取插件'}</h2>
      {capabilities && <p>当前宿主未提供此插件的状态和可用操作。</p>}
    </> : <>
      {!Detail && <h2>{plugin.label}</h2>}
      <section className="settings-card"><h3>插件状态</h3><PluginState plugin={plugin}/>
        {plugin.unavailableReason && <p className="hint">{plugin.unavailableReason}</p>}
        {!Detail && !plugin.installable && <p className="hint">当前没有此插件的在线安装入口。</p>}
      </section>
      {Detail && <Detail descriptor={plugin} capabilities={capabilities} api={api} Button={Button}
        ErrorBox={ErrorBox} refreshCapabilities={refreshCapabilities} refreshKey={refreshKey}
        onGuardChange={onGuardChange}/>}
    </>}
    {confirmation && <div className="settings-confirm-overlay"><section className="settings-confirm"
      role="alertdialog" aria-modal="true" aria-label="未保存的修改">
      <p>{confirmation}</p><div className="row">
        <Button onClick={() => answerConfirmation(false)}>继续编辑</Button>
        <Button variant="quiet" onClick={() => answerConfirmation(true)}>放弃修改</Button>
      </div>
    </section></div>}
  </main>

  return <main className="page plugin-catalog" aria-label="插件">
    <div className="page-head">
      {refreshCapabilities && <button type="button" data-ui="secondary" onClick={refreshCapabilities}>刷新状态</button>}
    </div>
    {!readable ? <p role="status">{capabilities ? '此宿主版本没有提供插件目录。' : '正在读取插件…'}</p>
      : !plugins.length ? <p role="status">此宿主没有可显示的插件。</p>
      : <ul className="plugin-catalog-list" aria-label="插件列表">{plugins.map(item =>
        <li className="settings-card" key={item.id}>
          <h3><a data-ui="text-link" href={pluginLink(item.id)}>{item.label}</a></h3>
          <small>{categoryLabels.get(item.category) ?? item.category}</small>
          <p>{item.description}</p><PluginState plugin={item}/>
        </li>)}</ul>}
  </main>
}
