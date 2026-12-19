// SPDX-License-Identifier: MIT
import { aimAt, angleTo, globeLayout } from './globe-layout.mjs'

const clampPitch = value => Math.min(Math.PI / 2, Math.max(-Math.PI / 2, value))

// Keep the rotation and pointer capture outside React's render cycle. Moving
// this SVG to its next layout position must never reconstruct the camera.
export function mountGlobe(svg) {
  const labels = Array.from(svg.querySelectorAll('text'))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let widths, selected = [], selectable, onSelect, mode, paused, compact
  let frame, timer, previous, lastTime, phase = 0, velocity = 0
  let camera, target, drag, visible = true, alive = true
  const moving = () => mode === 'animated' && !reduced?.matches
  const awake = () => alive && !paused && visible && !document.hidden
  const canPick = item => !selectable || selectable.includes(item.code)

  function draw() {
    if (!camera || !widths) return
    const points = globeLayout(camera, selected, widths, compact, selectable)
    for (const point of points) {
      const text = labels[point.index]
      const pick = canPick(point) && point.opacity > 0
      if (text.hasAttribute('data-pick') !== pick) text.toggleAttribute('data-pick', pick)
      const opacity = point.opacity.toFixed(2)
      const old = text.getAttribute('opacity')
      if (text.hasAttribute('data-shown') !== (old > 0 && point.opacity > 0))
        text.toggleAttribute('data-shown', old > 0 && point.opacity > 0)
      if (old !== opacity) text.setAttribute('opacity', opacity)
      if (!point.opacity) continue
      const transform = 'translate(' + point.x.toFixed(2) + ' ' + point.y.toFixed(2) +
        ') scale(' + (point.size / 30).toFixed(4) + ')'
      text.setAttribute('transform', transform)
    }
  }
  function measure() {
    if (!alive) return
    widths = labels.map(text => text.getComputedTextLength?.() / 30 || text.textContent.length * .78)
    draw()
  }
  function stop() {
    clearTimeout(timer)
    window.cancelAnimationFrame?.(frame)
    lastTime = undefined
  }
  function tick(now) {
    if (!awake() || !moving() || drag) return
    const dt = Math.min(.06, (now - (lastTime ?? now)) / 1000)
    lastTime = now
    phase += dt
    target.yaw += velocity * dt
    velocity *= Math.exp(-dt * 5.8)
    const drift = Math.sin(phase * .32) * .22
    const yaw = angleTo(camera.yaw, target.yaw + drift)
    const pitch = target.pitch - camera.pitch
    const progress = 1 - Math.exp(-dt * 8)
    camera.yaw += yaw * progress
    camera.pitch += pitch * progress
    draw()
    // The idle movement is deliberately slow. Do not wake on every refresh.
    const delay = Math.abs(yaw) + Math.abs(pitch) > .04 ? 0 : 45
    timer = setTimeout(() => { frame = window.requestAnimationFrame(tick) }, delay)
  }
  function resume() {
    stop()
    if (!awake()) return
    if (!moving()) camera = { ...target }
    draw()
    if (moving() && !drag && window.requestAnimationFrame && svg.clientWidth)
      frame = window.requestAnimationFrame(tick)
  }
  function down(event) {
    if (event.button !== 0 || drag || paused) return
    stop()
    velocity = 0
    const code = event.target.closest('text[data-pick]')?.getAttribute('lang')
    const { clientX: x, clientY: y, timeStamp: time, pointerId: id } = event
    drag = { x, y, id, code }
    previous = { x, time }
    svg.setPointerCapture?.(id)
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return
    const { clientX: x, clientY: y, timeStamp: time } = event
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 6) return
    const radians = Math.PI / Math.max(1, svg.clientWidth)
    velocity = Math.min(4, Math.max(-4, (x - previous.x) * radians * 1000 / Math.max(8, time - previous.time)))
    camera.yaw += (x - drag.x) * radians
    camera.pitch = clampPitch(camera.pitch - (y - drag.y) * radians)
    target = { ...camera }
    phase = 0
    drag = { x, y, id: drag.id, moved: true }
    previous = { x, time }
    draw()
  }
  function end(event) {
    if (!drag || drag.id !== event.pointerId) return
    const pick = event.type === 'pointerup' && !drag.moved && drag.code
    if (event.type !== 'pointerup' || !moving() || event.timeStamp - previous.time > 80) velocity = 0
    drag = null
    if (pick) {
      target = aimAt([pick])
      onSelect?.(pick)
    }
    resume()
  }
  function key(event) {
    const directions = { ArrowRight: [.36, 0], ArrowLeft: [-.36, 0], ArrowUp: [0, .3], ArrowDown: [0, -.3] }
    if (paused || drag || event.altKey || event.metaKey || event.ctrlKey) return
    const direction = directions[event.key]
    if (Array.isArray(direction)) {
      target.yaw += direction[0]
      target.pitch = clampPitch(target.pitch + direction[1])
    } else if (event.key === 'Home') target = aimAt(selected)
    else if (event.key === 'Enter' || event.key === ' ') {
      const front = globeLayout(camera, selected, widths, compact, selectable)
        .filter(item => item.opacity && canPick(item))
        .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0]
      if (!front) return
      target = aimAt([front.code])
      onSelect?.(front.code)
    } else return
    event.preventDefault()
    velocity = 0
    phase = 0
    resume()
  }
  const resize = window.ResizeObserver && new ResizeObserver(([entry]) => {
    compact = entry.contentRect.width < 350
    resume()
  })
  const observer = window.IntersectionObserver && new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    resume()
  })
  const listeners = { pointerdown: down, pointermove: move, pointerup: end,
    pointercancel: end, lostpointercapture: end, keydown: key }
  for (const [name, fn] of Object.entries(listeners)) svg.addEventListener(name, fn)
  document.addEventListener('visibilitychange', resume)
  reduced?.addEventListener?.('change', resume)
  document.fonts?.addEventListener?.('loadingdone', measure)
  resize?.observe(svg)
  observer?.observe(svg)
  compact = svg.clientWidth < 350
  measure()
  return {
    update(props) {
      const change = !camera || selected.join() !== props.selected.join()
      if (change) {
        target = aimAt(props.selected)
        if (!camera) camera = { ...target }
        velocity = 0
        phase = 0
      }
      selected = props.selected
      selectable = props.selectable
      onSelect = props.onSelect
      mode = props.mode
      paused = props.paused
      if (change) measure()
      resume()
    },
    dispose() {
      alive = false
      stop()
      for (const [name, fn] of Object.entries(listeners)) svg.removeEventListener(name, fn)
      document.removeEventListener('visibilitychange', resume)
      reduced?.removeEventListener?.('change', resume)
      document.fonts?.removeEventListener?.('loadingdone', measure)
      resize?.disconnect()
      observer?.disconnect()
    },
  }
}
