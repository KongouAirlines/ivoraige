// Injected by the Windows shell only. The page keeps its ordinary browser title.
if (window.top === window && location.origin === ownerOrigin) {
  const sync = () => {
    const root = document.documentElement
    const forced = matchMedia('(forced-colors: active)')
    let last
    const update = () => {
      const palette = forced.matches ? 'system' : root.dataset.theme
      if (!['day', 'night', 'system'].includes(palette) || last === palette) return
      last = palette
      // Private presentation signal, not a web-to-native command or capability.
      document.title = `ivoraige:caption:${palette}`
    }
    new MutationObserver(update).observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    forced.addEventListener('change', update)
    update()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sync, { once: true })
  else sync()
}
