// Windows shell only. The normal WebUI has no native controls or privileges.
if (window.top === window && location.origin === ownerOrigin) {
  const mount = () => {
    const page = document
    let sequence = 0
    const signal = action => {
      sequence ^= 1
      document.title = `ivoraige:window:${action}:${sequence}`
    }
    const controls = document.createElement('div')
    controls.className = 'desktop-window-controls'
    controls.setAttribute('role', 'group')
    const buttons = []
    for (const [action, en, zh, glyph] of [
      ['minimize', 'Minimize', '最小化', 'M3 11h10'],
      ['maximize', 'Maximize or restore', '最大化或还原', 'M3 3h10v10H3z'],
      ['close', 'Close window', '关闭窗口', 'm3 3 10 10M13 3 3 13'],
    ]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.windowAction = action
      buttons.push({ button, en, zh })
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('viewBox', '0 0 16 16')
      svg.setAttribute('aria-hidden', 'true')
      const path = document.createElementNS(svg.namespaceURI, 'path')
      path.setAttribute('d', glyph)
      svg.append(path)
      button.append(svg)
      button.addEventListener('click', event => { if (event.isTrusted) signal(action) })
      controls.append(button)
    }
    const updateLabels = () => {
      const chinese = document.documentElement.lang.toLowerCase().startsWith('zh')
      controls.setAttribute('aria-label', chinese ? '窗口操作' : 'Window controls')
      for (const { button, en, zh } of buttons) {
        button.title = chinese ? zh : en
        button.setAttribute('aria-label', button.title)
      }
    }
    updateLabels()
    new MutationObserver(updateLabels).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    const drag = document.createElement('div')
    drag.className = 'desktop-window-drag'
    drag.setAttribute('aria-hidden', 'true')
    let start
    drag.addEventListener('pointerdown', event => {
      if (event.isTrusted && event.button === 0 && event.pointerType !== 'touch') {
        start = { x: event.screenX, y: event.screenY }
      }
    })
    drag.addEventListener('pointermove', event => {
      if (!event.isTrusted || !start || !(event.buttons & 1)) { start = null; return }
      if (Math.hypot(event.screenX - start.x, event.screenY - start.y) >= 3) {
        start = null
        signal('drag')
      }
    })
    for (const event of ['pointerup', 'pointercancel', 'pointerleave']) {
      drag.addEventListener(event, () => { start = null })
    }
    drag.addEventListener('dblclick', event => {
      if (event.isTrusted && event.button === 0) signal('maximize')
    })
    const place = () => {
      // A modal dialog makes siblings inert. Move the same controls into it
      // while open, rather than losing window controls on a Settings overlay.
      const host = Array.from(page.querySelectorAll('dialog:modal')).at(-1) ?? page.body
      if (host && controls.parentElement !== host) host.prepend(drag, controls)
    }
    place()
    new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes' ? record.target.localName === 'dialog'
        : [...record.removedNodes].some(node => node.nodeType === 1 && node.contains(controls)))) place()
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
    document.documentElement.dataset.desktopChrome = 'integrated'
    signal('ready')
    // DOMContentLoaded only proves that the frame exists. A paired React view
    // may mount before or after us. Pick up both orders and later session loss.
    const report = () => {
      const state = document.documentElement.dataset.workbenchState
      if (state === 'paired' || state === 'unpaired') signal(state)
    }
    new MutationObserver(report).observe(document.documentElement, { attributes: true, attributeFilter: ['data-workbench-state'] })
    setTimeout(report, 0)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true })
  else mount()
}
