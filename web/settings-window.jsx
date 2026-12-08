import React, { useEffect, useRef, useSyncExternalStore } from 'react'
import { Icon } from './ui.jsx'
import { isModelManagerPath, isPdfDetailPath, isLegacyPdfSettingsPath, canonicalPdfDetail, pdfPluginPath, settingsNavigationGroups, settingsPageId } from './settings-navigation.mjs'
import './settings-window.css'

export function SettingsWindow({ runtime, path, navigate, close, onGuardChange, refreshKey,
  confirmDiscard, confirmation, answerConfirmation,
  capabilities, refreshCapabilities, api, useRemote, Button, ErrorBox, appearance }) {
  const pages = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot)
  const dialog = useRef(null)
  const cancelButton = useRef(null)
  const lastPage = useRef(null)
  const managerEntry = isModelManagerPath(path)
  const pdfEntry = isPdfDetailPath(path)
  const legacyPdfEntry = isLegacyPdfSettingsPath(path)
  const groups = settingsNavigationGroups(pages)
  const firstSetting = groups[0]?.pages[0]?.id
  const hasPdf = pages.some(page => page.id === 'pdf')
  const id = settingsPageId(path)
  const hasAppearance = Boolean(appearance)
  const shownAppearance = id === 'appearance' && hasAppearance
  const active = pages.find(page => page.id === id)
  useEffect(() => { if (active) lastPage.current = active }, [active])
  const retained = !active && lastPage.current?.id === id ? lastPage.current : null
  const page = active || retained
  const Page = page?.component
  useEffect(() => {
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
  }, [])
  useEffect(() => {
    if (!id && (firstSetting || hasAppearance)) navigate(`/settings/${firstSetting || 'appearance'}`, { replace: true, confirmed: true })
  }, [id, firstSetting, navigate, hasAppearance])
  useEffect(() => {
    if (!confirmation) return
    const previousFocus = document.activeElement
    cancelButton.current?.focus()
    return () => { if (previousFocus?.isConnected) previousFocus.focus() }
  }, [confirmation])
  return <dialog data-ui="dialog" ref={dialog} className="settings-window" aria-labelledby="settings-title"
    onKeyDown={event => {
      if (event.key !== 'Tab') return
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
    onCancel={event => { event.preventDefault(); confirmation ? answerConfirmation(false) : close() }}>
    <div className="settings-main" inert={confirmation ? '' : undefined}>
    <header className="settings-window-header"><div><span className="eyebrow">{managerEntry || pdfEntry ? 'RESOURCES' : 'PREFERENCES'}</span><h1 id="settings-title">{pdfEntry ? 'PDF 组件' : managerEntry ? '模型与连接' : '设置'}</h1></div>
      <button data-ui="icon" aria-label={pdfEntry ? '关闭 PDF 组件' : managerEntry ? '关闭模型管理' : '关闭设置'} onClick={close}><Icon name="close" /></button></header>
    <div className="settings-window-body">{!pdfEntry && <nav className="settings-navigation" aria-label="设置导航">
      {groups.map(group => <section key={group.id} className="settings-navigation-group"
        aria-labelledby={`settings-group-${group.id}`}>
        <h2 id={`settings-group-${group.id}`}>{group.label}</h2>
        {group.description && <p className="settings-navigation-description">{group.description}</p>}
        {group.pages.map(item => <button key={item.id} data-ui="navigation" className={item.id === id ? 'selected' : undefined} aria-current={item.id === id ? 'page' : undefined}
          onClick={() => navigate(item.id === 'models' && id === 'models' ? path : `/settings/${item.id}`)}>{item.label}</button>)}
      </section>)}
      {!managerEntry && appearance && <button data-ui="navigation" className={shownAppearance ? 'selected' : undefined}
        aria-current={shownAppearance ? 'page' : undefined} onClick={() => navigate('/settings/appearance')}>外观</button>}
      {!groups.length && !appearance && <p className="muted">没有可用的设置页面</p>}
      {hasPdf && <button data-ui="text-link" onClick={() => navigate(pdfPluginPath)}>打开 PDF 组件</button>}
    </nav>}<section className="settings-content" aria-label={shownAppearance ? '外观' : page?.label || '设置内容'}>
      {capabilities.error && <ErrorBox message={capabilities.error}/>}
      {legacyPdfEntry && <p className="notice">PDF 资源准备已移至组件详情。{' '}
        <button data-ui="text-link" onClick={() => navigate(canonicalPdfDetail(path))}>使用新入口</button>
      </p>}
      {retained && <div role="alert" className="notice error">此设置插件已卸载，已禁止提交。可核对下方未保存内容后返回其他页面。</div>}
      {shownAppearance ? appearance : Page ? <Page key={page.id} api={api} useRemote={useRemote} Button={Button} ErrorBox={ErrorBox}
        available={!!active} onGuardChange={onGuardChange} refreshKey={refreshKey} confirmDiscard={confirmDiscard}
        pagePath={path} onPagePathChange={next => navigate(
          managerEntry ? next.replace(/^\/settings\/models(?=\?|$)/, '/models') : next,
          { confirmed: true })}
        capabilities={capabilities.value} refreshCapabilities={refreshCapabilities}/>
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
  </dialog>
}
