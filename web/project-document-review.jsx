import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { api, allPages, query } from './client.mjs'
import { projectPath, projectDocumentPath } from './navigation.mjs'
import { Button, Empty, ErrorBox, Icon, SearchInput, Select, Toast, useMediaQuery, useRemote } from './ui.jsx'
import { readPreference, writePreference } from './preferences.mjs'
import { refreshDisposition, savedEditIsCurrent } from './editor-state.mjs'
import { computeWordDiff, filterWorkbenchUnits, insertAtSelection, validatePdfPlaceholders } from './workbench-helpers.mjs'

const revisionStatus = s => (
  <span className={`status revision-${s}`}>
    {{ accepted: '已接受', draft: '草稿', superseded: '历史版本' }[s] || s || '—'}
  </span>
)


const targetFor = language => (language?.toLowerCase().startsWith('zh') ? 'en' : 'zh')

function ArtifactItem({ artifact }) {
  const { t, date: fmt } = useLocale()
  const mode = artifact.contentMode === 'source' ? t('Source content') :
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
    if (document?.projectId !== projectId) return { ...key, document: null }
    if (!directTaskId) return { ...key, document }
    const { task } = await api(`/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(directTaskId)}`)
    if (task?.id !== directTaskId || task.docId !== documentId || task.kind !== 'translate' || task.mode !== 'direct' ||
        !task.targetLang || task.targetLang === 'auto')
      return { ...key, document, invalidDirectTask: true }
    return { ...key, document, task }
  }, [projectId, documentId, directTaskId, epoch])
  const row = data.value
  const owned = row?.projectId === projectId && row.documentId === documentId && row.directTaskId === directTaskId ? row : null
  if (owned?.document && !owned.invalidDirectTask) return <Workbench docId={documentId} projectId={projectId}
    document={owned.document} epoch={epoch} interactive={interactive}
    dataDomainRef={dataDomainRef} capabilities={capabilities} onWorkspaceDirtyChange={onWorkspaceDirtyChange}
    requestedUnit={requestedUnit} routeTarget={owned.task?.targetLang}
    directTaskId={directTaskId} directTaskReady={owned.task?.state === 'succeeded'} PdfCoverage={PdfCoverage} TaskCard={TaskCard} />
  return <main className="page" aria-label={t('Project documents')}>
    <a data-ui="text-link" href={`#${projectPath(projectId)}`}>{t('Back to project')}</a>
    {data.error || owned ? <ErrorBox message={data.error?.message ?? t(owned?.invalidDirectTask ? 'This result is not available.' : 'This document is not in this project.')} /> : <p role="status">{t('Loading document…')}</p>}
  </main>
}

