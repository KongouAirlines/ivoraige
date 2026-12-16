import { useLocale } from './interface-locale.jsx'
import React, { useEffect, useLayoutEffect, useState } from 'react'

// A draft can be discarded. An editor write that is already in flight cannot.
// Track just the write, never the lifetime of a background translation task.
export function useSavingGuard(saving) {
  useLayoutEffect(() => {
    if (!saving) return
    const warn = event => {
      event.preventDefault()
      if (event instanceof CustomEvent && event.detail) event.detail.busy = true
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saving])
}

export function Icon({ name }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <use href={`/assets/symbols.svg#iv-${name}`} />
  </svg>
}

export function Select({ children, ...props }) {
  return <span className="select-wrap"><select data-ui="select" {...props}>{children}</select></span>
}

export function SearchInput(props) {
  return <span className="search"><Icon name="search" /><input type="search" data-ui="search" {...props} /></span>
}

export function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const changed = () => setMatches(media.matches)
    changed()
    media.addEventListener('change', changed)
    return () => media.removeEventListener('change', changed)
  }, [query])
  return matches
}

const stateNames = {
  queued: 'Queued',
  running: 'Running',
  paused: 'Paused',
  succeeded: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
  abandoned: 'Abandoned',
}

export const kindNames = {
  import: 'Import',
  translate: 'Translate',
  export: 'Export',
}

function TaskStatus({ state }) {
  const { t } = useLocale()
  return <span className={`status status-${state}`}>{stateNames[state] ? t(stateNames[state]) : state || '—'}</span>
}

export const status = state => <TaskStatus state={state} />

export function useRemote(loader, deps) {
  const { errorMessage } = useLocale()
  const [value, setValue] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let alive = true
    setLoading(true)
    loader()
      .then(
        v => {
          if (alive) {
            setValue(v)
            setError('')
          }
        },
        e => {
          if (alive) setError(e)
        }
      )
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, deps)
  return { value, error: errorMessage(error), loading, setValue }
}

export function ErrorBox({ message, onRetry }) {
  const { t, errorMessage } = useLocale()
  return message ? (
    <div className="notice error" role="alert">
      <span>{errorMessage(message)}</span>
      {onRetry && (
        <button type="button" data-ui="text-link" onClick={onRetry}>
          {t('Retry')}
        </button>
      )}
    </div>
  ) : null
}

export function Toast({ children }) {
  return <div data-ui="toast" role="status"><Icon name="check" />{children}</div>
}

export function Empty({ title, detail, action }) {
  return (
    <div className="empty">
      <div className="empty-glyph">◇</div>
      <h3>{title}</h3>
      <p>{detail}</p>
      {action}
    </div>
  )
}

export function Button({ children, busy, variant = 'primary', ...props }) {
  const { t } = useLocale()
  return (
    <button data-ui={variant} {...props} disabled={busy || props.disabled}>
      {busy ? t('Working…') : children}
    </button>
  )
}
