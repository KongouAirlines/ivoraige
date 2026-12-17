import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from './client.mjs'
import { workbenchLocale } from './locale.mjs'

const browserLanguages = () => [...(navigator.languages || []), navigator.language].filter(Boolean)
export const LocaleContext = createContext(workbenchLocale(null))
export const useLocale = () => useContext(LocaleContext)

export function useInterfaceLocale({ available, generation, revision, settingsOnly, beginSettingsWrite }) {
  const [languages, setLanguages] = useState(browserLanguages)
  const [preference, setPreference] = useState(null)
  const [loaded, setLoaded] = useState(false)
  const [pendingWrites, setPendingWrites] = useState(0)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const queue = useRef(Promise.resolve())
  const locale = useMemo(() => workbenchLocale(preference, languages), [preference, languages])
  useEffect(() => {
    const changed = () => setLanguages(browserLanguages())
    window.addEventListener('languagechange', changed)
    return () => window.removeEventListener('languagechange', changed)
  }, [])
  // Native navigation listeners can fire as soon as the new layout is
  // visible, before passive effects rebind. Keep their translator aligned
  // with the committed language, including during a render that is abandoned.
  const committed = useRef(locale.t)
  const eventText = useCallback((...args) => committed.current(...args), [])
  useLayoutEffect(() => {
    committed.current = locale.t
    document.documentElement.lang = locale.lang
    document.title = settingsOnly ? locale.t('ivoraige Settings') : locale.t('ivoraige · Translation workbench')
  }, [locale, settingsOnly])
  useEffect(() => {
    if (!available) return
    let active = true
    // Serialize reads with this window's writes. An SSE invalidation during
    // a save reads the committed selection, including changes from other windows.
    const read = queue.current.then(() => api('/settings/locale'))
    queue.current = read.catch(() => {})
    read.then(result => {
      if (active) { setPreference(result.preference); setError(''); setLoaded(true) }
    }, cause => { if (active) setError(cause.message) })
    return () => { active = false }
  }, [available, generation, revision, attempt])
  async function choose(value) {
    const finishWrite = beginSettingsWrite()
    setPendingWrites(count => count + 1)
    setError('')
    const write = queue.current.then(() => api('/settings/locale', { method: 'PATCH', body: { preference: value } }))
    queue.current = write.catch(() => {})
    try { setPreference((await write).preference) }
    catch (cause) { setError(cause.message) }
    finally {
      setPendingWrites(count => count - 1)
      finishWrite()
    }
  }
  return { ...locale, eventText, preference, loaded, saving: pendingWrites > 0, error, choose, retry: () => retry(value => value + 1) }
}
