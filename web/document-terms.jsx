// SPDX-License-Identifier: MIT
import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { Button, ErrorBox, Select, useRemote } from './ui.jsx'
import './document-terms.css'

const labels = { name: 'Possible name', place: 'Possible place', phrase: 'Repeated term', library: 'Project term' }
const findings = { mismatch: 'Check the chosen wording', variants: 'Different translations', conflict: 'Library conflict' }

export function useDocumentTerms({ projectId, docId, targetLang, enabled, revision, waiting }) {
  const key = JSON.stringify([projectId, docId, targetLang])
  const [page, setPage] = useState(null)
  const cursors = page?.key === key ? page.cursors : []
  const cursor = cursors.at(-1)
  const data = useRemote(() => {
    if (!enabled || waiting) return Promise.resolve(null)
    return api('/operations/inspectDocumentTerms', { method: 'POST',
      body: { projectId, docId, targetLang, limit: 8, cursor } }).then(report => ({ ...report, key, cursor }))
  }, [enabled, key, cursor, revision, waiting])
  const report = enabled && !waiting && !data.error && data.value?.key === key && data.value.cursor === cursor
    ? data.value : null
  return { ...data, report, previous: !!cursors.length, next: report?.nextCursor,
    back: () => setPage({ key, cursors: cursors.slice(0, -1) }),
    forward: () => setPage({ key, cursors: [...cursors, report.nextCursor] }),
    reset: () => setPage(null) }
}

