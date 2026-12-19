import { useLocale } from './interface-locale.jsx'
import React, { useEffect, useRef, useSyncExternalStore } from 'react'
import { Icon, Select } from './ui.jsx'
import { SettingRow } from './settings-row.jsx'
import { changeDefaultLanguage, defaultTranslationLanguages, translationLanguages } from '../src/translation-languages.mjs'
import { modelReference, serviceKey, translationServiceChoices, translationServiceLabel } from './translation-service-preferences.mjs'
import { isModelManagerPath, isServicePath, isPdfDetailPath, isLegacyPdfSettingsPath, canonicalPdfDetail, pdfPluginPath, settingsNavigationItems, settingsPageId } from './settings-navigation.mjs'
import './settings-window.css'

export function SettingsWindow({ runtime, beginSettingsWrite, path, navigate, close, onGuardChange, refreshKey,
  confirmDiscard, confirmation, answerConfirmation,
  capabilities, refreshCapabilities, api, useRemote, Button, ErrorBox, appearance,
  introduction, serviceOffer, touring, standalone = false, resourceLinks = [], entries, translation }) {
  const { t, label: localizedLabel } = useLocale()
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
    translation: Boolean(translation), preview: Boolean(translation?.preview) }, t, localizedLabel)
  const shownEntries = id === 'interfaces' && Boolean(entries)
  const shownTranslation = id === 'translation' && Boolean(translation)
  const shownPreview = id === 'translation/preview' && Boolean(translation?.preview)
  const firstSetting = items[0]?.id
  const active = pages.find(page => page.id === id)
  const title = pdfEntry ? t('PDF component') : servicePage ? t('Services') : managerEntry ? t('Models and connections') : t('Settings')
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
  const confirmationOpen = Boolean(confirmation)
  useEffect(() => {
    if (!confirmationOpen) return
    const previousFocus = document.activeElement
    cancelButton.current?.focus()
    return () => { if (previousFocus?.isConnected) previousFocus.focus() }
  }, [confirmationOpen])
  const Surface = standalone ? 'main' : 'dialog'
  const surfaceType = servicePage ? ' service-page' : standalone ? ' standalone-settings' : managerEntry || pdfEntry ? '' : ' full-page-settings'
  const showNavigation = !pdfEntry && (!managerEntry || !active)
  const links = !standalone && hasPdf && !resourceLinks.some(link => link.href === pdfPluginPath || link.href === '/plugins')
    ? [...resourceLinks, { href: pdfPluginPath, label: t('Open PDF component') }] : resourceLinks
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
      {close && <button type="button" data-ui="icon" aria-label={pdfEntry ? t('Close PDF component') : managerEntry ? t('Close model manager') : t('Close settings')} onClick={close}><Icon name="close" /></button>}
    </header>
    <div className="settings-window-body">{showNavigation && <div className="settings-navigation">
      {!managerEntry && <nav className="settings-category-navigation" aria-label={t('Settings navigation')}>
        {items.map(item => <button key={item.id} type="button" data-ui="navigation"
          className={[item.id === id && 'selected', item.nested && 'settings-subcategory'].filter(Boolean).join(' ') || undefined}
          aria-current={item.id === id ? 'page' : undefined}
          onClick={() => navigate(`/settings/${item.id}`)}>{item.label}</button>)}
        {!items.length && <p className="muted">{t('No settings pages available')}</p>}
      </nav>}
      {links.length > 0 && <nav className="settings-resource-links" aria-label={t('Related pages')}>
        {links.map(({ href, label }) => <a key={href} data-ui="text-link" href={`#${href}`}
          onClick={event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            navigate(href)
          }}>{label}</a>)}
      </nav>}
    </div>}<section className="settings-content" aria-label={items.find(item => item.id === id)?.label || page?.label || t('Settings content')}>
      {capabilities.error && <ErrorBox message={capabilities.error}/>}
      {legacyPdfEntry && <p className="notice">{t('PDF resources have moved to component details.')}{' '}
        <button data-ui="text-link" onClick={() => navigate(canonicalPdfDetail(path))}>{t('Open component details')}</button>
      </p>}
      {retained && <div role="alert" className="notice error">{t('This settings plugin was unloaded. Review your unsaved changes before leaving.')}</div>}
      {shownPreview ? <div className="settings-preference-page">
        {translation.mount ? <div ref={translation.mount} /> : translation.preview}
      </div> : shownTranslation ? <div className="settings-preference-page">
        {translation.entry ? <TranslationEntryPreferences {...translation.entry} /> :
          <p className="hint">{t('This host does not provide text translation defaults.')}</p>}
      </div> : shownEntries ? <div className="settings-preference-page">{entries}</div>
        : shownAppearance ? <div className="settings-preference-page">{appearance}</div>
        : Page ? <Page key={page.id} introduction={page.id === 'general' ? introduction : undefined}
        serviceOffer={servicePage ? serviceOffer : undefined} touring={servicePage && touring} beginSettingsWrite={beginSettingsWrite} api={api} useRemote={useRemote} Button={Button} ErrorBox={ErrorBox}
        available={!!active} onGuardChange={onGuardChange} refreshKey={refreshKey} confirmDiscard={confirmDiscard}
        pagePath={path} onPagePathChange={next => navigate(
          managerEntry ? next.replace(/^\/settings\/models(?=\?|$)/, servicePage ? '/services' : '/models') : next,
          { confirmed: true })}
        capabilities={capabilities.value} refreshCapabilities={refreshCapabilities} fullWorkspace={servicePage}/>
        : <div className="settings-empty"><h2>{pdfEntry ? t('PDF component unavailable') : id ? t('Settings page unavailable') : t('No settings pages')}</h2>
          <p>{pdfEntry ? t('This host has no PDF component or resource installer. Close this window to use the available formats.')
            : t('Choose an available settings page or close this window to return to the workbench.')}</p>
          <button data-ui="secondary" onClick={refreshCapabilities}>{t('Refresh page')}</button></div>}
    </section></div></div>
    {confirmation && <div className="settings-confirm-overlay"><section className="settings-confirm" role="alertdialog" aria-modal="true" aria-labelledby="settings-confirm-title" aria-describedby="settings-confirm-message">
      <h2 id="settings-confirm-title">{t('Unsaved changes')}</h2><p id="settings-confirm-message">{confirmation}</p>
      <div className="row"><button ref={cancelButton} data-ui="secondary" onClick={() => answerConfirmation(false)}>{t('Keep editing')}</button>
        <button data-ui="quiet" onClick={() => answerConfirmation(true)}>{t('Discard changes')}</button></div>
    </section></div>}
  </Surface>
}

