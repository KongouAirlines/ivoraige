import React, { useLayoutEffect, useRef } from 'react'
import { useLocale } from './interface-locale.jsx'
import { Button } from './ui.jsx'
import { PdfGuide } from './pdf-settings.jsx'
import { PluginChange, pendingChange } from './plugin-change.jsx'
import './plugin-catalog.css'

const readiness = new Map([
  ['ready', 'Ready'], ['configured', 'Configured, not verified'],
  ['unchecked', 'Configured, not verified'], ['unavailable', 'Unavailable'],
])

const sources = new Map([
  ['legacy', 'Existing component'], ['explicit', 'Local configuration'], ['profile', 'Source plugin'],
])

function pluginId(path) {
  const fragment = /^\/plugins\/([^/]+)$/.exec(path.split('?')[0])
  if (!fragment) return null
  try { return decodeURIComponent(fragment[1]) } catch { return '' }
}

function PluginState({ plugin, detail }) {
  const { t } = useLocale()
  const label = (value, yes, no) => t(value === true ? yes : value === false ? no : 'Unknown')
  return <dl className="plugin-state">
    <div><dt>{t('Installation')}</dt><dd>{plugin.bundled && plugin.installed
      ? t('Included with ivoraige') : label(plugin.installed, 'Installed', 'Not installed')}</dd></div>
    <div><dt>{t('Activation')}</dt><dd>{label(plugin.enabled, 'Enabled', 'Disabled')}</dd></div>
    <div><dt>{t('Readiness')}</dt><dd>{t(readiness.get(plugin.readiness) ?? 'Unknown')}</dd></div>
    {detail && sources.has(plugin.activeSource) && <div><dt>{t('Active source')}</dt>
      <dd>{t(plugin.managed ? 'Managed plugin' : sources.get(plugin.activeSource))}</dd></div>}
    {detail && plugin.version && <div><dt>{t('Engine')}</dt><dd>{plugin.version}</dd></div>}
    {detail && plugin.adapterVersion && <div><dt>{t('Adapter')}</dt><dd>{plugin.adapterVersion}</dd></div>}
    {detail && plugin.activeVersion && plugin.activeVersion !== plugin.version &&
      <div><dt>{t('Running version')}</dt><dd>{plugin.activeVersion}</dd></div>}
  </dl>
}

function Availability({ plugin }) {
  const { t } = useLocale()
  if (plugin.readiness === 'ready' || plugin.pendingRestart || plugin.taskId) return null
  if (plugin.installed && plugin.enabled === false) return null
  if (plugin.unavailableCode === 'activation') return <p>{t('The plugin could not start. Check its setup before retrying.')}</p>
  if (plugin.readiness === 'configured' || plugin.readiness === 'unchecked')
    return <p>{t('The first use checks the runtime and its resources.')}</p>
  if (plugin.unavailableCode === 'missing-template') return <p>{t('Repair ivoraige to restore this plugin.')}</p>
  if (!plugin.installed && plugin.download && plugin.installMethods?.length) return null
  if (!plugin.installed && !plugin.installable && plugin.category?.toLowerCase() === 'pdf')
    return <p>{t('This source needs a compatible local runtime and models. See the PDF guide.')}</p>
  if (plugin.unavailableCode === 'runtime' || plugin.unavailableCode === 'external')
    return <p>{t('Check the local runtime and its required files.')}</p>
  if (!plugin.installMethods?.includes('catalog') && !plugin.installed)
    return <p>{t('No online package is available from this service.')}</p>
  return null
}

function LeaveConfirmation({ answer }) {
  const { t } = useLocale()
  const ref = useRef(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="settings-confirm" ref={ref} aria-labelledby="plugin-leave"
    onCancel={event => { event.preventDefault(); answer(false) }}>
    <p id="plugin-leave">{t('Discard the selected file and leave?')}</p>
    <div className="row">
      <Button onClick={() => answer(false)}>{t('Keep editing')}</Button>
      <Button variant="secondary" onClick={() => answer(true)}>{t('Discard changes')}</Button>
    </div>
  </dialog>
}

export function PluginCatalog({ capabilities, path = '/plugins', api, refreshCapabilities,
  onGuardChange, confirmation, answerConfirmation }) {
  const { t } = useLocale()
  const readable = Array.isArray(capabilities?.plugins)
  const plugins = readable ? capabilities.plugins : []
  const selected = pluginId(path)
  const plugin = plugins.find(item => item.id === selected)
  const describe = item => item.description && t(item.description)
  const refresh = refreshCapabilities && <Button variant="secondary" onClick={refreshCapabilities}>{t('Refresh')}</Button>

  if (selected !== null) return <main className="page narrow plugin-catalog" aria-label={plugin?.label ?? t('Plugin details')}>
    <div className="row spread">
      <a data-ui="text-link" href="#/plugins">{t('Back to plugins')}</a>{refresh}
    </div>
    {!plugin ? <p role="status">{capabilities ? t('This plugin is unavailable here.') : t('Loading…')}</p> : <>
      <header><h2>{plugin.label}</h2><p>{describe(plugin)}</p></header>
      <PluginState plugin={plugin} detail />
      <Availability plugin={plugin} />
      <PluginChange plugin={plugin} api={api} onGuardChange={onGuardChange} refresh={refreshCapabilities}
        blocked={plugins.some(item => item !== plugin && (item.taskId || item.pendingRestart))} />
      {plugin.category?.toLowerCase() === 'pdf' && <PdfGuide />}
    </>}
    {confirmation && <LeaveConfirmation answer={answerConfirmation} />}
  </main>

  return <main className="page narrow plugin-catalog" aria-label={t('Plugins')}>
    <div className="page-head"><h2>{t('Plugins')}</h2>{refresh}</div>
    {!readable ? <p role="status">{capabilities ? t('This service has no plugin catalog.') : t('Loading…')}</p>
      : !plugins.length ? <p role="status">{t('No plugins to show.')}</p>
      : <ul className="plugin-catalog-list" aria-label={t('Plugin list')}>{plugins.map((item, index) =>
        <li key={item.id} data-tour-target={index === 0 ? 'plugins' : undefined}>
          <div>
            <h3 data-tour-compact=""><a data-ui="text-link" href={'#/plugins/' + encodeURIComponent(item.id)}>{item.label}</a></h3>
            <p>{describe(item)}</p>
            {item.pendingRestart ? <strong>{pendingChange(item.pending?.action, t)}</strong>
              : item.taskId ? <strong>{t('Preparing')}</strong>
              : item.lastError && <strong>{t('Change failed. Open the plugin for details.')}</strong>}
          </div>
          <PluginState plugin={item} />
        </li>)}</ul>}
  </main>
}
