// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { interpolateFrame, openFrame, tourMask, tourPosition } from './tour-position.mjs'

export function useTarget(step, attempt) {
  const [target, setTarget] = useState(null)
  useLayoutEffect(() => {
    if (!step) return
    const workspace = document.querySelector('.app-shell')
    let timer, node, observer, raf
    const reposition = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(measure)
    }
    const measure = () => {
      const full = workspace.querySelector('[data-tour-target="' + step + '"]')
      const current = innerHeight < 540 ? full?.querySelector('[data-tour-compact]') ?? full : full
      if (node !== current) {
        node = current
        observer?.disconnect()
        if (node) {
          node.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
          observer?.observe(node)
          observer?.observe(workspace)
        }
      }
      const titlebar = document.documentElement.dataset.desktopChrome === 'integrated' ? 34 : 0
      const position = node && tourPosition(node.getBoundingClientRect(), innerWidth, innerHeight, titlebar)
      if (position) {
        clearTimeout(timer)
        timer = null
        const key = JSON.stringify(position)
        setTarget(old => old?.step === step && old.node === node && old.key === key ? old :
          { step, key, node, ...position })
      } else if (!timer) {
        timer = setTimeout(() => setTarget({ step, missing: true }), 1800)
      }
    }
    if (typeof ResizeObserver !== 'undefined') observer = new ResizeObserver(reposition)
    const updates = new MutationObserver(reposition)
    updates.observe(workspace, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] })
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    measure()
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
      observer?.disconnect()
      updates.disconnect()
    }
  }, [step, attempt])
  return target?.step === step ? target : null
}

// Keep the last painted frame, even across a resize or an interrupted move.
export function useAperture(path, step, frame, reduced, paused) {
  const previous = useRef(null)
  const started = useRef(false)
  const [settled, setSettled] = useState(null)
  useLayoutEffect(() => {
    if (paused) { previous.current = null; setSettled(null); return }
    const mask = path.current
    if (!mask) return
    const draw = rect => {
      previous.current = rect
      mask.setAttribute('d', tourMask(rect, innerWidth, innerHeight))
    }
    const from = previous.current ?? openFrame(innerWidth, innerHeight)
    draw(from)
    if (!frame) return
    const duration = reduced ? 0 : settled === step ? 110 : 680
    const delay = !started.current && !reduced && step === 'sidebar' ? 520 : 0
    let animation, timer
    function animate() {
      started.current = true
      const begin = performance.now()
      const tick = () => {
        const t = duration ? Math.min(1, (performance.now() - begin) / duration) : 1
        draw(t === 1 ? frame : interpolateFrame(from, frame, t * t * (3 - 2 * t)))
        if (t < 1) animation = requestAnimationFrame(tick)
        else setSettled(step)
      }
      tick()
    }
    if (delay) timer = setTimeout(animate, delay)
    else animate()
    return () => { clearTimeout(timer); cancelAnimationFrame(animation) }
  }, [step, frame, reduced, paused])
  return settled === step
}

// Keep native controls in the aperture in the tab order and accessibility
// tree. The remainder of the workbench is inert until the tour is gone.
export function useTourFocus({ paused, node, ready, panel, skip, openPage }) {
  useLayoutEffect(() => {
    if (paused) return
    const app = document.querySelector('.app-shell')
    const hidden = []
    const hide = element => {
      if (!element.hasAttribute('inert')) { element.setAttribute('inert', ''); hidden.push(element) }
    }
    if (!ready || !node || !app.contains(node)) hide(app)
    else {
      for (let current = node; current !== app; current = current.parentElement) {
        for (const sibling of current.parentElement.children) if (sibling !== current) hide(sibling)
      }
    }
    if (ready && panel.current) {
      panel.current.querySelector('.tour-copy').scrollTop = 0
      panel.current.querySelector('h2')?.focus({ preventScroll: true })
    }
    return () => hidden.forEach(element => element.removeAttribute('inert'))
  }, [paused, ready, node])
  useEffect(() => {
    if (paused) return
    const key = e => {
      if (e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); skip(); return }
      if (e.key !== 'Tab') return
      e.preventDefault()
      const items = [panel.current, ready && node].filter(Boolean).flatMap(el =>
        [...el.querySelectorAll('a[href], button:enabled, select:enabled, input:enabled, textarea:enabled')])
        .filter(el => !el.closest('[hidden],[inert]'))
      const i = items.indexOf(document.activeElement)
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length
      items[next]?.focus()
    }
    const click = e => {
      if (!ready || !node?.contains(e.target) || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      const link = e.target.closest?.('.workspace-nav a')
      if (!link) return
      e.preventDefault()
      openPage(link.hash.slice(1))
    }
    window.addEventListener('keydown', key)
    document.addEventListener('click', click, true)
    return () => {
      window.removeEventListener('keydown', key)
      document.removeEventListener('click', click, true)
    }
  }, [paused, node, ready, skip, openPage])
}