function Workbench({ docId, projectId, document: record, epoch, interactive = true, dataDomainRef,
  capabilities, onWorkspaceDirtyChange, requestedUnit, routeTarget, directTaskId, directTaskReady, PdfCoverage, TaskCard }) {
  const { t, date: fmt, languageName } = useLocale()
  const document = { value: record }
  const preferenceKey = dataDomainRef ? 'ivoraige.review.' + JSON.stringify([dataDomainRef, projectId, docId]) : null
  const [recent] = useState(() => {
    try { return JSON.parse(preferenceKey ? readPreference(preferenceKey) : null) }
    catch { return null }
  })
  const standardTargets = record.format === 'pdf'
    ? (record.language === 'en' ? ['zh-CN', 'zh'] : ['en']) : ['zh-CN', 'zh', 'en']
  const targetChoices = routeTarget ? [...new Set([routeTarget, ...standardTargets])] : standardTargets
  const [targetLang, setTargetLang] = useState(() => routeTarget ?? (targetChoices.includes(recent?.targetLang) ? recent.targetLang :
    targetChoices.includes(targetFor(record.language)) ? targetFor(record.language) : targetChoices[0]))
  const [exportMode, setExportMode] = useState('accepted-translation')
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
  const [message, setMessage] = useState('')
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
    if (id !== current && dirtyRef.current && !confirm('当前修改尚未保存。仍要切换段落吗？')) return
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
    setMessage('')
    try {
      const result = await fn()
      if (refreshEditor) {
        await loadCurrent()
        setActionTick(x => x + 1)
      }
      if (name === 'load-direct' && result === false) return
      if (refreshSideData) await refreshSide()
      setMessage(
        name === 'save'
          ? '草稿已保存'
          : name === 'accept' || name === 'save-accept'
            ? '已接受译文'
            : name === 'batch-accept'
              ? '已批量接受所选草稿'
              : name === 'load-direct'
                ? t('Direct result loaded into the editor without saving.')
                : name === 'export'
                ? '导出任务已创建'
                : '操作已提交'
      )
      return result
    } catch (e) {
      if (name === 'save-accept' || name === 'batch-accept') {
        await loadCurrent()
        setActionTick(x => x + 1)
      }
      setError(
        e.code === 'CONFLICT' ? `${e.message} 请重新读取当前版本。` : e.message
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

  const translate = scope =>
    act(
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
          throw new Error(`已接受 ${count} 段，第 ${u.order + 1} 段接受失败。${error.message}`, { cause: error })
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
    const check = validatePdfPlaceholders(currentUnit.sourceText, text)
    return check.required.length ? check : null
  }, [currentUnit?.sourceText, text])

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
  }, [interactive, current, unitData, dirty, text, index, visible])

  useLayoutEffect(() => {
    onWorkspaceDirtyChange?.(dirty)
    return () => onWorkspaceDirtyChange?.(false)
  }, [dirty, onWorkspaceDirtyChange])

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <a data-ui="quiet" href={`#${projectPath(projectId)}`}>
            <Icon name="back" />返回项目
          </a>
          <a data-ui="text-link" href={`#${projectDocumentPath(projectId, docId, { taskId: directTaskId })}`}>{t('Direct translation')}</a>
          <h1>{document.value?.title || '工作台'}</h1>
          <span className="muted">
            {document.value?.format?.toUpperCase()} · {document.value?.unitCount ?? '—'} 个单位
          </span>
        </div>
        <div className="row">
          <label className="inline-label">
            目标语言{' '}
            <Select
              value={targetLang}
              onChange={e => {
                if (dirty && !confirm('修改尚未保存。仍要切换语言吗？')) return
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
          <Button variant="secondary" busy={!!busy} onClick={() => translate('all')}>
            生成全文草稿
          </Button>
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
            <Icon name="list" />段落目录
          </button>}
          <span><span className="numeric">{visible.length}</span> 个单位</span>
          {visibleTranslatableIds.length > 0 && (
            <button
              type="button"
              data-ui="quiet"
              onClick={toggleSelectAllVisible}
            >
              {allVisibleSelected ? '取消全选' : '全选'}
            </button>
          )}
        </div>
        <div className="row">
          <span><span className="numeric">{selected.length}</span> 项已选</span>
          <Button
            variant="quiet"
            disabled={!selected.length || !!busy}
            onClick={() => translate('selected')}
          >
            翻译所选
          </Button>
          {selectedDraftUnits.length > 0 && (
            <Button
              variant="secondary"
              disabled={!!busy}
              onClick={batchAcceptSelected}
            >
              接受所选草稿 ({selectedDraftUnits.length})
            </Button>
          )}
        </div>
      </div>

      <ErrorBox message={error} />
      {message && <Toast>{message}</Toast>}

      <div className={`workbench-grid ${contextOpen ? '' : 'context-hidden'}`}>
        <UnitList className="unit-list" aria-label="段落目录" ref={unitDrawer} data-ui={narrow ? 'drawer' : undefined}
          onClick={narrow ? e => { if (e.target === e.currentTarget) e.currentTarget.close() } : undefined}>
          <div className="unit-list-head">
            <strong>段落目录</strong>
            <Select
              value={filter}
              onChange={e => setFilter(e.target.value)}
              aria-label="筛选段落"
            >
              <option value="all">全部</option>
              <option value="untranslated">未译</option>
              <option value="draft">草稿</option>
              <option value="accepted">已接受</option>
            </Select>
            {narrow && <button data-ui="icon" aria-label="关闭段落目录" onClick={() => unitDrawer.current.close()}><Icon name="close" /></button>}
          </div>
          <div className="unit-search-box">
            <SearchInput
              aria-label="搜索段落"
              aria-describedby="unit-search-syntax"
              value={unitSearch}
              onChange={e => setUnitSearch(e.target.value)}
              placeholder="查找段落"
            />
            <small id="unit-search-syntax">原文、#序号{document.value?.format === 'pdf' && '、p:页码'}</small>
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
                  aria-label={`选择段落 ${u.order + 1}`}
                /></label>
                <button data-ui="paragraph" className={current === u.id ? 'selected' : undefined}
                  aria-current={current === u.id ? 'location' : undefined} title={u.sourceText} onClick={() => choose(u.id)}>
                  <span className="unit-number">{String(u.order + 1).padStart(2, '0')}</span>
                  <span className="unit-snippet" lang={document.value?.language || ''}>{u.sourceText.slice(0, 110)}</span>
                  <span className="unit-state">
                    <Icon name={u.draftRevisionId ? 'edit' : u.acceptedRevisionId ? 'check' : u.translatable ? 'circle' : 'doc'} />
                    <span className="sr">{u.draftRevisionId ? '草稿待接受' : u.acceptedRevisionId ? '已接受' : u.translatable ? '未译' : '原文保留'}</span>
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
                <button data-ui="anchor" aria-current="location" aria-label={`当前段落 ${currentUnit.order + 1}，定位译文`}
                  onClick={() => textareaRef.current?.focus()} disabled={!currentUnit.translatable || !!busy}>
                  {String(currentUnit.order + 1).padStart(2, '0')}
                </button>
                <span>共 <span className="numeric">{document.value?.unitCount}</span> 段</span>
                <span>{currentUnit.kind}</span>
                {currentUnit.locator?.page != null && (
                  <span>第 {currentUnit.locator.page} 页</span>
                )}
              </div>

              <div className="bilingual-row">
                <div className="editor-section">
                  <div className="section-label">
                    原文 <span>SOURCE</span>
                  </div>
                  <div className="source-text" lang={document.value?.language || ''}>{currentUnit.sourceText}</div>
                </div>

                <div className="editor-section">
                  <div className="section-label">
                    译文 <span>TRANSLATION</span>
                  </div>

                  {placeholderCheck && (
                    <div className="placeholder-toolbar" aria-label="PDF 占位符工具栏">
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
                            一键补齐缺失标记
                          </button>
                        )}
                      </div>
                      <div className="placeholder-chips">
                        <span className="muted small">点击插入：</span>
                        {placeholderCheck.required.map((token, idx) => (
                          <button data-ui="secondary"
                            key={`${token}-${idx}`}
                            type="button"
                            className={`placeholder-chip ${placeholderCheck.missing.includes(token) ? 'missing' : ''}`}
                            onClick={() => insertPlaceholderToken(token)}
                            title={`在光标处插入 ${token}`}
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
                    placeholder="译文将在这里显示。您也可以直接输入译文…"
                    lang={targetLang}
                    aria-label="译文编辑"
                    disabled={!currentUnit.translatable || !!busy}
                  />
                </div>
              </div>

              <div className="editor-actions">
                <span data-ui="save-status" role="status">
                  <Icon name={writing ? 'history' : dirty || unitData?.draft ? 'edit' : unitData?.accepted ? 'check' : 'doc'} />
                  {writing ? (busy === 'accept' ? '正在接受…' : '正在保存…') : dirty
                    ? '尚未保存'
                    : unitData?.draft
                      ? '草稿待接受'
                      : unitData?.accepted
                        ? '已接受'
                        : '暂无译文'}
                </span>
                <div className="row">
                  <Button
                    variant="quiet"
                    busy={!!busy}
                    onClick={() => translate('one')}
                    disabled={!currentUnit.translatable}
                  >
                    翻译此段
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
                    保存草稿
                  </Button>
                  {!dirty && unitData?.draft && <Button variant="secondary" busy={!!busy} onClick={() => accept()}>
                    接受译文
                  </Button>}
                  <Button variant="primary-key" busy={!!busy} onClick={saveAndAccept}
                    aria-keyshortcuts={dirty ? 'Control+Shift+Enter Meta+Shift+Enter' : 'Control+Enter Meta+Enter'}
                    disabled={!currentUnit.translatable || !text.trim() || (!dirty && !unitData?.draft) || placeholderCheck?.valid === false}>
                    {dirty ? '保存并接受' : '接受并继续'}
                    <kbd className="key" aria-hidden="true">{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}{dirty ? ' ⇧' : ''} ↵</kbd>
                  </Button>
                </div>
              </div>

              <div className="shortcut-hint-bar">
                <span>⌘/Ctrl+Enter 保存或接受 · ⌘/Ctrl+⇧+Enter 保存并接受</span>
                <span>⌘/Ctrl+S 仅保存 · ⌘/Ctrl+R 重译此段 · Alt+↑/↓ 切换段落</span>
              </div>

              <div className="history">
                <div className="row spread">
                  <div>
                    <span className="eyebrow">REVISION HISTORY</span>
                    <h3>修订历史</h3>
                  </div>
                  <div className="row">
                    {history.length > 0 && (
                      <button
                        type="button"
                        data-ui="quiet"
                        onClick={() => setShowDiff(v => !v)}
                      >
                        {showDiff ? '隐藏差异' : '对比差异'}
                      </button>
                    )}
                    {unitData?.accepted && (
                      <Button variant="quiet" busy={!!busy} onClick={unaccept}>
                        取消接受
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
                                  ? '机器'
                                  : r.origin === 'human'
                                    ? '人工'
                                    : '导入'}
                              </b>{' '}
                              · {revisionStatus(r.status)}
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
                            <p>{r.text}</p>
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
                              加载到编辑器
                            </button>
                            {r.status !== 'accepted' && (
                              <button
                                data-ui="text-link"
                                disabled={!!busy}
                                onClick={() => accept(r.id)}
                              >
                                接受此版本
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="muted">尚无修订。保存草稿或发起翻译后会保留历史。</p>
                )}
              </div>
            </>
          ) : (
            <Empty
              title="选择一个段落"
              detail="从左侧列表选择需要翻译或审校的段落。"
            />
          )}
        </main>

        {contextOpen && (
          <aside className="context-panel">
            <div className="row spread">
              <strong>上下文与输出</strong>
              <button
                data-ui="icon"
                onClick={() => setContextOpen(false)}
                aria-label="收起侧栏"
              >
                <Icon name="close" />
              </button>
            </div>
            <div className="context-block">
              <span className="eyebrow">POSITION</span>
              <h4>来源位置</h4>
              <p>
                段落 #{currentUnit ? currentUnit.order + 1 : '—'} ·{' '}
                {currentUnit?.kind || '—'}
              </p>
              {currentUnit?.locator?.page != null && (
                <p>第 {currentUnit.locator.page} 页</p>
              )}
              {currentUnit?.locator?.bbox && (
                <p>坐标 {JSON.stringify(currentUnit.locator.bbox)}</p>
              )}
              {currentUnit?.locator && (
                <details>
                  <summary>完整来源信息</summary>
                  <pre>{JSON.stringify(currentUnit.locator, null, 2)}</pre>
                </details>
              )}
            </div>
            <div className="context-block context-neighbors">
              <span className="eyebrow">NEIGHBORS</span>
              <h4>前后文</h4>
              <p lang={document.value?.language || ''}>{visible[index - 1]?.sourceText?.slice(0, 120) || '—'}</p>
              <div className="hairline" />
              <p lang={document.value?.language || ''}>{visible[index + 1]?.sourceText?.slice(0, 120) || '—'}</p>
            </div>
            <div className="context-block">
              <span className="eyebrow">EXPORT</span>
              <h4>{t('Export frozen document')}</h4>
              {canExport ? <>
              <label className="inline-label">{t('Export content')}{' '}
                <Select value={exportMode} disabled={!!busy} onChange={event => setExportMode(event.target.value)}>
                  <option value="accepted-translation">{t('Accepted translation')}</option>
                  <option value="source">{t('Source content')}</option>
                </Select>
              </label>
              <p className="hint">{exportMode === 'source' ? t('Only the source is exported. No translation or acceptance is needed.') :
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
                disabled={!formats.some(format => validOutputs.includes(format))}
                onClick={exportNow}
              >
                创建冻结快照并导出
              </Button>
              <p className="hint">所有所选格式共享同一份快照。</p>
              </> : <p className="hint">{t('Export is unavailable in this installation.')}</p>}
            </div>
            <div className="context-block">
              <span className="eyebrow">ARTIFACTS</span>
              <h4>已生成文件</h4>
              {artifacts.length ? (
                artifacts
                  .slice()
                  .reverse()
                  .map(a => <ArtifactItem key={a.id} artifact={a} />)
              ) : (
                <p className="muted">暂无产物</p>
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
          显示上下文与输出 →
        </button>
      )}
    </div>
  )
}
