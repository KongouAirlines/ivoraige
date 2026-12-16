import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { api, allPages, query } from './client.mjs'
import { projectPath, projectDocumentPath, projectTaskPath } from './navigation.mjs'
import { Button, Empty, ErrorBox, Icon, SearchInput, Select, Toast, useMediaQuery, useRemote, useSavingGuard } from './ui.jsx'
import { readPreference, writePreference } from './preferences.mjs'
import { refreshDisposition, savedEditIsCurrent } from './editor-state.mjs'
import { computeWordDiff, filterWorkbenchUnits, insertAtSelection, validatePdfPlaceholders } from './workbench-helpers.mjs'

const revisionStatus = (s, t) => (
  <span className={`status revision-${s}`}>
    {{ accepted: t('Accepted'), draft: t('Draft'), superseded: t('Previous version') }[s] || s || '—'}
  </span>
)


const targetFor = language => (language?.toLowerCase().startsWith('zh') ? 'en' : 'zh')

function ArtifactItem({ artifact }) {
  const { t, date: fmt } = useLocale()
  const mode = artifact.contentMode === 'source' ? t('Source content') :
    artifact.contentMode === 'current-translation' ? t('Current translation') :
    artifact.contentMode === 'direct-translation' ? t('Direct result') : t('Accepted translation')
  return (
    <div>
      <a data-ui="text-link" className="artifact" href={`/api/artifacts/${artifact.id}/download`}>
        {mode} · {artifact.format.toUpperCase()} · {fmt(artifact.createdAt)} ↗
      </a>
      {artifact.warnings?.length > 0 && (
        <div className="notice" role="status">
          {artifact.warnings.map((warning, i) => (
            <p key={i}>{warning}</p>
          ))}
        </div>
      )}
    </div>
  )
}

export function ProjectDocument({ location, epoch, interactive, dataDomainRef, capabilities, onWorkspaceDirtyChange, requestedUnit, PdfCoverage, TaskCard }) {
  const { t } = useLocale()
  const { documentId, projectId, directTaskId } = location
  const data = useRemote(async () => {
    const { document } = await api('/documents/' + encodeURIComponent(documentId))
    const key = { projectId, documentId, directTaskId }
    if (document?.id !== documentId || document.projectId !== projectId) return { ...key, document: null }
    if (!directTaskId) return { ...key, document }
    const { task } = await api(projectTaskPath(projectId, directTaskId))
    if (task?.id !== directTaskId || task.docId !== documentId || (task.projectId && task.projectId !== projectId) ||
        task.kind !== 'translate' || task.mode !== 'direct' || typeof task.targetLang !== 'string' ||
        !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(task.targetLang) || task.targetLang === 'auto')
      return { ...key, document, invalidDirectTask: true }
    return { ...key, document, task }
  }, [projectId, documentId, directTaskId, epoch])
  const row = data.value
  const owned = row?.projectId === projectId && row.documentId === documentId && row.directTaskId === directTaskId ? row : null
  if (owned?.document && !owned.invalidDirectTask) return <Workbench docId={documentId} projectId={projectId}
    document={owned.document} epoch={epoch} interactive={interactive}
    dataDomainRef={dataDomainRef} capabilities={capabilities} onWorkspaceDirtyChange={onWorkspaceDirtyChange}
    requestedUnit={requestedUnit} routeTarget={owned.task?.targetLang ?? location.reviewTarget}
    directTaskId={directTaskId} directTaskReady={owned.task?.state === 'succeeded'} PdfCoverage={PdfCoverage} TaskCard={TaskCard} />
  return <main className="page" aria-label={t('Project documents')}>
    <a data-ui="text-link" href={`#${projectPath(projectId)}`}>{t('Back to project')}</a>
    {directTaskId && (owned?.invalidDirectTask || data.error) && <a data-ui="text-link"
      href={`#${projectDocumentPath(projectId, documentId, { review: true, unit: requestedUnit })}`}>{t('Segment review')}</a>}
    {data.error || owned ? <ErrorBox message={data.error?.message ?? t(owned?.invalidDirectTask ? 'This result is not available.' : 'This document is not in this project.')} /> : <p role="status">{t('Loading document…')}</p>}
  </main>
}

