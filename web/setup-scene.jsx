// SPDX-License-Identifier: MIT
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { changeDefaultLanguage, translationLanguages } from '../src/translation-languages.mjs'
import { api } from './client.mjs'
import { InterfaceSelect, StartupPreferences, useStartupPreferences } from './general-settings.jsx'
import { useLocale } from './interface-locale.jsx'
import { LanguageGlobe } from './language-globe.jsx'
import { Button, ErrorBox, Icon, Select, useMediaQuery, useRemote } from './ui.jsx'
import './setup-scene.css'

const codes = translationLanguages.map(([code]) => code)

export function SetupLink({ first }) {
  const { t } = useLocale()
  if (!first.available || first.initial || first.step || (!first.needsSetup && !first.error)) return null
  return <div className="setup-link">
    {first.error && <small role="status">{first.error === 'read' ? t('Setup could not load.') :
      first.error === 'occupied' ? t('Setup is open in another window.') :
        t('Setup was interrupted. Your saved choices are still available.')}</small>}
    <Button variant="text-link" onClick={() => first.open()} disabled={first.busy}>
      {first.progress?.setup === 'welcome' ? t('Set up ivoraige') : t('Resume setup')}
    </Button>
  </div>
}

// Use the actual old and new layout boxes. Both the invite and the home
// screen use the ordinary home grid, including the collapsed sidebar.
function usePlacement(frame, step, reduced, visible) {
  const previous = useRef(null)
  useLayoutEffect(() => {
    const node = frame.current
    if (!node || !visible) { previous.current = null; return }
    const measure = () => { previous.current = node.getBoundingClientRect() }
    const from = previous.current
    measure()
    const to = previous.current
    let animation
    if (step && step !== 'welcome' && !reduced && to.width && node.animate) {
      const x = from ? from.left - to.left : to.width * .45
      const y = from ? from.top - to.top : to.height * .45
      const scale = from ? from.width / to.width : .1
      animation = node.animate([
        { transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')', opacity: from ? 1 : 0 },
        { transform: 'none', opacity: 1 },
      ], { duration: 670, easing: 'cubic-bezier(.22,.8,.18,1)' })
    }
    if (!step) return
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      const rect = node.getBoundingClientRect()
      if (animation?.playState === 'running') previous.current = rect
      animation?.cancel()
    }
  }, [step, reduced, visible])
}

function Direction({ languages, field, setField, onPick, disabled, globe }) {
  const { t, languageName } = useLocale()
  const select = (role, title) => <label data-language={role}>
    <span>{title}</span>
    <Select disabled={disabled} value={languages[role]} onFocus={() => setField(role)}
      onChange={event => onPick(role, event.target.value)}>
      {translationLanguages.map(([code]) => <option key={code} value={code}>{languageName(code)}</option>)}
    </Select>
  </label>
  return <>
    <div className="setup-direction">
      {select('source', t('Source language'))}
      <Button variant="quiet" aria-label={t('Swap languages')} title={t('Swap languages')}
        disabled={disabled} onClick={() => onPick('source', languages.target)}>
        <Icon name="back" /><Icon name="next" />
      </Button>
      {select('target', t('Target language'))}
    </div>
    {globe && <small className="setup-hint">{field === 'source' ?
      t('Pick a greeting to change the source language.') : t('Pick a greeting to change the target language.')}</small>}
  </>
}

