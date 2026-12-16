// Invoked only by the native macOS quit flow. Keep editors interactive
// while awaiting a host result. Freeze on the final close check only.
(() => {
  if (FREEZE) {
    // A modal dialog escapes inherited inertness. Guard its controls too.
    const roots = [document.documentElement, ...document.querySelectorAll('dialog[open]')]
      .filter(element => !element.inert)
    if (roots.some(element => !('inert' in element))) return null
    if (roots.length) {
      const focused = document.activeElement
      window.addEventListener('ivoraige:resume-editing', () => {
        for (const element of roots) element.inert = false
        if (focused?.isConnected) focused.focus({ preventScroll: true })
      }, { once: true })
      for (const element of roots) element.inert = true
    }
  }
  const leave = new CustomEvent('beforeunload', { cancelable: true, detail: {} })
  const clean = window.dispatchEvent(leave)
  return { zh: document.documentElement.lang.startsWith('zh'),
    busy: Boolean(leave.detail.busy), dirty: !clean }
})()
