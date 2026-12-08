import React, { useEffect, useRef, useSyncExternalStore } from 'react'
import { Icon, Select } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'
import { changeDefaultLanguage, defaultTranslationLanguages, translationLanguages } from '../src/translation-languages.mjs'
import { modelReference, serviceKey, translationServiceChoices, translationServiceLabel } from './translation-service-preferences.mjs'
import { isModelManagerPath, isServicePath, isPdfDetailPath, isLegacyPdfSettingsPath, canonicalPdfDetail, pdfPluginPath, settingsNavigationItems, settingsPageId } from './settings-navigation.mjs'
import './settings-window.css'

export function SettingsWindow({ runtime, path, navigate, close, onGuardChange, refreshKey,
  confirmDiscard, confirmation, answerConfirmation,
  capabilities, refreshCapabilities, api, useRemote, Button, ErrorBox, appearance,
  standalone = false, resourceLinks = [], entries, translation }) {
  const pages = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot)
  const dialog = useRef(null)
  const cancelButton = useRef(null)
  const lastPage = useRef(null)
  const servicePage = isServicePath(path)
  const managerEntry = isModelManagerPath(path)
  const pdfEntry = isPdfDetailPath(path)
  const legacyPdfEntry = isLegacyPdfSettingsPath(path)
  const hasPdf = pages.some(page => page.id === 'pdf')
  const id = settingsPageId(path)
  const shownAppearance = id === 'appearance' && Boolean(appearance)
  const items = settingsNavigationItems(pages, { appearance: Boolean(appearance), entries: Boolean(entries),
    translation: Boolean(translation) })
  const shownEntries = id === 'interfaces' && Boolean(entries)
  const shownTranslation = id === 'translation' && Boolean(translation)
  const firstSetting = items[0]?.id
  const active = pages.find(page => page.id === id)
  const title = pdfEntry ? 'PDF 组件' : servicePage ? '服务' : managerEntry ? '模型与连接' : '设置'
  useEffect(() => { if (active) lastPage.current = active }, [active])
  const retained = !active && lastPage.current?.id === id ? lastPage.current : null
  const page = active || retained
  const Page = page?.component
  useEffect(() => {
    if (standalone) return
    const element = dialog.current
    const previousFocus = document.activeElement
    const previousOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    element.showModal()
    return () => {
      element.close()
      document.documentElement.style.overflow = previousOverflow
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [standalone])
  useEffect(() => {
    if (!id && firstSetting) navigate(`/settings/${firstSetting}`, { replace: true, confirmed: true })
  }, [id, firstSetting, navigate])
  useEffect(() => {
    if (!confirmation) return
    const previousFocus = document.activeElement
    cancelButton.current?.focus()
    return () => { if (previousFocus?.isConnected) previousFocus.focus() }
  }, [confirmation])
  const Surface = standalone ? 'main' : 'dialog'
  const surfaceType = servicePage ? ' service-page' : standalone ? ' standalone-settings' : managerEntry || pdfEntry ? '' : ' full-page-settings'
  const showNavigation = !pdfEntry && (!managerEntry || !active)
  const links = !standalone && hasPdf && !resourceLinks.some(link => link.href === pdfPluginPath || link.href === '/plugins')
    ? [...resourceLinks, { href: pdfPluginPath, label: '打开 PDF 组件' }] : resourceLinks
  return <Surface data-ui={standalone ? undefined : 'dialog'} ref={dialog}
    className={`settings-window${surfaceType}`} aria-labelledby="settings-title"
    onKeyDown={event => {
      if (standalone && confirmation && event.key === 'Escape') {
        event.preventDefault()
        answerConfirmation(false)
        return
      }
      if (event.key !== 'Tab' || (standalone && !confirmation)) return
      const area = confirmation ? dialog.current.querySelector('.settings-confirm') : dialog.current
      const targets = [...area.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')]
        .filter(element => element.getClientRects().length && !element.closest('[inert]'))
      const first = targets[0], last = targets.at(-1)
      if (!first) { event.preventDefault(); return }
      if (event.shiftKey && (document.activeElement === first || !area.contains(document.activeElement))) {
        event.preventDefault(); last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !area.contains(document.activeElement))) {
        event.preventDefault(); first.focus()
      }
    }}
    onCancel={standalone ? undefined : event => { event.preventDefault(); confirmation ? answerConfirmation(false) : close?.() }}>
    <div className="settings-main" inert={confirmation ? '' : undefined}>
    <header className="settings-window-header"><h1 id="settings-title">{title}</h1>
      {close && <button type="button" data-ui="icon" aria-label={pdfEntry ? '关闭 PDF 组件' : managerEntry ? '关闭模型管理' : '关闭设置'} onClick={close}><Icon name="close" /></button>}
    </header>
    <div className="settings-window-body">{showNavigation && <div className="settings-navigation">
      {!managerEntry && <nav className="settings-category-navigation" aria-label="设置导航">
        {items.map(item => <button key={item.id} type="button" data-ui="navigation"
          className={item.id === id ? 'selected' : undefined} aria-current={item.id === id ? 'page' : undefined}
          onClick={() => navigate(`/settings/${item.id}`)}>{item.label}</button>)}
        {!items.length && <p className="muted">没有可用的设置页面</p>}
      </nav>}
      {links.length > 0 && <nav className="settings-resource-links" aria-label="相关管理入口">
        {links.map(({ href, label }) => <a key={href} data-ui="text-link" href={`#${href}`}
          onClick={event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            navigate(href)
          }}>{label}</a>)}
      </nav>}
    </div>}<section className="settings-content" aria-label={items.find(item => item.id === id)?.label || page?.label || '设置内容'}>
      {capabilities.error && <ErrorBox message={capabilities.error}/>}
      {legacyPdfEntry && <p className="notice">PDF 资源准备已移至组件详情。{' '}
        <button data-ui="text-link" onClick={() => navigate(canonicalPdfDetail(path))}>使用新入口</button>
      </p>}
      {retained && <div role="alert" className="notice error">此设置插件已卸载，已禁止提交。可核对下方未保存内容后返回其他页面。</div>}
      {shownTranslation ? <div className="settings-preference-page">
        {translation.entry && <TranslationEntryPreferences {...translation.entry} />}
        {translation.preview && (translation.mount ? <div ref={translation.mount} /> :
          <SettingRow label="即时预览" note="从文本翻译页打开预览设置。">
            <SettingSwitch checked={false} disabled />
          </SettingRow>)}
      </div> : shownEntries ? <div className="settings-preference-page">{entries}</div>
        : shownAppearance ? <div className="settings-preference-page">{appearance}</div>
        : Page ? <Page key={page.id} api={api} useRemote={useRemote} Button={Button} ErrorBox={ErrorBox}
        available={!!active} onGuardChange={onGuardChange} refreshKey={refreshKey} confirmDiscard={confirmDiscard}
        pagePath={path} onPagePathChange={next => navigate(
          managerEntry ? next.replace(/^\/settings\/models(?=\?|$)/, servicePage ? '/services' : '/models') : next,
          { confirmed: true })}
        capabilities={capabilities.value} refreshCapabilities={refreshCapabilities} fullWorkspace={servicePage}/>
        : <div className="settings-empty"><h2>{pdfEntry ? 'PDF 组件不可用' : id ? '设置页面不可用' : '暂无设置页面'}</h2>
          <p>{pdfEntry ? '此服务未装配 PDF 组件或资源准备能力。关闭窗口仍可继续使用已支持的格式。'
            : '请从侧边栏选择已装配的设置页面，或关闭窗口返回工作台。'}</p>
          <button data-ui="secondary" onClick={refreshCapabilities}>刷新页面状态</button></div>}
    </section></div></div>
    {confirmation && <div className="settings-confirm-overlay"><section className="settings-confirm" role="alertdialog" aria-modal="true" aria-labelledby="settings-confirm-title" aria-describedby="settings-confirm-message">
      <h2 id="settings-confirm-title">未保存的修改</h2><p id="settings-confirm-message">{confirmation}</p>
      <div className="row"><button ref={cancelButton} data-ui="secondary" onClick={() => answerConfirmation(false)}>继续编辑</button>
        <button data-ui="quiet" onClick={() => answerConfirmation(true)}>放弃修改</button></div>
    </section></div>}
  </Surface>
}

