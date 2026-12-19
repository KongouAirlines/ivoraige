// SPDX-License-Identifier: MIT
import React, { useEffect, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'
import { Button, ErrorBox, Icon } from './ui.jsx'
import './getting-started.css'

function ProgressMessage({ first }) {
  const { t } = useLocale()
  if (!first.error) return null
  if (first.error === 'occupied') return <small role="status">{t('Setup is open in another window.')}</small>
  if (first.error === 'expired') return <small role="status">{t('Setup was interrupted. Your saved choices are still available.')}</small>
  return <ErrorBox message={first.error === 'read' ? t('Setup could not load.') :
    t('Progress could not be saved. Reopen setup to check your choices.')} onRetry={first.refresh} />
}

export function GettingStarted({ first, service, onTry, services }) {
  const { t, number } = useLocale()
  const { progress, busy, checklist } = first
  if (!first.available || first.initial) return null
  if (!progress || progress.checklist === 'hidden') return <ProgressMessage first={first} />
  const expanded = progress.checklist === 'expanded'
  const steps = [
    ['setup', t('Basic settings'), progress.setup === 'complete', () => first.open()],
    ['tour', t('Explore the workbench'), progress.tour === 'complete', () => first.open(false, true),
      progress.tour === 'complete' ? t('Replay tour') : ['pending', 'skipped'].includes(progress.tour) ? null : t('Resume tour')],
    ...(services ? [['service', t('Choose a translation service'), service.state === 'ready', null,
      service.state === 'ready' ? service.model : service.state === 'loading' ? t('Loading services…') :
        service.state === 'missing' ? t('Selected service unavailable') :
        service.state === 'error' ? t('Could not read the current service.') : null]] : []),
    ['translation', t('Translate a sentence'), !!progress.translated, progress.translated ? null : onTry, !progress.translated ? t('Try it') : null],
  ]
  const complete = steps.filter(([, , done]) => done).length
  return <section className="getting-started" aria-labelledby="checklist-title">
    <header>
      <h2 id="checklist-title"><Button variant="quiet" aria-expanded={expanded}
        disabled={busy} onClick={() => checklist(expanded ? 'collapsed' : 'expanded')}>
        <Icon name="next" />{t('Getting started')} <small>{number(complete)} / {number(steps.length)}</small>
      </Button></h2>
      <Button variant="icon" disabled={busy} aria-label={t('Hide checklist')} title={t('Hide checklist')}
        onClick={() => checklist('hidden')}><Icon name="close" /></Button>
    </header>
    <ProgressMessage first={first} />
    {expanded && <ol>{steps.map(([id, title, done, act, hint]) => {
      const content = <>
        <span className="completion" aria-hidden="true">{done ? '✓' : ''}</span>
        <span>{title}{done && <span className="checklist-readout"> · {t('Completed')}</span>}</span>
        {hint && <small title={hint}>{hint}</small>}
        <Icon name="next" />
      </>
      return <li key={id} data-check={id} data-done={done}>
        {act ? <Button disabled={busy} variant="quiet" onClick={act}>{content}</Button>
          : <a data-ui="quiet" href={id === 'service' ? '#/services' : '#/translate'}>{content}</a>}
      </li>
    })}</ol>}
  </section>
}

// Only an already paired desktop workbench for this host listens. The
// settings window never creates a workbench or acquires an introduction.
export function useDesktopTour(view, domain, generation, replay) {
  const active = useRef(replay)
  active.current = replay
  const channel = domain && generation && typeof BroadcastChannel === 'function' ?
    'ivoraige.tour.' + domain + '.' + generation : null
  useEffect(() => {
    if (view !== 'desktop' || !channel) return
    const receiver = new BroadcastChannel(channel)
    receiver.onmessage = async ({ data }) => {
      if (data?.action !== 'show' || typeof data.id !== 'string') return
      const opened = await active.current()
      if (receiver.onmessage) receiver.postMessage({ action: 'result', id: data.id, opened: !!opened })
    }
    return () => { receiver.onmessage = null; receiver.close() }
  }, [view, channel])
  if (view !== 'desktop-settings') return replay
  if (!channel) return null
  return () => new Promise(resolve => {
    const sender = new BroadcastChannel(channel)
    const id = crypto.randomUUID()
    const finish = opened => { clearTimeout(timer); sender.close(); resolve(opened) }
    const timer = setTimeout(() => finish(false), 4000)
    sender.onmessage = ({ data }) => {
      if (data?.action === 'result' && data.id === id) finish(data.opened)
    }
    sender.postMessage({ action: 'show', id })
  })
}

export function IntroductionSettings({ first, onTour, standalone }) {
  const { t } = useLocale()
  const [answer, setAnswer] = useState(null)
  const [pending, setPending] = useState(false)
  async function replay() {
    if (!standalone) return onTour()
    setPending(true)
    setAnswer(await onTour())
    setPending(false)
  }
  if (!first?.available) return null
  return <>
    <ProgressMessage first={first} />
    {first.progress && <SettingRow label={t('Show the getting started checklist on Home')}
      note={!onTour && t('Start the tour from the checklist in the workbench.')}>
      <SettingSwitch checked={first.progress.checklist !== 'hidden'} disabled={first.busy}
        data-restore-checklist="" onChange={show => first.checklist(show ? 'expanded' : 'hidden')} />
    </SettingRow>}
    {onTour && <SettingRow label={t('Workbench tour')}>
      <Button variant="secondary" disabled={first.busy || pending} onClick={replay} data-replay-tour="">{t('Start tour')}</Button>
    </SettingRow>}
    {answer !== null && <small role="status">{answer ? t('Continue the tour in the desktop workbench.') :
      t('Open the desktop workbench and finish any pending edits, then try again.')}</small>}
  </>
}
