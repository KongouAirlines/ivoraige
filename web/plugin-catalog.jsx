import React from 'react'
import { useLocale } from './interface-locale.jsx'
import { PdfSettings } from './pdf-settings.jsx'
import './plugin-catalog.css'

const detailViews = new Map([['babeldoc', PdfSettings]])
const readyLabels = new Map([
  ['ready', 'Ready'],
  ['configured', 'Configured, not verified'],
  ['unavailable', 'Unavailable'],
])
const categoryLabels = new Map([['pdf', 'PDF']])
const pluginLink = id => '#/plugins/' + encodeURIComponent(id)

function pluginId(path) {
  const fragment = /^\/plugins\/([^/]+)$/.exec(path.split('?')[0])
  if (!fragment) return null
  try { return decodeURIComponent(fragment[1]) } catch { return '' }
}

function PluginState({ plugin }) {
  const { t } = useLocale()
  const label = (value, yes, no) => t(value === true ? yes : value === false ? no : 'Unknown')
  return <dl className="plugin-state">
    <div><dt>{t('Installation')}</dt><dd>{label(plugin.installed, 'Installed', 'Not installed')}</dd></div>
    <div><dt>{t('Activation')}</dt><dd>{label(plugin.enabled, 'Enabled', 'Disabled')}</dd></div>
    <div><dt>{t('Readiness')}</dt><dd>{t(readyLabels.get(plugin.readiness) ?? 'Unknown')}</dd></div>
  </dl>
}

export function PluginCatalog({ capabilities, path = '/plugins', api, Button, ErrorBox, refreshCapabilities,
  refreshKey, onGuardChange, confirmation, answerConfirmation }) {
  const { t } = useLocale()
  const descriptions = {
    babeldoc: t('Parse PDFs and preserve their layout in translation.'),
    mineru: t('Extract document structure, tables, images and formulas.'),
  }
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
      : <ul className="plugin-catalog-list" aria-label={t('Plugin list')}>{plugins.map((item, index) =>
        <li className="settings-card" key={item.id} data-tour-target={index === 0 ? 'plugins' : undefined}>
          <h3 data-tour-compact=""><a data-ui="text-link" href={pluginLink(item.id)}>{item.label}</a></h3>
          <small>{categoryLabels.get(item.category) ?? item.category}</small>
          <p>{descriptions[item.id] ?? item.description}</p><PluginState plugin={item}/>
        </li>)}</ul>}
  </main>
}