function TranslationEntryPreferences({ preference, settings, allowServiceChoice, updatePreference, saving, loading, preferenceError }) {
  const options = translationServiceChoices(settings.value)
  const fixed = serviceKey(preference.fixed)
  const value = preference.mode === 'remember' ? 'remember' : fixed
  const missing = Boolean(fixed && !options.some(item => item.key === fixed))
  const pair = preference.languages ?? defaultTranslationLanguages
  return <section className="translation-entry-preferences" aria-label="文本翻译默认值">
    {allowServiceChoice && <section className="translation-service-preference" aria-label="翻译服务">
      <SettingRow label="进入文本翻译时">
        <Select value={value} disabled={loading || saving} onChange={event => {
          if (event.target.value === 'remember') {
            updatePreference({ mode: 'remember' })
          } else {
            const item = options.find(option => option.key === event.target.value)
            if (item) updatePreference({ mode: 'fixed', fixed: modelReference(item) })
          }
        }}>
          <option value="remember">记住上次的服务</option>
          <option value="" hidden disabled>{settings.loading ? '读取服务…' : '请选择固定服务'}</option>
          {missing && <option value={fixed} disabled>{preference.fixed.model}（不可用）</option>}
          {!!options.length && <optgroup label="固定服务">
            {options.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings.value, item)}</option>)}
          </optgroup>}
        </Select>
      </SettingRow>
      {!settings.loading && settings.error && <p role="status">无法读取翻译服务。</p>}
    </section>}
    {[['source', '默认原文语言'], ['target', '默认目标语言']].map(([field, label]) =>
      <SettingRow key={field} label={label}>
        <Select value={pair[field]} disabled={loading || saving} onChange={event =>
          updatePreference({ languages: changeDefaultLanguage(pair, field, event.target.value) })}>
          {translationLanguages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </Select>
      </SettingRow>)}
    {preferenceError && <p role="status">无法读取或保存翻译偏好：{preferenceError}</p>}
  </section>
}
