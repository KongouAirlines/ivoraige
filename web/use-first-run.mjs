// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { saveProgress } from '../src/first-run-choices.mjs'

const endpoint = '/settings/first-run'
const finished = step => step === 'complete' || step === 'skipped'
const touring = progress => progress.tour !== 'pending' && !finished(progress.tour)
const resume = progress => !finished(progress.setup) || touring(progress)
const change = (body, keepalive = false) => api(endpoint, { method: 'PATCH', body, keepalive })
const release = windowId => change({ action: 'release', windowId }, true).catch(() => {})
const can = (capabilities, id) => capabilities?.operations?.some(op => op.id === id && op.available)

// A lease is unique to this view, never copied via sessionStorage when
// duplicating a tab. Only the saved step survives the host or window.
export function useFirstRun({ disabled, settingsOnly, path, capabilities, taskData, hasTasks, subscriptionId, revision, beginSettingsWrite }) {
  const available = !disabled && ['getFirstRun', 'updateFirstRun'].every(id => can(capabilities.value, id))
  const [initial, setInitial] = useState(() => !disabled && !settingsOnly && path === '/')
  const [progress, setProgress] = useState(null)
  const [session, setSession] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const lease = useRef(null)
  const stream = useRef(null)
  const bound = useRef(null)
  stream.current = subscriptionId
  const reading = useRef(0)
  const writing = useRef(false)
  const blocked = hasTasks && (taskData.error || taskData.value?.some(row =>
    ['queued', 'running', 'paused'].includes(row.state)))
  const waiting = hasTasks && (taskData.loading || !taskData.value && !taskData.error)
  const home = !settingsOnly && path === '/'
  const ready = available && (home || ['/settings', '/settings/general'].includes(path)) && !(initial && waiting)
  const start = useRef(false)
  start.current = initial && home && !blocked
  const refresh = useCallback(() => setAttempt(n => n + 1), [])
  const close = useCallback((reason = null) => {
    start.current = false
    const id = lease.current
    lease.current = null
    if (id) void release(id)
    setSession(null)
    setInitial(false)
    setBusy(false)
    setError(reason)
    if (id) refresh()
  }, [refresh])
  const open = useCallback(async (automatic = false, tour = false) => {
    if (!available || settingsOnly || lease.current || writing.current) return
    const windowId = crypto.randomUUID()
    lease.current = windowId
    reading.current++
    setBusy(true)
    setError(null)
    try {
      const subscriptionId = stream.current
      const { progress: latest } = await change({ action: 'claim', windowId, subscriptionId })
      if (lease.current !== windowId) {
        void release(windowId)
        return
      }
      bound.current = subscriptionId
      setProgress(latest)
      if (automatic && !resume(latest)) return close()
      const enterTour = tour || (automatic && finished(latest.setup))
      setSession({ windowId, progress: latest, ...(enterTour
        ? { tour: touring(latest) ? latest.tour : 'sidebar' }
        : { setup: finished(latest.setup) ? 'welcome' : latest.setup }) })
      return true
    } catch (cause) {
      if (lease.current === windowId) close(cause.details?.reason === 'window' ? 'occupied' : 'read')
    } finally {
      if (lease.current === windowId) { setBusy(false); setInitial(false) }
    }
  }, [available, settingsOnly, close])
  const reveal = useCallback(() => {
    setSession(value => value && ({ windowId: value.windowId, progress: value.progress, tour: value.progress.tour }))
  }, [])

  // Only the original home route may start the flow automatically. An
  // explicit route, including a restored task, always wins a pending read.
  useEffect(() => {
    if (disabled || (!home && !session?.tour) || capabilities.error || (capabilities.value && !available)) {
      if (initial || lease.current) close()
    } else if (initial && blocked) close()
  }, [disabled, home, session?.tour, initial, available, blocked, capabilities.error, capabilities.value, close])
  useEffect(() => {
    if (!ready || lease.current) return
    const ticket = ++reading.current
    let active = true
    api(endpoint).then(({ progress: current }) => {
      if (!active || ticket !== reading.current) return
      if (!current) { setInitial(false); return }
      setProgress(current)
      if (!start.current || !resume(current) || current.busy) setInitial(false)
      else void open(true)
    }, () => {
      if (!active || ticket !== reading.current) return
      setInitial(false)
      setError('read')
    })
    return () => { active = false }
  }, [ready, revision, attempt, open])

  const id = session?.windowId
  useEffect(() => {
    if (!id || !subscriptionId || bound.current === subscriptionId || session.leaving || lease.current !== id) return
    let active = true
    change({ action: 'claim', windowId: id, subscriptionId }).then(() => {
      if (lease.current !== id) void release(id)
      else if (active) bound.current = subscriptionId
    }, () => { if (active && lease.current === id) close('expired') })
    return () => { active = false }
  }, [id, subscriptionId, session?.leaving, close])
  useEffect(() => {
    if (!id) return
    let active = true
    const renew = async () => {
      if (document.hidden || lease.current !== id) return
      try { await change({ action: 'renew', windowId: id }) }
      catch { if (active && lease.current === id) close('expired') }
    }
    const interval = setInterval(renew, 15000)
    document.addEventListener('visibilitychange', renew)
    return () => {
      active = false
      clearInterval(interval)
      document.removeEventListener('visibilitychange', renew)
    }
  }, [id, close])
  useEffect(() => {
    const hide = () => close()
    window.addEventListener('pagehide', hide)
    return () => {
      window.removeEventListener('pagehide', hide)
      if (lease.current) void release(lease.current)
      lease.current = null
    }
  }, [close])

  async function save(changes, done = false) {
    if (!id || id !== lease.current || writing.current) return false
    const finish = beginSettingsWrite()
    writing.current = true
    setBusy(true)
    setError(null)
    try {
      const { progress: current } = await saveProgress(session.progress, changes, () => api(endpoint), revision => {
        if (lease.current !== id) throw new Error('Setup closed')
        return change({ action: 'save', windowId: id, revision, changes })
      })
      if (lease.current !== id) return false
      setProgress(current)
      setSession({ ...session, progress: current, leaving: done,
        ...(!done && (session.tour ? { tour: current.tour } : { setup: current.setup })) })
      return true
    } catch (cause) {
      if (lease.current !== id) return false
      if (cause.details?.reason === 'window') close('expired')
      else setError('save')
      return false
    } finally {
      writing.current = false
      if (lease.current === id) setBusy(false)
      finish()
    }
  }
  async function checklist(value) {
    if (!available || !progress || lease.current || writing.current) return
    const finish = beginSettingsWrite()
    writing.current = true
    reading.current++
    setBusy(true)
    setError(null)
    try {
      const changes = { checklist: value }
      const { progress: next } = await saveProgress(progress, changes, () => api(endpoint),
        revision => change({ action: 'save', revision, changes }))
      setProgress(next)
    } catch {
      setError('save')
      refresh()
    } finally {
      writing.current = false
      setBusy(false)
      finish()
    }
  }
  return { available, initial, step: session?.setup, tour: session?.tour, progress,
    error, busy, leaving: session?.leaving, open, save, reveal, close, checklist,
    refresh: () => { setError(null); refresh() } }
}
