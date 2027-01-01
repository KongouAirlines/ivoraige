import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { Button, SearchInput, Select } from './ui.jsx'
import { PdfGuide } from './pdf-settings.jsx'
import { PluginChange, pendingChange } from './plugin-change.jsx'
import { filterPlugins, indexPlugins } from './plugin-index.mjs'
import './plugin-catalog.css'

const readiness = new Map([
  ['ready', 'Ready'], ['configured', 'Configured, not verified'],
  ['unchecked', 'Configured, not verified'], ['unavailable', 'Unavailable'],
])

const sources = new Map([
  ['legacy', 'Existing component'], ['explicit', 'Local configuration'], ['profile', 'Source plugin'],
])

const emptyFilters = { query: '', category: '', status: '' }

function pluginId(path) {
  const fragment = /^\/plugins\/([^/]+)$/.exec(path.split('?')[0])
  if (!fragment) return null
  try { return decodeURIComponent(fragment[1]) } catch { return '' }
}

function pluginStatus(plugin, t, showUpdate = false) {
  if (plugin.pendingRestart) return pendingChange(plugin.pending?.action, t)
  if (plugin.taskId) return t('Preparing')
  if (plugin.lastError) return t('Change failed')
  if (plugin.unavailableCode === 'missing-template') return t('Needs repair')
  if (!plugin.installed) {
    if (plugin.installMethods?.includes('catalog')) return t('Available to download')
    if (plugin.installMethods?.includes('local')) return t('Local package only')
    return t('Not installed')
  }
  if (!plugin.enabled) return t('Disabled')
  if (plugin.readiness === 'unavailable') return t('Unavailable')
  if (showUpdate && plugin.availableVersion && plugin.actions?.includes('install'))
    return t(plugin.availableVersion === plugin.version ? 'Adapter update available' : 'Update available')
  if (plugin.bundled) return t('Included with ivoraige')
  return plugin.readiness === 'ready' ? t('Ready') : t('Installed')
}

function TechnicalDetails({ plugin }) {
  const { t } = useLocale()
  return <details className="plugin-technical">
    <summary>{t('Technical details')}</summary>
    <dl className="plugin-state">
      <div><dt>{t('Installation')}</dt><dd>{plugin.bundled && plugin.installed
        ? t('Included with ivoraige') : plugin.installed ? t('Installed') : t('Not installed')}</dd></div>
      {plugin.installed && <div><dt>{t('Activation')}</dt><dd>{plugin.enabled ? t('Enabled') : t('Disabled')}</dd></div>}
      {plugin.enabled && <div><dt>{t('Readiness')}</dt><dd>{t(readiness.get(plugin.readiness) ?? 'Unknown')}</dd></div>}
      {sources.has(plugin.activeSource) && <div><dt>{t('Active source')}</dt>
        <dd>{t(plugin.managed ? 'Managed plugin' : sources.get(plugin.activeSource))}</dd></div>}
      {plugin.version && <div><dt>{t('Engine')}</dt><dd>{plugin.version}</dd></div>}
      {plugin.adapterVersion && <div><dt>{t('Adapter')}</dt><dd>{plugin.adapterVersion}</dd></div>}
      {plugin.activeVersion && plugin.activeVersion !== plugin.version &&
        <div><dt>{t('Running version')}</dt><dd>{plugin.activeVersion}</dd></div>}
    </dl>
  </details>
}

function Availability({ plugin }) {
  const { t } = useLocale()
  if (plugin.pendingRestart || plugin.taskId || plugin.lastError) return null
  if (plugin.unavailableCode === 'missing-template') return <p>{t('Repair ivoraige to restore this plugin.')}</p>
  if (!plugin.installed) {
    if (!plugin.installMethods?.length && plugin.category?.toLowerCase() === 'pdf')
      return <p>{t('This source needs a compatible local runtime and models. See the PDF guide.')}</p>
    return null
  }
  if (!plugin.enabled || plugin.readiness === 'ready') return <p className="plugin-status">{pluginStatus(plugin, t)}</p>
  if (plugin.unavailableCode === 'activation') return <p>{t('The plugin could not start. Check its setup before retrying.')}</p>
  if (plugin.readiness === 'configured' || plugin.readiness === 'unchecked')
    return <p>{t('The first use checks the runtime and its resources.')}</p>
  return <p>{t('Check the local runtime and its required files.')}</p>
}