export function DocumentTerms({ state, projectId, docId, sourceLang, targetLang, disabled, canRefresh, canConfirm,
  useContext, setUseContext, canSetContext, onLocate, onRefresh, onChange, onDirtyChange, onToggle }) {
  const { t, number, errorMessage } = useLocale()
  const { report, error, loading } = state
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState('')
  const [edit, setEdit] = useState(null)
  const [feedback, setFeedback] = useState('')
  const [failure, setFailure] = useState(null)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const locked = disabled || saving || loading
  const selected = edit?.term ?? report?.items.find(row => row.source === chosen) ?? report?.items[0]
  const refresh = report?.refresh
  const change = value => { setChosen(value); setFeedback(''); setFailure(null) }
  const reload = () => { change(''); state.reset(); onChange() }
  const dirty = !!edit && (edit.target !== edit.initial || edit.scope !== edit.initialScope)
  useEffect(() => {
    if (!dirty) return
    onDirtyChange?.(true)
    const warn = event => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => { onDirtyChange?.(false); window.removeEventListener('beforeunload', warn) }
  }, [dirty, onDirtyChange])
  function begin() {
    const initial = selected.expected[0] ?? ''
    const initialScope = selected.scope ?? 'source'
    setEdit({ term: selected, reviewKey: report.reviewKey, initial, initialScope, target: initial, scope: initialScope })
    onToggle(true)
    change(selected.source)
  }
  async function save(event) {
    event.preventDefault()
    if (locked || pending.current || !dirty || !edit.target.trim()) return
    pending.current = true
    setSaving(true)
    setFailure(null)
    try {
      await api('/operations/confirmDocumentTerm', { method: 'POST', body: { projectId, docId, targetLang,
        reviewKey: edit.reviewKey, source: edit.term.source, target: edit.target.trim(), scope: edit.scope } })
      setFeedback(t('Saved {term} to the project library.', { term: edit.term.source }))
      setEdit(null)
      onToggle(false)
      state.reset()
      onChange()
    } catch (err) { setFailure(err) }
    finally { pending.current = false; setSaving(false) }
  }
  const count = (key, value) => t(key, { count: number(value) })
  if (!report && !edit && !error && !open) return null
  return <section className="document-terms" aria-label={t('Terms and names')}>
    <div className="term-tools">
      <Button variant="quiet" aria-expanded={open} disabled={!!edit} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾ ' : '▸ '}</span>{t('Terms and names')}
        {report && ' · ' + count('{count} entries', report.total)}
      </Button>
      {!!report?.flagged && <strong className="term-flag">{count('{count} to check', report.flagged)}</strong>}
      {!open && !!refresh?.count && <span>{count('{count} machine drafts affected', refresh.count)}</span>}
      {report && canSetContext && report.canSetContext && <label className="term-context">
        <input type="checkbox" checked={useContext} disabled={locked} onChange={e => setUseContext(e.target.checked)} />
        {t('Include the heading and up to two source paragraphs on each side within the chapter')}
      </label>}
      {open && <Button variant="quiet" onClick={reload} disabled={locked || !!edit}>{t('Check again')}</Button>}
    </div>
    <ErrorBox message={error} onRetry={!edit ? reload : undefined} />
    {open && <div className="term-body">
      {refresh && (refresh.count > 0 || refresh.protectedCount > 0 || refresh.conflictCount > 0) &&
        <div className="term-refresh">
          {!!refresh.count && <>
            <div>
              <strong>{count('{count} machine drafts affected', refresh.count)}</strong>
              <p className="hint">{t('Segments {numbers}', { numbers: refresh.orders.map(i => number(i + 1)).join(', ') })}
                {refresh.count > refresh.orders.length ? ' …' : ''} · {t('Uses the selected service and may incur charges.')}</p>
            </div>
            <Button variant="primary" disabled={locked || !canRefresh || !!edit}
              onClick={() => onRefresh(refresh.key)}>{count('Retranslate {count} affected drafts', refresh.count)}</Button>
          </>}
          {!!refresh.protectedCount && <div className="term-tools term-kept">
            <span>{count('Kept {count} drafts for manual review.', refresh.protectedCount)}{' '}
              {t('Segments {numbers}', { numbers: refresh.protectedOrders.map(i => number(i + 1)).join(', ') })}
              {refresh.protectedCount > refresh.protectedOrders.length ? ' …' : ''}</span>
            <span className="hint">{t('Check and save these translations before exporting the updated draft.')}</span>
            <Button variant="quiet" disabled={locked || !!edit} onClick={() => onLocate(refresh.firstProtectedUnitId)}>
              {t('Review first saved draft')}</Button>
          </div>}
          {!!refresh.conflictCount && <p>{count('Resolve library conflicts in {count} segments first.', refresh.conflictCount)}</p>}
        </div>}
      {feedback && <p role="status">{feedback}</p>}
      <p className="hint">{t('Local suggestions use the source and saved translations. Only a confirmed term changes the library.')}</p>
      {report?.partial && <p className="hint">{t('Some passages were too long for the complete candidate scan.')}</p>}
      {report && !report.total && <p>{t('No recurring names or terms were found.')}</p>}
      {selected && <div className="term-columns">
        <div>
          <div className="term-options">
            {report?.items.map(item => <Button key={item.source} variant="quiet" aria-pressed={selected.source === item.source}
              disabled={saving || !!edit} onClick={() => change(item.source)}>
              <bdi lang={sourceLang}>{item.source}</bdi>
              <span className={item.issue ? 'term-flag' : 'hint'}>{t(findings[item.issue] ?? labels[item.kind])}</span>
            </Button>)}
          </div>
          <div className="term-tools">
            {state.previous && <Button variant="quiet" disabled={locked || !!edit} onClick={state.back}>{t('Previous terms')}</Button>}
            {state.next && <Button variant="quiet" disabled={locked || !!edit} onClick={state.forward}>{t('More terms')}</Button>}
          </div>
        </div>
        <div className="term-evidence">
          <div className="term-tools">
            <strong lang={sourceLang}>{selected.source}</strong>
            {selected.expected.length > 0 && <bdi lang={targetLang}>→ {selected.expected.join(' / ')}</bdi>}
            <span className="hint">{count('{count} segments', selected.count)}
              {!!selected.chapters && ' · ' + count('{count} chapters', selected.chapters)}</span>
            {!edit && selected.editable && canConfirm && <Button variant="secondary" disabled={locked} onClick={begin}>
              {t(selected.entryId ? 'Edit wording' : 'Set wording')}</Button>}
          </div>
          {!selected.editable && <p className="hint">{t('Manage this rule in the project term library.')}</p>}
          {selected.issue === 'variants' && <p className="term-variants">{t('Possible translations')}　<bdi lang={targetLang}>
            {selected.variants.join(' / ')}</bdi></p>}
          {!!selected.missing && <p>{count('{count} segments may use different wording.', selected.missing)}</p>}
          {edit && <form className="term-tools term-editor" onSubmit={save}>
            <label>{t('Preferred wording')}<input data-ui="input" lang={targetLang} value={edit.target}
              maxLength={240} autoFocus required disabled={saving} onChange={e => setEdit({ ...edit, target: e.target.value })} /></label>
            <label>{t('Apply to')}<Select value={edit.scope} disabled={saving || !!selected.entryId}
              onChange={e => setEdit({ ...edit, scope: e.target.value })}>
              <option value="source">{t('This source in this project')}</option>
              <option value="project">{t('This project')}</option>
            </Select></label>
            <Button type="submit" busy={saving} disabled={locked || !edit.target.trim() || !dirty}>{t('Confirm and use')}</Button>
            <Button type="button" variant="quiet" disabled={saving} onClick={() => { setEdit(null); onToggle(false); setFailure(null) }}>{t('Cancel')}</Button>
            {failure && <ErrorBox message={errorMessage(failure)} />}
          </form>}
          {selected.examples.map(example => <div className="term-example" key={example.unitId}>
            <div className="term-tools">
              <Button variant="quiet" disabled={disabled || !!edit} onClick={() => onLocate(example.unitId)}>
                {t('Find segment {number}', { number: number(example.order + 1) })}</Button>
              {example.section && <span className="hint" lang={sourceLang}>{example.section}</span>}
              {example.mismatch && <span className="term-flag">{t('Check wording')}</span>}
            </div>
            <p lang={sourceLang}>{example.source}</p>
            {example.translation && <p lang={targetLang}>{example.translation}</p>}
          </div>)}
        </div>
      </div>}
    </div>}
  </section>
}
