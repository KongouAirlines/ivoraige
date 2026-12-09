import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isTranslationTimeout } from '../src/request-timeout.mjs'

const PATH = '/settings/runtime'
const savedDraft = settings => settings.translationTimeout.overrideMs === null ? '' : String(settings.translationTimeout.overrideMs)

export function RuntimeSettings({ api, ErrorBox, onGuardChange, available = true, refreshKey = 0 }) {
  const [settings, setSettings] = useState(null)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [readTick, setReadTick] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const writing = useRef(false)
  const serial = useRef(0)
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false; serial.current += 1 }
  }, [])
  useEffect(() => {
    if (!available || busy) return
    const request = ++serial.current
    api(PATH).then(({ settings }) => {
      if (active.current && request === serial.current) {
        setSettings(settings)
      }
    }, failure => { if (active.current && request === serial.current) setError(failure.message) })
    return () => { serial.current += 1 }
  }, [api, available, busy, refreshKey, readTick])

  const value = draft?.value ?? (settings ? savedDraft(settings) : '')
  const dirty = !!draft
  useLayoutEffect(() => { onGuardChange?.({ dirty, busy }) }, [dirty, busy, onGuardChange])
  useLayoutEffect(() => () => onGuardChange?.({ dirty: false, busy: false }), [onGuardChange])
  useEffect(() => {
    if (!dirty && !busy) return
    const warn = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, busy])

  function edit(value) {
    setNotice(''); setError('')
    setDraft(previous => {
      const baseline = previous?.baseline ?? savedDraft(settings)
      const revision = previous?.revision ?? settings.revision
      return value === baseline && revision === settings.revision ? null : { value, baseline, revision }
    })
  }
  const timeoutMs = value.trim() === '' ? null : Number(value)
  const valid = timeoutMs === null || isTranslationTimeout(timeoutMs)
  const stale = !!draft && draft.revision !== settings?.revision
  async function save(event) {
    event.preventDefault()
    if (!available || !draft || !valid || stale || writing.current) return
    writing.current = true
    serial.current += 1
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await api(PATH, { method: 'PATCH', body: { timeoutMs, revision: draft.revision } })
      if (!active.current) return
      setSettings(result.settings)
      setDraft(null)
      setNotice('已保存，对新受理的翻译任务生效。')
    } catch (failure) {
      if (active.current) setError(failure.code === 'CONFLICT'
        ? '全局设置已在别处修改。请重新读取后再决定是否覆盖。' : failure.message)
    } finally {
      writing.current = false
      if (active.current) setBusy(false)
    }
  }
  const reload = () => {
    setDraft(null); setError(''); setNotice(''); setReadTick(tick => tick + 1)
  }
  return <section className="page">
    <h2>全局运行</h2>
    <p className="muted">只影响之后受理且继承全局默认的正式翻译。已提交的任务、模型的显式超时和即时预览配置不随此处改变。</p>
    {error && <ErrorBox message={error}/>}
    {notice && <p role="status">{notice}</p>}
    {!settings ? <button type="button" data-ui="secondary" onClick={reload} disabled={!available}>重新读取</button>
      : <form className="form" onSubmit={save}>
        <p>当前默认：{settings.translationTimeout.effectiveMs} ms
          （{settings.translationTimeout.source === 'global' ? '全局设置' : '内置默认'}）</p>
        <div className="form-grid"><label>正式翻译请求超时 (ms)
          <input data-ui="input" type="number" min="1" step="1" max={settings.translationTimeout.maximumMs}
            placeholder={String(settings.translationTimeout.builtInMs)} value={value}
            onChange={event => edit(event.target.value)} disabled={!available || busy}/>
        </label></div>
        <p className="muted">留空恢复内置默认。该值按一次模型请求计，不是整个文档的处理时限。</p>
        {stale && <p role="status">全局设置在别处已修改，需重新读取后再保存。</p>}
        <div className="row">
          <button data-ui="primary" type="submit" disabled={!available || busy || !dirty || !valid || stale}>
            {busy ? '正在保存…' : '保存'}
          </button>
          <button data-ui="quiet" type="button" onClick={() => edit('')}
            disabled={!available || busy || value === ''}>恢复内置默认</button>
          {(stale || error) && <button data-ui="secondary" type="button" onClick={reload}
            disabled={!available || busy}>重新读取并舍弃草稿</button>}
        </div>
      </form>}
  </section>
}
