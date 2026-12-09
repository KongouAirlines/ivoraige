import React, { useEffect, useState } from 'react'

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

export const fmt = date =>
  date
    ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(date)
      )
    : '—'

const stateNames = {
  queued: '排队中',
  running: '进行中',
  paused: '已暂停',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
  abandoned: '已放弃',
}

export const kindNames = {
  import: '导入',
  translate: '翻译',
  export: '导出',
}

export const status = s => <span className={`status status-${s}`}>{stateNames[s] || s || '—'}</span>

export function useRemote(loader, deps) {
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
          if (alive) setError(e.message)
        }
      )
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, deps)
  return { value, error, loading, setValue }
}

export function ErrorBox({ message, onRetry }) {
  return message ? (
    <div className="notice error" role="alert">
      <span>{message}</span>
      {onRetry && (
        <button type="button" data-ui="text-link" onClick={onRetry}>
          重试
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
  return (
    <button data-ui={variant} {...props} disabled={busy || props.disabled}>
      {busy ? '处理中…' : children}
    </button>
  )
}