function PluginList({ plugins, filters, setFilters }) {
  const { t, label } = useLocale()
  const index = useMemo(() => indexPlugins(plugins), [plugins])
  const category = index.categories.has(filters.category) ? filters.category : ''
  const results = filterPlugins(index, { ...filters, category })
  const select = name => event => setFilters({ ...filters, [name]: event.target.value })
  const clear = event => {
    setFilters(emptyFilters)
    event.currentTarget.closest('main').querySelector('[type=search]').focus()
  }
  return <>
    <div className="plugin-filters">
      <SearchInput value={filters.query} onChange={select('query')}
        aria-label={t('Search plugins by name or purpose')} placeholder={t('Search plugins by name or purpose')} />
      <Select aria-label={t('Plugin category')} value={category} onChange={select('category')}>
        <option value="">{t('All categories')}</option>
        {[...index.categories].map(([key, name]) => <option key={key} value={key}>{t(name)}</option>)}
      </Select>
      <Select aria-label={t('Plugin status')} value={filters.status} onChange={select('status')}>
        <option value="">{t('All statuses')}</option>
        <option value="installed">{t('Installed')}</option>
        <option value="available">{t('Available to install')}</option>
        <option value="attention">{t('Needs attention')}</option>
      </Select>
      {(filters.query || category || filters.status) && <div className="plugin-filter-actions">
        {results.length > 0 && <output className="muted">{results.length} / {plugins.length}</output>}
        <Button variant="quiet" onClick={clear}>{t('Clear filters')}</Button>
      </div>}
    </div>
    {!results.length ? <p role="status">{t('No matching plugins.')}</p> :
      <ul className="plugin-catalog-list" aria-label={t('Plugin list')}>{results.map(({ plugin }, index) =>
        <li key={plugin.id} data-tour-target={index === 0 ? 'plugins' : undefined}>
          <div>
            <h3 data-tour-compact=""><a data-ui="text-link" id={'plugin-' + plugin.id}
              href={'#/plugins/' + encodeURIComponent(plugin.id)}>{label(plugin.labels, plugin.label)}</a></h3>
            {plugin.description && <p>{t(plugin.description)}</p>}
          </div>
          <span className="plugin-status">{pluginStatus(plugin, t, true)}</span>
        </li>)}</ul>}
  </>
}

export function PluginCatalog({ capabilities, path = '/plugins', api, refreshCapabilities, onGuardChange }) {
  const { t, label } = useLocale()
  const readable = Array.isArray(capabilities?.plugins)
  const plugins = readable ? capabilities.plugins : []
  const selected = pluginId(path)
  const plugin = plugins.find(item => item.id === selected)
  const [filters, setFilters] = useState(emptyFilters)
  const previous = useRef(selected)
  useLayoutEffect(() => {
    if (selected === null && previous.current !== null)
      document.getElementById('plugin-' + previous.current)?.focus()
    previous.current = selected
  }, [selected])
  const refresh = refreshCapabilities && <Button variant="secondary" onClick={refreshCapabilities}>{t('Refresh')}</Button>

  if (selected !== null) return <main className="page narrow plugin-catalog" aria-label={plugin ? label(plugin.labels, plugin.label) : t('Plugin details')}>
    <div className="row spread">
      <a data-ui="text-link" href="#/plugins">{t('Back to plugins')}</a>{refresh}
    </div>
    {!plugin ? <p role="status">{capabilities ? t('This plugin is unavailable here.') : t('Loading…')}</p> :
      <React.Fragment key={plugin.id}>
        <header><h2>{label(plugin.labels, plugin.label)}</h2>{plugin.description && <p>{t(plugin.description)}</p>}</header>
        <Availability plugin={plugin} />
        <PluginChange plugin={plugin} api={api} onGuardChange={onGuardChange} refresh={refreshCapabilities}
          blocked={!plugin.bundled && plugins.some(item => item !== plugin && (item.taskId || item.pendingRestart))} />
        <TechnicalDetails plugin={plugin} />
        {plugin.category?.toLowerCase() === 'pdf' && <PdfGuide />}
      </React.Fragment>}
  </main>

  return <main className="page narrow plugin-catalog" aria-label={t('Plugins')}>
    <div className="page-head"><h2>{t('Plugins')}</h2>{refresh}</div>
    {!readable ? <p role="status">{capabilities ? t('This service has no plugin catalog.') : t('Loading…')}</p>
      : !plugins.length ? <p role="status">{t('No plugins to show.')}</p>
      : <PluginList plugins={plugins} filters={filters} setFilters={setFilters} />}
  </main>
}