function TranslationEntryPreferences({ preference, settings, allowServiceChoice, updatePreference, saving, loading, preferenceError }) {
  const { t, languageName } = useLocale()
  const options = translationServiceChoices(settings.value)
  const fixed = serviceKey(preference.fixed)
  const missing = Boolean(fixed && !options.some(item => item.key === fixed))
  const pair = preference.languages ?? defaultTranslationLanguages
  return <section className="translation-entry-preferences" aria-label={t('Text translation defaults')}>
    {allowServiceChoice && <section className="translation-service-preference" aria-label={t('Translation service')}>
      <SettingRow label={t('When opening text translation')}>
        <Select value={preference.mode} disabled={loading || saving}
          onChange={event => updatePreference({ mode: event.target.value })}>
          <option value="remember">{t('Remember last service')}</option>
          <option value="fixed">{t('Fixed service')}</option>
        </Select>
      </SettingRow>
      {preference.mode === 'fixed' && <SettingRow label={t('Fixed service')}>
        <Select value={fixed} disabled={loading || saving || settings.loading || !options.length}
          onChange={event => {
            const item = options.find(option => option.key === event.target.value)
            if (item) updatePreference({ fixed: modelReference(item) })
          }}>
          <option value="" hidden disabled>{settings.loading ? t('Loading service…') : options.length ? t('Select a fixed service') : t('Add a translation service first')}</option>
          {missing && <option value={fixed} disabled>{t('{model} (unavailable)', { model: preference.fixed.model })}</option>}
          {options.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings.value, item)}</option>)}
        </Select>
      </SettingRow>}
      {!settings.loading && settings.error && <p role="status">{t('Could not load translation services.')}</p>}
    </section>}
    {[['source', t('Default source language')], ['target', t('Default target language')]].map(([field, label]) =>
      <SettingRow key={field} label={label}>
        <Select value={pair[field]} disabled={loading || saving} onChange={event =>
          updatePreference({ languages: changeDefaultLanguage(pair, field, event.target.value) })}>
          {translationLanguages.map(([code]) => <option key={code} value={code}>{languageName(code)}</option>)}
        </Select>
      </SettingRow>)}
    {preferenceError && <p role="status">{t('Could not load or save translation preferences: {error}', { error: preferenceError })}</p>}
  </section>
}