export function SetupScene({ first, entry, globe, languages, paused, beginSettingsWrite }) {
  const locale = useLocale()
  const { t } = locale
  const { step, leaving, busy, error, save, close } = first
  const [field, setField] = useState('target')
  const scene = useRef(null)
  const frame = useRef(null)
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const startup = useStartupPreferences({ api, useRemote, beginSettingsWrite, enabled: !!step })
  const hasStartup = !!(startup.prefs || startup.failed)
  const hasGlobe = globe !== 'off'
  const showGlobe = hasGlobe && step !== 'welcome' && !first.initial
  const steps = ['welcome', 'locale', ...(entry.enabled ? ['direction'] : []),
    ...(hasStartup ? ['startup'] : []), 'invite']
  const index = steps.indexOf(step)
  const locked = busy || leaving || locale.saving || entry.saving || startup.saving
  const waiting = (step === 'locale' && (!locale.loaded || locale.error)) ||
    (step === 'direction' && (entry.loading || entry.error)) ||
    (step !== 'welcome' && step !== 'invite' && startup.loading)
  const next = () => {
    if (step === 'invite') return save({ setup: 'complete' }, true)
    return save({ setup: steps[index + 1] })
  }
  const skip = () => save({ setup: 'skipped' }, true)
  const setLanguage = code => {
    if (!locked && !waiting) void locale.choose(code === 'zh-CN' ? 'zh' : code)
  }
  const pick = (role, code) => {
    if (locked || waiting || languages[role] === code) return
    entry.change({ languages: changeDefaultLanguage(languages, role, code) })
  }
  const choices = step === 'locale' ? ['zh-CN', 'en'] : step === 'direction' ? codes : []
  const selection = step === 'locale' ? [locale.lang] : [languages.source, languages.target]

  usePlacement(frame, step, reduced, showGlobe)
  useLayoutEffect(() => {
    if (step) scene.current.querySelector('h1')?.focus({ preventScroll: true })
  }, [step])
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => {
      close()
      window.requestAnimationFrame?.(() => document.querySelector('.welcome-shortcuts a')?.focus({ preventScroll: true }))
    }, reduced ? 0 : 400)
    return () => clearTimeout(timer)
  }, [leaving, reduced, close])
  useEffect(() => {
    if (step && !error && !leaving && !busy && !startup.loading && !steps.includes(step)) {
      void save({ setup: step === 'direction' && hasStartup ? 'startup' : 'invite' })
    }
  }, [step, leaving, busy, startup.loading, hasStartup, entry.enabled])

  function key(event) {
    if (!step || event.defaultPrevented) return
    if (event.key === 'Enter' && event.target.id === 'setup-heading' && !locked && !waiting && index >= 0) {
      event.preventDefault()
      void next()
    }
    if (event.key === 'Escape' && !locked) {
      event.preventDefault()
      if (error) close('save')
      else void skip()
    }
    if (event.key !== 'Tab') return
    const items = [...scene.current.querySelectorAll('button:not(:disabled),select:not(:disabled),[tabindex="0"]')]
    const i = items.indexOf(document.activeElement)
    if (i < 0 || (event.shiftKey ? i === 0 : i === items.length - 1)) {
      event.preventDefault()
      items[event.shiftKey ? items.length - 1 : 0]?.focus()
    }
  }

  const heading = step === 'welcome' ? t('Hello.') : step === 'locale' ? t('Choose your interface language') :
    step === 'direction' ? t('Choose a translation direction') :
      step === 'startup' ? t('Startup and closing') : t('Welcome to ivoraige.')
  return <div ref={scene} className="setup-scene" data-step={step} data-leaving={leaving || undefined}
    role={step ? 'dialog' : undefined} aria-modal={step ? 'true' : undefined}
    aria-labelledby={step ? 'setup-heading' : undefined} onKeyDown={key}>
    {step && <div className="setup-veil" />}
    {hasGlobe && <div className="welcome-globe">
      <div className="globe-position" ref={frame}>
        <LanguageGlobe mode={globe} selected={selection} paused={paused || !showGlobe}
          selectable={step ? locked || waiting ? [] : choices : undefined}
          onSelect={step ? code => {
            if (step === 'locale') setLanguage(code)
            if (step === 'direction') pick(field, code)
          } : undefined} />
      </div>
    </div>}
    {step && <>
      <div className="setup-tools">
        {index > 0 && <Button variant="quiet" disabled={locked}
          onClick={() => save({ setup: steps[index - 1] })}><Icon name="back" />{t('Back')}</Button>}
        {step !== 'invite' && <Button variant="quiet" disabled={locked} data-setup-skip=""
          onClick={skip}>{t('Skip setup')}</Button>}
      </div>
      <section className="setup-chapter" key={step}>
        <h1 id="setup-heading" tabIndex={-1}>{heading}</h1>
        <div className="setup-controls">
          {step === 'locale' && <>
            <InterfaceSelect label={t('Interface language')} disabled={locked || !!waiting} />
            {locale.error && <ErrorBox message={t('Could not load or save the interface language.')} onRetry={locale.retry} />}
          </>}
          {step === 'direction' && <>
            <Direction {...{ languages, field, setField }} disabled={locked || !!waiting} globe={hasGlobe} onPick={pick} />
            {entry.error && <ErrorBox message={t('Check your saved translation direction.')} onRetry={entry.retry} />}
          </>}
          {step === 'startup' && <StartupPreferences {...startup} disabled={locked || startup.disabled} ErrorBox={ErrorBox} simple />}
          {error && <ErrorBox message={t('Progress could not be saved. Reopen setup to check your choices.')}
            onRetry={() => close('save')} />}
          <div className="setup-actions">
            <Button data-setup-next="" onClick={next} disabled={locked || !!waiting || index < 0}>
              {step === 'invite' ? t('Open workbench') : t('Continue')}<Icon name="next" />
            </Button>
          </div>
        </div>
      </section>
    </>}
  </div>
}