export function Workbench({ docId, projectId, document: record, epoch, interactive = true, dataDomainRef, onRead,
  capabilities, onWorkspaceDirtyChange, requestedUnit, routeTarget, directTaskId, directTaskReady, PdfCoverage, TaskCard }) {
  const { t, date: fmt, languageName, lang, number } = useLocale()
  const document = { value: record }
  const preferenceKey = dataDomainRef ? 'ivoraige.review.' + JSON.stringify([dataDomainRef, projectId, docId]) : null
  const [recent] = useState(() => {
    try { return JSON.parse(preferenceKey ? readPreference(preferenceKey) : null) }
    catch { return null }
  })
  const standardTargets = record.format === 'pdf'
    ? (record.language === 'en' ? ['zh-CN', 'zh'] : ['en']) : ['zh-CN', 'zh', 'en']
  const savedTargets = record.savedTargetLanguages ?? []
  const targetChoices = [...new Set([routeTarget, ...savedTargets, ...standardTargets].filter(Boolean))]
  const [targetLang, setTargetLang] = useState(() => routeTarget ?? (targetChoices.includes(recent?.targetLang) ? recent.targetLang :
    savedTargets[0] ?? (targetChoices.includes(targetFor(record.language)) ? targetFor(record.language) : targetChoices[0])))
  const supportsCurrent = capabilities?.features?.includes('current-translation')
  const [exportMode, setExportMode] = useState(supportsCurrent ? 'current-translation' : 'accepted-translation')
  const canExport = capabilities?.operations?.some(op => op.id === 'exportDocument' && op.available) ??
    Boolean(capabilities?.features?.includes('tasks'))
  const validOutputs = record.availableOutputs ?? []
  const [filter, setFilter] = useState('all')
  const [unitSearch, setUnitSearch] = useState('')
  const [selected, setSelected] = useState([])
  const [current, setCurrent] = useState(null)
  const [unitData, setUnitData] = useState(null)
  const [history, setHistory] = useState([])
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState('')
  const actionPending = useRef(false)
  const [error, setError] = useState('')
  const [completedAction, setCompletedAction] = useState('')
  const message = completedAction && ({
    save: t('Draft saved'),
    accept: t('Translation accepted'),
    'save-accept': t('Translation accepted'),
    'batch-accept': t('Selected drafts accepted'),
    'load-direct': t('Direct result loaded into the editor without saving.'),
    export: t('Export task created'),
  }[completedAction] ?? t('Action submitted'))
  const [artifacts, setArtifacts] = useState([])
  const [tasks, setTasks] = useState([])
  const [formats, setFormats] = useState(() => validOutputs.includes('md') ? ['md'] : validOutputs.slice(0, 1))
  const [contextOpen, setContextOpen] = useState(
    typeof recent?.contextOpen === 'boolean' ? recent.contextOpen : !window.matchMedia('(max-width: 1100px)').matches
  )
  const [showDiff, setShowDiff] = useState(false)
  const narrow = useMediaQuery('(max-width: 760px)')
  const unitDrawer = useRef(null)
  const UnitList = narrow ? 'dialog' : 'aside'
  const [actionTick, setActionTick] = useState(0)

  const textareaRef = useRef(null)
  const dirtyRef = useRef(false)
  const loadRef = useRef(0)
  const editVersionRef = useRef(0)
  const viewKey = JSON.stringify([docId, targetLang, current])
  const viewKeyRef = useRef(viewKey)
  viewKeyRef.current = viewKey

  const units = useRemote(
    () => allPages(`/documents/${docId}/units`, { targetLang, filter }),
    [docId, targetLang, filter, epoch, actionTick]
  )

  const refreshSide = useCallback(async () => {
    try {
      const [a, t] = await Promise.all([
        allPages(`/documents/${docId}/artifacts`),
        allPages('/tasks', { docId }),
      ])
      setArtifacts(a)
      setTasks(t)
    } catch (e) {
      setError(e.message)
    }
  }, [docId])

  useEffect(() => {
    refreshSide()
  }, [refreshSide, epoch])

  const consumedUnitLink = useRef(undefined)
  useEffect(() => {
    const listed = units.value || []
    if (units.loading || units.error || dirtyRef.current && current) return
    const explicit = requestedUnit !== consumedUnitLink.current ? requestedUnit : null
    consumedUnitLink.current = requestedUnit
    const next = listed.find(u => u.id === explicit)?.id ||
      listed.find(u => u.id === current)?.id || listed.find(u => u.id === recent?.unitId)?.id || listed[0]?.id || null
    if (next === current) return
    viewKeyRef.current = JSON.stringify([docId, targetLang, next])
    setUnitData(null)
    setHistory([])
    setCurrent(next)
  }, [units.value, units.loading, units.error, requestedUnit, docId, targetLang])

  useEffect(() => {
    if (preferenceKey && current && units.value?.some(unit => unit.id === current) && !units.loading)
      writePreference(preferenceKey, JSON.stringify({ unitId: current, targetLang, contextOpen }))
  }, [preferenceKey, current, targetLang, contextOpen, units.value, units.loading])

  const loadCurrent = useCallback(async () => {
    if (!current) return
    const view = JSON.stringify([docId, targetLang, current])
    if (view !== viewKeyRef.current) return
    const request = ++loadRef.current
    try {
      const [detail, revisions] = await Promise.all([
        api(`/units/${current}${query({ targetLang })}`),
        allPages(`/units/${current}/revisions`, { targetLang }),
      ])
      const disposition = refreshDisposition(
        request,
        loadRef.current,
        view,
        viewKeyRef.current,
        dirtyRef.current
      )
      if (!disposition.apply) return
      setHistory(revisions)
      if (disposition.replaceEditor) {
        setUnitData(detail)
        setText(detail.draft?.text ?? detail.accepted?.text ?? '')
      }
    } catch (e) {
      if (request === loadRef.current && view === viewKeyRef.current) setError(e.message)
    }
  }, [docId, current, targetLang])

  useEffect(() => {
    loadCurrent()
  }, [loadCurrent, epoch])

  const choose = id => {
    if (id !== current && dirtyRef.current && !confirm(t('Switch segments and discard unsaved edits?'))) return
    if (unitDrawer.current?.open) unitDrawer.current.close()
    if (id === current) return
    dirtyRef.current = false
    loadRef.current++
    viewKeyRef.current = JSON.stringify([docId, targetLang, id])
    setDirty(false)
    setUnitData(null)
    setCurrent(id)
  }

  const act = async (name, fn, { refreshSideData = false, refreshEditor = true } = {}) => {
    if (actionPending.current) return
    actionPending.current = true
    setBusy(name)
    setError('')
    setCompletedAction('')
    try {
      const result = await fn()
      if (refreshEditor) {
        await loadCurrent()
        setActionTick(x => x + 1)
      }
      if (name === 'load-direct' && result === false) return
      if (refreshSideData) await refreshSide()
      setCompletedAction(name)
      return result
    } catch (e) {
      if (name === 'save-accept' || name === 'batch-accept') {
        await loadCurrent()
        setActionTick(x => x + 1)
      }
      setError(
        e.code === 'CONFLICT' ? t('{message} Reload the latest version.', { message: e.message }) : e.message
      )
    } finally {
      actionPending.current = false
      setBusy('')
    }
  }

  const captureEdit = () => ({ view: viewKey, version: editVersionRef.current })
  const editIsCurrent = edit =>
    savedEditIsCurrent(edit.view, viewKeyRef.current, edit.version, editVersionRef.current)

  const saveDraft = async edit => {
    const { revision } = await api(`/units/${current}`, {
      method: 'PATCH',
      body: { targetLang, text, baseRevisionId: unitData.draft?.id ?? unitData.accepted?.id ?? null },
    })
    if (edit.view === viewKeyRef.current) {
      loadRef.current++
      setUnitData(prev => prev && { ...prev, draft: revision })
      if (editIsCurrent(edit)) {
        dirtyRef.current = false
        setDirty(false)
      }
    }
    return revision
  }

  const currentUnit = unitData?.unit
  const writing = ['save', 'save-accept', 'accept'].includes(busy)
  useSavingGuard(writing || busy === 'batch-accept')
  const canSave = currentUnit?.translatable && dirty && !!text.trim()
  const save = () => canSave && act('save', () => saveDraft(captureEdit()))

  const useDirectSuggestion = () => {
    if (!directTaskReady || !currentUnit?.translatable) return
    if (dirtyRef.current && !window.confirm(t('Replace the unsaved edit with the direct result?'))) return
    const edit = captureEdit()
    void act('load-direct', async () => {
      const { directSuggestion } = await api(`/units/${encodeURIComponent(current)}${query({
        targetLang, docId, projectId, translationTaskId: directTaskId,
      })}`)
      if (directSuggestion?.translationTaskId !== directTaskId || typeof directSuggestion.text !== 'string')
        throw new Error(t('No direct draft is available for this segment.'))
      if (!editIsCurrent(edit)) return false
      const changed = directSuggestion.text !== (unitData?.draft?.text ?? unitData?.accepted?.text ?? '')
      loadRef.current++
      setText(directSuggestion.text)
      dirtyRef.current = changed
      editVersionRef.current++
      setDirty(changed)
    }, { refreshEditor: false })
  }

  const acceptRevision = id => api(`/revisions/${id}/accept`, {
    method: 'POST',
    body: { expectedAcceptedRevisionId: unitData?.accepted?.id ?? null },
  })
  const accept = (id = unitData?.draft?.id) => act('accept', () => acceptRevision(id))

  const unaccept = () =>
    act('unaccept', () =>
      api(`/units/${current}/unaccept`, {
        method: 'POST',
        body: { targetLang, expectedAcceptedRevisionId: unitData?.accepted?.id ?? null },
      })
    )

  const translate = scope => {
    if (supportsCurrent && dirtyRef.current) return
    return act(
      'translate',
      () =>
        api(`/documents/${docId}/translate`, {
          method: 'POST',
          body: {
            targetLang,
            mode: 'careful',
            ...(scope === 'one'
              ? { unitIds: [current] }
              : scope === 'selected'
                ? { unitIds: selected }
                : {}),
          },
        }),
      { refreshSideData: true }
    )
  }

  const exportNow = () =>
    act(
      'export',
      () =>
        api(`/documents/${docId}/export`, {
          method: 'POST',
          body: { contentMode: exportMode, ...(exportMode === 'source' ? {} : { targetLang }),
            outputs: formats.filter(format => validOutputs.includes(format)).map(format => ({ format })) },
        }),
      { refreshSideData: true }
    )

  const visible = useMemo(
    () => filterWorkbenchUnits(units.value || [], { filter: 'all', query: unitSearch }),
    [units.value, unitSearch]
  )

  const index = visible.findIndex(u => u.id === current)

  const saveAndAccept = async () => {
    if (!currentUnit?.translatable || !text.trim() || placeholderCheck?.valid === false) return
    if (!dirty && !unitData.draft) return
    const edit = captureEdit()
    const result = await act('save-accept', async () => {
      const revision = dirty ? await saveDraft(edit) : unitData.draft
      const accepted = await acceptRevision(revision.id)
      if (edit.view === viewKeyRef.current) {
        loadRef.current++
        setUnitData(prev => prev && { ...prev, draft: null, accepted: revision })
      }
      return accepted
    })
    if (result && editIsCurrent(edit) && visible[index + 1]) choose(visible[index + 1].id)
  }

  const selectedDraftUnits = useMemo(
    () => (units.value || []).filter(u => selected.includes(u.id) && u.draftRevisionId),
    [units.value, selected]
  )

  const batchAcceptSelected = () =>
    act('batch-accept', async () => {
      let count = 0
      for (const u of selectedDraftUnits) {
        try {
          await api(`/revisions/${u.draftRevisionId}/accept`, {
            method: 'POST',
            body: { expectedAcceptedRevisionId: u.acceptedRevisionId ?? null },
          })
        } catch (error) {
          throw new Error(t('Accepted {count}. Could not accept segment {segment}. {message}', { count, segment: u.order + 1, message: error.message }), { cause: error })
        }
        // This acceptance is our own confirmed write, not an external refresh.
        // Keep dirty text intact, but advance its accepted baseline before a
        // later save-and-accept uses optimistic concurrency checks.
        if (JSON.stringify([docId, targetLang, u.id]) === viewKeyRef.current) {
          loadRef.current++
          setUnitData(prev => prev?.draft?.id === u.draftRevisionId
            ? { ...prev, draft: null, accepted: { ...prev.draft, status: 'accepted' } }
            : prev)
        }
        count++
        setSelected(prev => prev.filter(id => id !== u.id))
      }
    })

  const visibleTranslatableIds = useMemo(
    () => visible.filter(u => u.translatable).map(u => u.id),
    [visible]
  )

  const allVisibleSelected =
    visibleTranslatableIds.length > 0 &&
    visibleTranslatableIds.every(id => selected.includes(id))

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const removeSet = new Set(visibleTranslatableIds)
      setSelected(prev => prev.filter(id => !removeSet.has(id)))
    } else {
      setSelected(prev => [...new Set([...prev, ...visibleTranslatableIds])])
    }
  }

  const placeholderCheck = useMemo(() => {
    if (!currentUnit) return null
    const check = validatePdfPlaceholders(currentUnit.sourceText, text, t)
    return check.required.length ? check : null
  }, [currentUnit?.sourceText, text, t])

  const insertPlaceholderToken = token => {
    const el = textareaRef.current
    const start = el ? el.selectionStart : text.length
    const end = el ? el.selectionEnd : text.length
    const { text: nextText, cursor } = insertAtSelection(text, start, end, token)
    dirtyRef.current = true
    editVersionRef.current++
    setText(nextText)
    setDirty(true)
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus()
        textareaRef.current.setSelectionRange(cursor, cursor)
      }
    })
  }

  useLayoutEffect(() => {
    if (!interactive) return undefined
    const onKey = e => {
      if (e.isComposing || e.keyCode === 229 || unitDrawer.current?.open) return
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (index === -1) return
        const nextIndex = e.key === 'ArrowDown' ? index + 1 : index - 1
        if (visible[nextIndex]) {
          e.preventDefault()
          choose(visible[nextIndex].id)
        }
        return
      }
      if (!(e.ctrlKey || e.metaKey) || !current) return
      if (e.key === 'Enter') {
        e.preventDefault()
        if (e.shiftKey || (unitData?.draft && !dirty)) {
          saveAndAccept()
        } else if (dirty) {
          save()
        }
      } else if (e.key.toLowerCase() === 's') {
        if (dirty && text.trim()) {
          e.preventDefault()
          save()
        }
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault()
        translate('one')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [interactive, current, unitData, dirty, text, index, visible, t])

  useLayoutEffect(() => {
    onWorkspaceDirtyChange?.(dirty)
    return () => onWorkspaceDirtyChange?.(false)
  }, [dirty, onWorkspaceDirtyChange])

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <a data-ui="quiet" href={`#${projectPath(projectId)}`}>
            <Icon name="back" />{t('Back to project')}
          </a>
          {onRead ? <Button variant="quiet" disabled={!!busy}
            onClick={() => { if (!dirty || confirm(t('Discard unsaved text and leave?'))) onRead(targetLang, current) }}>
            {t('Back to full text')}
          </Button> : <a data-ui="text-link" href={`#${projectDocumentPath(projectId, docId, { taskId: directTaskId })}`}>
            {supportsCurrent ? t('Back to full text') : t('Direct translation')}</a>}
          <h1 lang={record.language}>{document.value?.title || t('Workbench')}</h1>
          <span className="muted">
            {document.value?.format?.toUpperCase()} · {t('{count} units', { count: document.value?.unitCount ?? '—' })}
          </span>
        </div>
        <div className="row">
          <label className="inline-label">
            {t('Target language')}{' '}
            <Select
              value={targetLang}
              onChange={e => {
                if (dirty && !confirm(t('Switch languages and discard unsaved edits?'))) return
                dirtyRef.current = false
                loadRef.current++
                viewKeyRef.current = JSON.stringify([docId, e.target.value, current])
                setDirty(false)
                setSelected([])
                setTargetLang(e.target.value)
                setUnitData(null)
              }}
            >
              {targetChoices.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
            </Select>
          </label>
          {!supportsCurrent && <Button variant="secondary" busy={!!busy} onClick={() => translate('all')}>
            {t('Draft entire document')}
          </Button>}
        </div>
      </div>

      {PdfCoverage && document.value?.format === 'pdf' && (
        <PdfCoverage
          coverage={document.value.sourceCoverage}
          warnings={document.value.warnings}
        />
      )}

      <div className="workbench-toolbar">
        <div className="row">
          {narrow && <button data-ui="secondary" aria-haspopup="dialog" onClick={() => unitDrawer.current?.showModal()}>
            <Icon name="list" />{t('Segments')}
          </button>}
          <span>{t('{count} units', { count: number(visible.length) })}</span>
          {visibleTranslatableIds.length > 0 && (
            <button
              type="button"
              data-ui="quiet"
              onClick={toggleSelectAllVisible}
            >
              {allVisibleSelected ? t('Clear selection') : t('Select all')}
            </button>
          )}
        </div>
        <div className="row">
          <span>{t('{count} selected', { count: number(selected.length) })}</span>
          <Button
            variant="quiet"
            disabled={!selected.length || !!busy || supportsCurrent && dirty}
            onClick={() => translate('selected')}
          >
            {t('Translate selection')}
          </Button>
          {selectedDraftUnits.length > 0 && (
            <Button
              variant="secondary"
              disabled={!!busy}
              onClick={batchAcceptSelected}
            >
              {t('Accept selected drafts ({count})', { count: number(selectedDraftUnits.length) })}
            </Button>
          )}
        </div>
      </div>

      <ErrorBox message={error} />
      {message && <Toast>{message}</Toast>}

      <div className={`workbench-grid ${contextOpen ? '' : 'context-hidden'}`}>
        <UnitList className="unit-list" aria-label={t('Segments')} ref={unitDrawer} data-ui={narrow ? 'drawer' : undefined}
          onClick={narrow ? e => { if (e.target === e.currentTarget) e.currentTarget.close() } : undefined}>
          <div className="unit-list-head">
            <strong>{t('Segments')}</strong>
            <Select
              value={filter}
              onChange={e => setFilter(e.target.value)}
              aria-label={t('Filter segments')}
            >
              <option value="all">{t('All')}</option>
              <option value="untranslated">{t('Untranslated')}</option>
              <option value="draft">{t('Draft')}</option>
              <option value="accepted">{t('Accepted')}</option>
            </Select>
            {narrow && <button data-ui="icon" aria-label={t('Close segment list')} onClick={() => unitDrawer.current.close()}><Icon name="close" /></button>}
          </div>
          <div className="unit-search-box">
            <SearchInput
              aria-label={t('Search segments')}
              aria-describedby="unit-search-syntax"
              value={unitSearch}
              onChange={e => setUnitSearch(e.target.value)}
              placeholder={t('Find a segment')}
            />
            <small id="unit-search-syntax">{document.value?.format === 'pdf' ? t('Source text, #number, p:page') : t('Source text, #number')}</small>
          </div>
          <div className="unit-scroll">
            {visible.map(u => (
              <div key={u.id} className="unit-item">
                <label className="option"><input data-ui="checkbox"
                  type="checkbox"
                  disabled={!u.translatable}
                  checked={selected.includes(u.id)}
                  onChange={e =>
                    setSelected(
                      e.target.checked
                        ? [...selected, u.id]
                        : selected.filter(id => id !== u.id)
                    )
                  }
                  aria-label={t('Select segment {number}', { number: u.order + 1 })}
                /></label>
                <button data-ui="paragraph" className={current === u.id ? 'selected' : undefined}
                  aria-current={current === u.id ? 'location' : undefined} title={u.sourceText} onClick={() => choose(u.id)}>
                  <span className="unit-number">{String(u.order + 1).padStart(2, '0')}</span>
                  <span className="unit-snippet" lang={document.value?.language || ''}>{u.sourceText.slice(0, 110)}</span>
                  <span className="unit-state">
                    <Icon name={u.draftRevisionId ? 'edit' : u.acceptedRevisionId ? 'check' : u.translatable ? 'circle' : 'doc'} />
                    <span className="sr">{u.draftRevisionId ? t('Draft awaiting acceptance') : u.acceptedRevisionId ? t('Accepted') : u.translatable ? t('Untranslated') : t('Original kept')}</span>
                  </span>
                </button>
              </div>
            ))}
          </div>
        </UnitList>

        <main className="editor-panel">
          {currentUnit ? (
            <>
              <div className="editor-meta">
                <button data-ui="anchor" aria-current="location" aria-label={t('Segment {number}, focus translation', { number: currentUnit.order + 1 })}
                  onClick={() => textareaRef.current?.focus()} disabled={!currentUnit.translatable || !!busy}>
                  {String(currentUnit.order + 1).padStart(2, '0')}
                </button>
                <span>{t('of {count}', { count: document.value?.unitCount })}</span>
                <span>{currentUnit.kind}</span>
                {currentUnit.locator?.page != null && (
                  <span>{t('Page {number}', { number: currentUnit.locator.page })}</span>
                )}
              </div>

              <div className="bilingual-row">
                <div className="editor-section">
                  <div className="section-label">
                    {t('Source')} {lang !== 'en' && <span lang="en">SOURCE</span>}
                  </div>
                  <div className="source-text" lang={document.value?.language || ''}>{currentUnit.sourceText}</div>
                </div>

                <div className="editor-section">
                  <div className="section-label">
                    {t('Translation')} {lang !== 'en' && <span lang="en">TRANSLATION</span>}
                  </div>

                  {placeholderCheck && (
                    <div className="placeholder-toolbar" aria-label={t('PDF placeholder tools')}>
                      <div className="placeholder-toolbar-head">
                        <span
                          className={`placeholder-status ${placeholderCheck.valid ? 'ok' : 'warn'}`}
                        >
                          {placeholderCheck.valid
                            ? `✓ ${placeholderCheck.message}`
                            : `⚠ ${placeholderCheck.message}`}
                        </span>
                        {!placeholderCheck.valid && placeholderCheck.missing.length > 0 && (
                          <button
                            type="button"
                            data-ui="quiet"
                            onClick={() =>
                              insertPlaceholderToken(placeholderCheck.missing.join(''))
                            }
                          >
                            {t('Insert missing tags')}
                          </button>
                        )}
                      </div>
                      <div className="placeholder-chips">
                        <span className="muted small">{t('Insert a tag')}</span>
                        {placeholderCheck.required.map((token, idx) => (
                          <button data-ui="secondary"
                            key={`${token}-${idx}`}
                            type="button"
                            className={`placeholder-chip ${placeholderCheck.missing.includes(token) ? 'missing' : ''}`}
                            onClick={() => insertPlaceholderToken(token)}
                            title={t('Insert {token} at the cursor', { token })}
                          >
                            {token}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <textarea
                    data-ui="editor"
                    ref={textareaRef}
                    value={text}
                    onChange={e => {
                      dirtyRef.current = true
                      editVersionRef.current++
                      setText(e.target.value)
                      setDirty(true)
                    }}
                    placeholder={t('The translation will appear here. You can also type it directly…')}
                    lang={targetLang}
                    aria-label={t('Translation editor')}
                    disabled={!currentUnit.translatable || !!busy}
                  />
                </div>
              </div>

              <div className="editor-actions">
                <span data-ui="save-status" role="status">
                  <Icon name={writing ? 'history' : dirty || unitData?.draft ? 'edit' : unitData?.accepted ? 'check' : 'doc'} />
                  {writing ? (busy === 'accept' ? t('Accepting…') : t('Saving…')) : dirty
                    ? t('Not saved yet')
                    : unitData?.draft
                      ? t('Draft awaiting acceptance')
                      : unitData?.accepted
                        ? t('Accepted')
                        : t('No translation yet')}
                </span>
                <div className="row">
                  <Button
                    variant="quiet"
                    busy={!!busy}
                    onClick={() => translate('one')}
                    disabled={!currentUnit.translatable || supportsCurrent && dirty}
                  >
                    {t('Translate segment')}
                  </Button>
                  {directTaskReady && routeTarget === targetLang && <Button variant="secondary"
                    busy={!!busy} disabled={!currentUnit.translatable} onClick={useDirectSuggestion}>
                    {t('Use direct result in editor')}
                  </Button>}
                  <Button
                    variant="secondary"
                    busy={!!busy}
                    onClick={save}
                    disabled={!canSave}
                  >
                    {t('Save draft')}
                  </Button>
                  {!dirty && unitData?.draft && <Button variant="secondary" busy={!!busy} onClick={() => accept()}>
                    {t('Accept translation')}
                  </Button>}
                  <Button variant="primary-key" busy={!!busy} onClick={saveAndAccept}
                    aria-keyshortcuts={dirty ? 'Control+Shift+Enter Meta+Shift+Enter' : 'Control+Enter Meta+Enter'}
                    disabled={!currentUnit.translatable || !text.trim() || (!dirty && !unitData?.draft) || placeholderCheck?.valid === false}>
                    {dirty ? t('Save and accept') : t('Accept and continue')}
                    <kbd className="key" aria-hidden="true">{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}{dirty ? ' ⇧' : ''} ↵</kbd>
                  </Button>
                </div>
              </div>

              <div className="shortcut-hint-bar">
                <span>{t('⌘/Ctrl+Enter Save or accept · ⌘/Ctrl+⇧+Enter Save and accept')}</span>
                <span>{t('⌘/Ctrl+S Save only · ⌘/Ctrl+R Retranslate · Alt+↑/↓ Switch segments')}</span>
              </div>

              <div className="history">
                <div className="row spread">
                  <div>
                    {lang !== 'en' && <span className="eyebrow" lang="en">REVISION HISTORY</span>}
                    <h3>{t('Revision history')}</h3>
                  </div>
                  <div className="row">
                    {history.length > 0 && (
                      <button
                        type="button"
                        data-ui="quiet"
                        onClick={() => setShowDiff(v => !v)}
                      >
                        {showDiff ? t('Hide changes') : t('Compare changes')}
                      </button>
                    )}
                    {unitData?.accepted && (
                      <Button variant="quiet" busy={!!busy} onClick={unaccept}>
                        {t('Revoke acceptance')}
                      </Button>
                    )}
                  </div>
                </div>
                {history.length ? (
                  <div className="history-list">
                    {[...history].reverse().map(r => {
                      const diffBase =
                        unitData?.accepted && unitData.accepted.id !== r.id
                          ? unitData.accepted.text
                          : currentUnit?.sourceText || ''
                      const diffSegments = showDiff
                        ? computeWordDiff(diffBase, r.text)
                        : null
                      return (
                        <div className="revision" key={r.id}>
                          <div className="row spread">
                            <span>
                              <b>
                                {r.origin === 'machine'
                                  ? t('Machine')
                                  : r.origin === 'human'
                                    ? t('Human')
                                    : t('Imported')}
                              </b>{' '}
                              · {revisionStatus(r.status, t)}
                            </span>
                            <span className="muted">{fmt(r.createdAt)}</span>
                          </div>
                          {showDiff && diffSegments ? (
                            <div className="diff-view">
                              {diffSegments.map((seg, idx) =>
                                seg.type === 'same' ? (
                                  <span key={idx}>{seg.text}</span>
                                ) : (
                                  <span
                                    key={idx}
                                    className={seg.type === 'add' ? 'diff-add' : 'diff-del'}
                                  >
                                    {seg.text}
                                  </span>
                                )
                              )}
                            </div>
                          ) : (
                            <p lang={targetLang}>{r.text}</p>
                          )}
                          <div className="row">
                            <button
                              data-ui="text-link"
                              onClick={() => {
                                dirtyRef.current = true
                                editVersionRef.current++
                                setText(r.text)
                                setDirty(true)
                              }}
                            >
                              {t('Load into editor')}
                            </button>
                            {r.status !== 'accepted' && (
                              <button
                                data-ui="text-link"
                                disabled={!!busy}
                                onClick={() => accept(r.id)}
                              >
                                {t('Accept this version')}
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="muted">{t('Save a draft or translate a segment to start its revision history.')}</p>
                )}
              </div>
            </>
          ) : (
            <Empty
              title={t('Select a segment')}
              detail={t('Choose a segment from the list to translate or review it.')}
            />
          )}
        </main>

        {contextOpen && (
          <aside className="context-panel">
            <div className="row spread">
              <strong>{t('Context and output')}</strong>
              <button
                data-ui="icon"
                onClick={() => setContextOpen(false)}
                aria-label={t('Hide context and output')}
              >
                <Icon name="close" />
              </button>
            </div>
            <div className="context-block">
              {lang !== 'en' && <span className="eyebrow" lang="en">POSITION</span>}
              <h4>{t('Source position')}</h4>
              <p>
                {t('Segment #{number}', { number: currentUnit ? currentUnit.order + 1 : '—' })} ·{' '}
                {currentUnit?.kind || '—'}
              </p>
              {currentUnit?.locator?.page != null && (
                <p>{t('Page {number}', { number: currentUnit.locator.page })}</p>
              )}
              {currentUnit?.locator?.bbox && (
                <p>{t('Bounds {box}', { box: JSON.stringify(currentUnit.locator.bbox) })}</p>
              )}
              {currentUnit?.locator && (
                <details>
                  <summary>{t('Full source details')}</summary>
                  <pre>{JSON.stringify(currentUnit.locator, null, 2)}</pre>
                </details>
              )}
            </div>
            <div className="context-block context-neighbors">
              {lang !== 'en' && <span className="eyebrow" lang="en">NEIGHBORS</span>}
              <h4>{t('Surrounding text')}</h4>
              <p lang={document.value?.language || ''}>{visible[index - 1]?.sourceText?.slice(0, 120) || '—'}</p>
              <div className="hairline" />
              <p lang={document.value?.language || ''}>{visible[index + 1]?.sourceText?.slice(0, 120) || '—'}</p>
            </div>
            <div className="context-block">
              {lang !== 'en' && <span className="eyebrow" lang="en">EXPORT</span>}
              <h4>{t('Export frozen document')}</h4>
              {canExport ? <>
              <label className="inline-label">{t('Export content')}{' '}
                <Select value={exportMode} disabled={!!busy} onChange={event => setExportMode(event.target.value)}>
                  {supportsCurrent && <option value="current-translation">{t('Current translation')}</option>}
                  <option value="accepted-translation">{t('Accepted translation')}</option>
                  <option value="source">{t('Source content')}</option>
                </Select>
              </label>
              <p className="hint">{exportMode === 'source' ? t('Only the source is exported. No translation or acceptance is needed.') :
                exportMode === 'current-translation' ? t('Export the saved text, including unreviewed translations and your edits.') :
                t('Only accepted revisions for the selected language are exported. Save and accept any missing segments first.')}</p>
              <div className="check-list">
                {validOutputs.map(f => (
                    <label className="option" key={f}>
                      <input data-ui="checkbox"
                        type="checkbox"
                        checked={formats.includes(f)}
                        onChange={e =>
                          setFormats(
                            e.target.checked
                              ? [...formats, f]
                              : formats.filter(x => x !== f)
                          )
                        }
                      />
                      {f.toUpperCase()}
                    </label>
                  ))}
              </div>
              <Button
                className="full"
                busy={!!busy}
                disabled={dirty && exportMode === 'current-translation' || !formats.some(format => validOutputs.includes(format))}
                onClick={exportNow}
              >
                {t('Create snapshot and export')}
              </Button>
              <p className="hint">{t('All selected formats share one snapshot.')}</p>
              </> : <p className="hint">{t('Export is unavailable in this installation.')}</p>}
            </div>
            <div className="context-block">
              {lang !== 'en' && <span className="eyebrow" lang="en">ARTIFACTS</span>}
              <h4>{t('Generated files')}</h4>
              {artifacts.length ? (
                artifacts
                  .slice()
                  .reverse()
                  .map(a => <ArtifactItem key={a.id} artifact={a} />)
              ) : (
                <p className="muted">{t('No files yet')}</p>
              )}
            </div>
            {tasks
              .filter(t => ['queued', 'running', 'paused', 'failed'].includes(t.state))
              .slice(-2)
              .map(t => (
                <TaskCard key={t.id} task={t} projectId={document.value?.projectId} refresh={refreshSide} />
              ))}
          </aside>
        )}
      </div>
      {!contextOpen && (
        <button data-ui="secondary" className="context-toggle" onClick={() => setContextOpen(true)}>
          {t('Show context and output →')}
        </button>
      )}
    </div>
  )
}
