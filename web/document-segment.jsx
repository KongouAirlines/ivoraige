import React, { useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { api } from './client.mjs'
import { Button, ErrorBox, Icon, useSavingGuard } from './ui.jsx'
import { DocumentTable } from './document-table.jsx'
import { validatePdfPlaceholders } from './workbench-helpers.mjs'

function InlineEditor({ row, targetLang, pdf, onClose, onWorkspaceDirtyChange }) {
  const { t, number } = useLocale()
  // The list may refresh while the user types. Keep the revision they actually
  // started from, even if another window has just saved a different revision.
  const [base, setBase] = useState(() => ({
    id: row.decision.revisionId ?? null,
    text: row.decision.type === 'revision' ? row.text : '',
  }))
  const [text, setText] = useState(base.text)
  const [saving, setSaving] = useState(false)
  useSavingGuard(saving)
  const [error, setError] = useState(null)
  const input = useRef(null)
  const pending = useRef(false)
  const changed = text !== base.text
  const check = pdf && validatePdfPlaceholders(row.unit.sourceText, text, t)
  const canSave = !!text.trim() && (changed || row.outdated) && !saving && check?.valid !== false
  const conflict = error?.code === 'CONFLICT' && error.details?.latestRevision

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  useLayoutEffect(() => {
    if (!changed) return
    onWorkspaceDirtyChange?.(true)
    const warn = event => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => { onWorkspaceDirtyChange?.(false); window.removeEventListener('beforeunload', warn) }
  }, [changed, onWorkspaceDirtyChange])

  function cancel() {
    if (!pending.current && (!changed || window.confirm(t('Discard the unsaved translation edits?')))) onClose()
  }
  async function save() {
    if (!canSave || conflict || pending.current) return
    pending.current = true
    setSaving(true)
    setError(null)
    try {
      const { revision } = await api('/units/' + encodeURIComponent(row.unit.id), {
        method: 'PATCH', body: { targetLang, text, baseRevisionId: base.id },
      })
      onClose(revision)
    } catch (e) { setError(e) }
    finally { pending.current = false; setSaving(false) }
  }

  return <div className="draft-inline-editor">
    <textarea ref={input} data-ui="editor" lang={targetLang} disabled={saving}
      aria-label={t('Edit translation of segment {number}', { number: number(row.unit.order + 1) })}
      rows={Math.max(3, Math.min(14, text.split('\n').length + Math.floor(text.length / 32) + 1))}
      value={text} onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') { event.preventDefault(); cancel() }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() }
      }} />
    {check?.message && <p className="hint">{check.message}</p>}
    {conflict ? <div className="notice" role="alert">
      <p>{t('This segment changed elsewhere. Your edit is still here. Compare it with the saved text below.')}</p>
      <p lang={targetLang} className="draft-conflict-text">{conflict.text}</p>
      <Button variant="secondary" onClick={() => {
        setBase({ id: conflict.id, text: conflict.text })
        setError(null)
        input.current?.focus()
      }}>{t('Keep editing on the newer revision')}</Button>
    </div> : <ErrorBox message={error?.message} />}
    <div className="draft-inline-actions">
      <Button disabled={!canSave || !!conflict} onClick={save}>{saving ? t('Saving…') : t('Save')}</Button>
      <Button variant="quiet" disabled={saving} onClick={cancel}>{t('Cancel')}</Button>
      {changed && <span className="hint">{t('Not saved yet')}</span>}
    </div>
  </div>
}

export function DocumentSegment({ row, sourceLang, targetLang, pdf, editing, canEdit, table,
  onEdit, onClose, onReview, onWorkspaceDirtyChange }) {
  const { t, number } = useLocale()
  const { unit, decision, text, readableText, outdated } = row
  const n = number(unit.order + 1)
  const isEditing = editing === unit.id
  const trigger = useRef(null)
  const restore = useRef(false)
  useLayoutEffect(() => {
    if (restore.current && !isEditing) { restore.current = false; trigger.current?.focus({ preventScroll: true }) }
  }, [isEditing])
  const missing = decision.type === 'missing'
  const source = decision.type === 'keepOriginal'
  const content = missing ? t('Add a translation') : readableText ?? text
  const mark = outdated ? t('Context changed') : missing ? t('Untranslated') : source ?
    decision.reason === 'not-needed' ? t('No translation needed') : t('Original kept') :
    decision.status === 'accepted' ? t('Accepted') : row.origin === 'human' ? t('Edited') :
      row.origin === 'imported' ? t('Imported') : t('Machine translation')
  return <div className={table ? 'draft-target draft-table' : 'draft-target'}>
    <div className="draft-row-tools">
      <span>{t('Segment {number}', { number: n })} · {mark}
        {unit.locator?.part === 'label' && <> · {t('Figure label on page {page}', { page: number(unit.locator.pageIndex + 1) })}</>}
        {unit.locator?.nextPage && <> · {t('Sentence across pages {first}–{last}', {
          first: number(unit.locator.pageIndex + 1), last: number(unit.locator.nextPage.pageIndex + 1),
        })}</>}
        {table && <> · {!table.continuations.length ? t('Table on page {page}', { page: number(table.pageIndex + 1) }) :
          t('Table on pages {first}–{last}', {
          first: number(table.pageIndex + 1), last: number(table.continuations.at(-1).pageIndex + 1),
        })}</>}</span>
      {table && canEdit && unit.translatable &&
        <button data-ui="quiet" type="button" ref={trigger} onClick={() => onEdit(unit.id)} disabled={!!editing}
          aria-label={t('Edit translation of segment {number}', { number: n })}>{t('Edit translation')}</button>}
      {unit.translatable && !editing && <Button variant="quiet" onClick={() => onReview(unit.id)}
        aria-label={t('Review segment {number}', { number: n })}>{t('Review')}</Button>}
    </div>
    {isEditing ? <InlineEditor row={row} targetLang={targetLang} pdf={pdf}
      onClose={revision => { restore.current = true; onClose(revision) }}
      onWorkspaceDirtyChange={onWorkspaceDirtyChange} /> : table ?
        <DocumentTable table={table} sourceLang={sourceLang} targetLang={targetLang} /> :
      canEdit && unit.translatable ?
        <button type="button" data-ui="quiet" className={'draft-text' + (missing ? ' is-empty' : '')}
          aria-label={t('Segment {number} translation', { number: n })} disabled={!!editing}
          title={t('Edit translation of segment {number}', { number: n })}
          ref={trigger} onClick={() => onEdit(unit.id)}>
          <span lang={missing ? undefined : source ? sourceLang : targetLang}>{content}</span>
          <Icon name="edit" />
        </button> : <p lang={source ? sourceLang : targetLang} className="draft-text">{content}</p>}
  </div>
}
