// Silent probe. An unmounted or disconnected page cannot consent to exit.
(() => {
  if (document.documentElement.dataset.workbenchState !== 'paired' || document.querySelector('dialog[open]')) return false
  const event = new CustomEvent('beforeunload', { cancelable: true, detail: { maintenance: true } })
  return window.dispatchEvent(event) && event.detail.guarded === true && !event.detail.busy
})()
