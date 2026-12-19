// SPDX-License-Identifier: MIT
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, ErrorBox, Icon, useMediaQuery } from './ui.jsx'
import { FirstService } from './first-service.jsx'
import { useLocale } from './interface-locale.jsx'
import { useTarget, useAperture, useTourFocus } from './use-tour-position.mjs'
import { closedFrame } from './tour-position.mjs'
import './workbench-tour.css'

const routes = { sidebar: '/', translation: '/translate', projects: '/projects',
  models: '/services', plugins: '/plugins', finish: '/' }

function Story({ step, serviceProps, locked, onBusy, move }) {
  const { t } = useLocale()
  switch (step) {
    case 'sidebar': return <p>{t('Open Text translation in the sidebar, or choose Next to follow along.')}</p>
    case 'translation': return <p>{t('Choose your languages here. Paste a sentence, then translate and copy the result.')}</p>
    case 'projects': return <p>{t('Create a project to keep related documents and terms together.')}</p>
    case 'models': return <FirstService {...serviceProps} locked={locked} onBusy={onBusy}
      onAdd={() => move(serviceProps.service.state === 'missing' ? '/services?tab=connections' : '/services?new=1')} />
    case 'plugins': return <p>{t('Check which tools are installed and what they can do for your documents.')}</p>
  }
}

export function WorkbenchTour({ first, pages, path, move, serviceProps }) {
  const { t, number } = useLocale()
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const mask = useRef(null)
  const panel = useRef(null)
  const alive = useRef(true)
  const arriving = useRef(true)
  const retriedFinish = useRef(false)
  const [attempt, retry] = useState(0)
  const [changing, setChanging] = useState(false)
  const [writing, setWriting] = useState(false)
  const [departing, setDeparting] = useState(false)
  const titles = { sidebar: t('Find your way around'), translation: t('Text translation'), projects: t('Projects'),
    models: t('Translation service'), plugins: t('Plugins') }
  const order = Object.keys(titles)
  const sequence = order.filter(key => pages.some(([page]) => page === routes[key]))
  // A different installation can resume with fewer available pages.
  const step = first.tour === 'finish' ? 'finish' :
    order.slice(order.indexOf(first.tour)).find(key => sequence.includes(key)) ?? 'finish'
  const index = sequence.indexOf(step)
  const ending = step === 'finish'
  const locked = first.busy || changing || writing || departing
  const editing = step === 'models' && path.startsWith('/services?')
  const here = path === routes[step]
  const target = useTarget(here && !ending && !editing ? step : null, attempt)
  const missing = first.error || target?.missing
  const closed = useMemo(() => closedFrame(innerWidth, innerHeight), [step, missing])
  const frame = missing || (ending && here) ? closed : target?.frame
  const settled = useAperture(mask, step, frame, reduced, editing)
  const ready = !changing && !editing && (missing || (!ending && settled && target?.node))
  const later = step === 'models' && serviceProps.service.state !== 'ready'

  useEffect(() => () => { alive.current = false }, [])
  useEffect(() => {
    if (editing || changing || first.error) return
    // A saved chapter may resume from Home. Any other navigation outside
    // the tour (including a user opening a project) wins over the observer.
    if (!here && arriving.current && path === '/') {
      arriving.current = false
      void move(routes[step], { replace: true })
    } else if (!here) first.close()
    else arriving.current = false
  }, [here, path, step, editing, changing, first.error])

  async function go(next) {
    if (locked || !alive.current) return
    if (first.error) return exit('save')
    setChanging(true)
    if (!reduced) await new Promise(resolve => setTimeout(resolve, 160))
    if (!alive.current) return
    const route = routes[next] ?? '/'
    // Use the same unsaved-edit and busy checks as the real sidebar.
    if (route !== path && !await move(route, { replace: true })) {
      setChanging(false)
      return
    }
    if (!alive.current) return
    const saved = await first.save({ tour: next }, next === 'skipped')
    if (next === 'skipped' && saved) return exit()
    setChanging(false)
  }

  function exit(reason) {
    first.close(reason)
    const selector = reason || retriedFinish.current ? '.workspace-nav a[aria-current="page"]'
      : '.getting-started header button, .welcome-shortcuts a'
    requestAnimationFrame(() => document.querySelector(selector)?.focus({ preventScroll: true }))
  }

  async function finish() {
    if (locked || !alive.current) return
    if (first.error) retriedFinish.current = true
    if (await first.save({ tour: 'complete' }, true) && alive.current) setDeparting(true)
  }
  function skip() {
    if (locked || (ending && !missing)) return
    void go('skipped')
  }
  function openPage(page) {
    const key = sequence.find(id => routes[id] === page)
    if (key && key !== step) void go(key)
  }
  useTourFocus({ paused: editing, node: writing ? null : target?.node, ready: Boolean(ready), panel, skip, openPage })

  // Complete the close first. Only the unbroken ground carries the farewell.
  useEffect(() => {
    if (!ending || !here || !settled || first.error || locked) return
    const timer = setTimeout(finish, reduced ? 850 : 1350)
    return () => clearTimeout(timer)
  }, [ending, here, settled, first.error, locked, reduced])
  useEffect(() => {
    if (!departing) return
    const timer = setTimeout(exit, reduced ? 0 : 480)
    return () => clearTimeout(timer)
  }, [departing])

  if (editing) return null
  const back = ending ? sequence.at(-1) : sequence[index - 1]
  const next = sequence[index + 1] ?? 'finish'
  return <div className="workbench-tour" data-tour={step} data-settled={!!settled} data-leaving={departing || undefined}>
    <svg aria-hidden="true" focusable="false"><path ref={mask} fillRule="evenodd" /></svg>
    {ending && settled && !missing && <h2 role="status" className="tour-end">{t('Let’s get started.')}</h2>}
    {(!ending || missing) && <section ref={panel} className="tour-panel" data-ready={!!ready}
      inert={ready ? undefined : ''} style={missing ? undefined : target?.panel} aria-labelledby="tour-title">
      <div className="tour-copy">
        {!missing && <small>{number(index + 1)} / {number(sequence.length)}</small>}
        <h2 id="tour-title" tabIndex={-1}>{missing ? t('Tour paused') : titles[step]}</h2>
        {first.error ? <ErrorBox message={ending ? t('Could not save the end of the tour. Retry or return to the workbench.')
          : t('Progress could not be saved. Reopen setup to check your choices.')}
          onRetry={ending ? finish : () => exit('save')} /> :
          missing ? <ErrorBox message={t('This part of the page is not visible.')}
            onRetry={() => { serviceProps.refresh(); retry(n => n + 1) }} /> :
            <Story {...{ step, serviceProps, locked, onBusy: setWriting, move }} />}
      </div>
      <div className="tour-actions">
        <Button variant="quiet" disabled={locked} data-tour-skip="" onClick={skip}>
          {first.error ? t('Open workbench') : t('Skip tour')}
        </Button>
        <div>
          {back && !first.error && <Button variant="quiet" disabled={locked} data-tour-back=""
            onClick={() => go(back)}><Icon name="back" />{t('Back')}</Button>}
          {!first.error && <Button variant={later ? 'quiet' : 'primary'} disabled={locked} data-tour-next=""
            onClick={() => go(next)}>{later ? t('Set up later') : next === 'finish' ? t('Finish tour') : t('Next')}
            <Icon name="next" /></Button>}
        </div>
      </div>
    </section>}
  </div>
}
