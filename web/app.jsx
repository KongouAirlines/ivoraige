import { GeneralSettings } from './general-settings.jsx'
import { LocaleContext, useInterfaceLocale, useLocale } from './interface-locale.jsx'
import { workbenchLocale } from './locale.mjs'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Settings } from './model-settings.jsx'
import { RuntimeSettings } from './runtime-settings.jsx'
import { sameModelManagerView } from './model-settings-state.mjs'
import { PdfSettings } from './pdf-settings.jsx'
import { PluginCatalog } from './plugin-catalog.jsx'
import { SettingsWindow } from './settings-window.jsx'
import { AppearanceSettings } from './appearance-settings.jsx'
import { EntrySettings } from './entry-settings.jsx'
import { createSettingsRuntime } from './settings-runtime.mjs'
import {
  isSettingsPath, isTranslationSettings,
  isSettingsOverlayPath,
  isModelManagerPath, isServicePath, isPluginListPath, canonicalPluginPath,
  isPdfDetailPath, pdfPluginPath, samePdfDetail,
  initialSettingsLocation,
  settingsLocation,
  readSettingsHistory,
  settingsHistoryState,
  nextSettingsHistory,
  reverseSettingsTraversal,
  hashRoute,
} from './settings-navigation.mjs'
import { api, allPages, query, observeOwnerState } from './client.mjs'
import { navigate, taskPath, projectPath, projectTaskPath, projectDocumentPath, projectLocationFromPath, taskIdFromPath, rememberTask, restoreTaskLocation } from './navigation.mjs'
import { Button, Empty, ErrorBox, Icon, kindNames, SearchInput, Select, status, Toast, useMediaQuery, useRemote } from './ui.jsx'
import { Welcome } from './welcome.jsx'
import { OrdinaryTranslation } from './ordinary-translation.jsx'
import { DirectDocumentTranslation } from './direct-document-translation.jsx'
import { Projects, ProjectDetail } from './projects.jsx'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { Brand, WorkspaceNav } from './workspace-nav.jsx'
import { readPreference, writePreference } from './preferences.mjs'
import { defaultTranslationEntry, initialTranslationModel } from './translation-service-preferences.mjs'
import { DefaultPreviewSettings } from './translation-preview-settings.jsx'
import { clearEntryPreview, entryPreviewStorage, readEntryPreview, writeEntryPreview } from './preview-entry-consent.mjs'
import { refreshDisposition, savedEditIsCurrent } from './editor-state.mjs'
import {
  computeWordDiff,
  filterWorkbenchUnits,
  insertAtSelection,
  validatePdfPlaceholders,
} from './workbench-helpers.mjs'
import { bootstrapOwnerSession, clearOwnerSession } from './host-session.mjs'
import './watercolor.css'

const revisionStatus = s => (
  <span className={`status revision-${s}`}>
    {{ accepted: '已接受', draft: '草稿', superseded: '历史版本' }[s] || s || '—'}
  </span>
)


const desktopView = new URLSearchParams(location.search).get('view')
const settingsOnly = desktopView === 'desktop-settings'
const route = () => {
  const path = hashRoute(location.hash)
  return settingsOnly && !isSettingsPath(path) ? '/settings' : path
}

const targetFor = language => (language?.toLowerCase().startsWith('zh') ? 'en' : 'zh')

function PdfCoverage({ coverage, warnings = [] }) {
  if (!coverage && !warnings.length) return null
  const summary = coverage?.summary
  const callbackCount = summary?.callbackCount ?? coverage?.called ?? '—'
  const uncalledCount = summary?.uncalledCount ?? coverage?.uncalled?.length ?? '—'
  const auditOnlyLineCount = summary?.auditOnlyLineCount
  return (
    <div className="notice pdf-coverage">
      <strong>PDF 来源覆盖</strong>
      {coverage && (
        <>
          <p>
            捕获单位 {summary?.unitCount ?? '—'} · 翻译回调 {callbackCount} · 未进入回调但保留{' '}
            {uncalledCount} · 其中行审计补录 {auditOnlyLineCount ?? '—'} · 空文本单位{' '}
            {summary?.emptyUnitCount ?? '—'}
          </p>
          <p>
            行审计补录与空文本单位可能属于未进入回调的单位，不应相加。任务成功不等于全文已译；仍须核对来源与输出。
          </p>
          <details>
            <summary>查看完整覆盖信息</summary>
            <pre>{JSON.stringify(coverage, null, 2)}</pre>
          </details>
        </>
      )}
      {warnings.map((warning, i) => (
        <p key={i}>{typeof warning === 'string' ? warning : JSON.stringify(warning)}</p>
      ))}
    </div>
  )
}

function taskDocumentId(task) {
  if (task?.kind === 'import')
    return task.state === 'succeeded' ? (task.result?.document?.id ?? task.docId) : undefined
  return task?.docId
}

function TaskCard({ task, refresh, projectId = task.projectId, readOnly = false }) {
  const { t, date: fmt, number } = useLocale()
  const usage = n => n == null ? t('Unknown') : number(n)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const action = async kind => {
    setBusy(true)
    setError('')
    try {
      await api(`/tasks/${task.id}/${kind}`, { method: 'POST', timeout: 120000 })
      refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const p = task.progress || {}
  const pct = p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0

  const documentId = taskDocumentId(task)
  return (
    <article className="task-card">
      <div className="row spread">
        <div>
          <span className="eyebrow">{kindNames[task.kind] ? t(kindNames[task.kind]) : task.kind}</span>
          <h3><a data-ui="document" href={`#${projectId ? projectTaskPath(projectId, task.id) : taskPath(task.id)}`}>{task.label || <code>{task.id}</code>}</a></h3>
        </div>
        {status(task.state)}
      </div>
      <p className="muted">
        {documentId && projectId ? (
          <a data-ui="text-link" href={`#${projectDocumentPath(projectId, documentId, { taskId: task.mode === 'direct' ? task.id : undefined })}`}>{t('Open document →')}</a>
        ) : documentId ? (
          <span>{t('Unassigned document')}</span>
        ) : task.kind === 'import' ? (
          ['queued', 'running'].includes(task.state) ? t('Waiting for import') : t('No resulting document')
        ) : (
          t('Waiting for document')
        )}{' '}
        · {fmt(task.createdAt)}
      </p>
      <div data-ui="progress" className="track" role="progressbar" aria-label={t('Task progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="row spread small">
        <span>
          {{ complete: t('Complete'), translate: t('Translate'), export: t('Export'), import: t('Import') }[p.stage] ||
            p.stage ||
            t('Preparing')}{' '}
          · {number(p.done ?? 0)}/{number(p.total ?? 0)}
        </span>
        <span>{pct}%</span>
      </div>
      {task.error && <ErrorBox message={`${task.error.stage}: ${task.error.message}`} />}
      {task.warnings?.length > 0 && (
        <div className="notice" role="status">
          <strong>{t('Export notes')}</strong>
          {task.warnings.map((warning, i) => (
            <p key={i}>{warning}</p>
          ))}
        </div>
      )}
      <div className="metrics">
        <span>
          {t('Model calls')} <b>{usage(task.stats?.llmCalls)}</b>
        </span>
        <span>
          {t('Reused units')} <b>{usage(task.stats?.reusedUnits)}</b>
        </span>
        <span>
          {t('Input tokens')} <b>{usage(task.stats?.tokens?.translation?.input)}</b>
        </span>
        <span>
          {t('Output tokens')} <b>{usage(task.stats?.tokens?.translation?.output)}</b>
        </span>
      </div>
      <div className="row action-row">
        {!readOnly && task.state === 'running' && task.kind !== 'import' && (
          <Button variant="secondary" busy={busy} onClick={() => action('pause')}>
            {t('Pause')}
          </Button>
        )}
        {!readOnly && ['paused', 'failed'].includes(task.state) && task.kind !== 'import' && (
          <Button variant="secondary" busy={busy} onClick={() => action('resume')}>
            {t('Resume')}
          </Button>
        )}
        {!readOnly && task.state === 'failed' && (
          <Button variant="quiet" busy={busy} onClick={() => action('abandon')}>
            {t('Abandon task')}
          </Button>
        )}
        {!readOnly && ['queued', 'running', 'paused'].includes(task.state) && (
          <Button variant="quiet" busy={busy} onClick={() => action('cancel')}>
            {t('Cancel')}
          </Button>
        )}
        {projectId && task.error?.unitId && task.docId && task.mode !== 'direct' && (
          <a data-ui="text-link" href={`#${projectDocumentPath(projectId, task.docId, { review: true, unit: task.error.unitId })}`}>{t('View failed segment →')}</a>
        )}
      </div>
      <ErrorBox message={error} />
    </article>
  )
}

function TaskDetail({ id, epoch, canJoinDocument, candidateVersion }) {
  const { t } = useLocale()
  const [refresh, setRefresh] = useState(0)
  const data = useRemote(() => api(`/tasks/${encodeURIComponent(id)}`), [id, epoch, refresh])
  const task = data.value?.task
  const docId = canJoinDocument && !task?.projectId ? taskDocumentId(task) : undefined
  const document = useRemote(() => docId
    ? api(`/documents/${encodeURIComponent(docId)}`).then(data => data.document)
    : Promise.resolve(null), [docId, epoch, refresh])
  const source = docId && document.value?.id === docId ? document.value : null
  const projectId = task?.projectId ?? source?.projectId
  const retry = () => setRefresh(n => n + 1)
  return <main className="page task-detail">
    <a data-ui="quiet" href="#/tasks" className="back-to-tasks"><Icon name="back" />{t('View all tasks')}</a>
    <h1>{t('Task details')}</h1>
    <p className="task-reference">{t('Task ID')} <code>{id}</code></p>
    {projectId && <a data-ui="text-link" href={`#${projectPath(projectId)}`}>{t('Parent project')}</a>}
    {data.error ? <ErrorBox message={data.error} onRetry={retry} /> :
      task ? <TaskCard task={task} projectId={projectId} refresh={retry} /> : <p role="status">{t('Loading tasks…')}</p>}
    {source && !projectId && <ProjectDocumentJoin sourceDocument={source} candidateVersion={candidateVersion}
      onJoined={document.setValue} onRefresh={retry} />}
    {docId && document.error && <ErrorBox message={document.error} onRetry={retry} />}
  </main>
}

function ArtifactItem({ artifact }) {
  const { date: fmt } = useLocale()
  return (
    <div>
      <a data-ui="text-link" className="artifact" href={`/api/artifacts/${artifact.id}/download`}>
        {artifact.format.toUpperCase()} · {fmt(artifact.createdAt)} ↗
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

function DocumentCard({ doc, projectId }) {
  const { t, date: fmt, number } = useLocale()
  return (
    <a data-ui="document" className="doc-card" href={`#${projectDocumentPath(projectId, doc.id)}`}>
      <div className="doc-mark">{doc.format?.toUpperCase()}</div>
      <strong>{doc.title}</strong>
      <span className="muted">
        {doc.language?.toUpperCase()} · {t(doc.unitCount === 1 ? '{count} unit' : '{count} units', { count: number(doc.unitCount) })}
      </span>
      <span className="doc-bottom">
        {fmt(doc.importedAt)} <b>{t('Open document →')}</b>
      </span>
    </a>
  )
}

function Tasks({ data, refresh }) {
  const { t } = useLocale()
  const [filter, setFilter] = useState('all')
  const visible = (data.value || [])
    .filter(t => filter === 'all' || t.state === filter)
    .reverse()

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <span className="eyebrow">ACTIVITY</span>
          <h1>{t('Tasks')}</h1>
          <p>{t('Translation progress, exported files and model usage.')}</p>
        </div>
      </div>
      <div className="tabs">
        {[
          ['all', t('All')],
          ['abandoned', t('Abandoned')],
          ['running', t('Running')],
          ['paused', t('Paused')],
          ['failed', t('Failed')],
          ['succeeded', t('Completed')],
        ].map(([v, n]) => (
          <button
            key={v}
            data-ui="navigation" aria-pressed={filter === v}
            className={filter === v ? 'selected' : undefined}
            onClick={() => setFilter(v)}
          >
            {n}
          </button>
        ))}
      </div>
      <ErrorBox message={data.error} />
      {visible.length ? (
        <div className="task-grid">
          {visible.map(t => (
            <TaskCard key={t.id} task={t} refresh={refresh} />
          ))}
        </div>
      ) : (
        <Empty
          title={t('No tasks here yet')}
          detail={t('Tasks appear here after you import a document or start a translation.')}
        />
      )}
    </div>
  )
}

// Open content only after the owner has supplied the document's current project.
function ProjectDocument({ location, epoch, interactive }) {
  const { t } = useLocale()
  const { documentId, projectId } = location
  const data = useRemote(async () => {
    const { document } = await api('/documents/' + encodeURIComponent(documentId))
    return { projectId, documentId, document: document?.projectId === projectId ? document : null }
  }, [projectId, documentId, epoch])
  const owned = data.value?.projectId === projectId && data.value.documentId === documentId ? data.value : null
  if (owned?.document) return <Workbench docId={documentId} projectId={projectId}
    document={owned.document} epoch={epoch} interactive={interactive} />
  return <main className="page" aria-label={t('Project documents')}>
    <a data-ui="text-link" href={`#${projectPath(projectId)}`}>{t('Back to project')}</a>
    {data.error || owned ? <ErrorBox message={t('This document is not in this project.')} /> : <p role="status">{t('Loading document…')}</p>}
  </main>
}

function Workbench({ docId, projectId, document: record, epoch, interactive = true }) {
  const { t, date: fmt } = useLocale()
  const document = { value: record }
  const [targetLang, setTargetLang] = useState('zh')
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
  const [snapshots, setSnapshots] = useState([])
  const [tasks, setTasks] = useState([])
  const [formats, setFormats] = useState(['md'])
  const [contextOpen, setContextOpen] = useState(
    !window.matchMedia('(max-width: 1100px)').matches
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

  useEffect(() => {
    dirtyRef.current = false
    loadRef.current++
    viewKeyRef.current = JSON.stringify([docId, targetLang, null])
    setDirty(false)
    setSelected([])
    setCurrent(null)
    setUnitData(null)
    setHistory([])
  }, [docId])

  useEffect(() => {
    if (document.value) {
      setTargetLang(targetFor(document.value.language))
      setFormats(prev =>
        prev.filter(format => document.value.availableOutputs?.includes(format))
      )
    }
  }, [document.value?.id])

  const refreshSide = useCallback(async () => {
    try {
      const [a, s, t] = await Promise.all([
        allPages(`/documents/${docId}/artifacts`),
        allPages(`/documents/${docId}/snapshots`),
        allPages('/tasks', { docId }),
      ])
      setArtifacts(a)
      setSnapshots(s)
      setTasks(t)
    } catch (e) {
      setError(e.message)
    }
  }, [docId])

  useEffect(() => {
    refreshSide()
  }, [refreshSide, epoch])

  useEffect(() => {
    const listed = units.value || []
    if (dirtyRef.current && current) return
    if (!listed.length) {
      viewKeyRef.current = JSON.stringify([docId, targetLang, null])
      setCurrent(null)
      return
    }
    const fromUrl = new URLSearchParams(location.hash.split('?')[1]).get('unit')
    if (!listed.some(u => u.id === current)) {
      const next = listed.find(u => u.id === fromUrl)?.id || listed[0].id
      viewKeyRef.current = JSON.stringify([docId, targetLang, next])
      setCurrent(next)
    }
  }, [units.value])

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
  }, [loadCurrent])

  useEffect(() => {
    loadCurrent()
  }, [epoch])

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

  const act = async (name, fn, { refreshSideData = false } = {}) => {
    if (actionPending.current) return
    actionPending.current = true
    setBusy(name)
    setError('')
    setMessage('')
    try {
      const result = await fn()
      await loadCurrent()
      setActionTick(x => x + 1)
      if (refreshSideData) await refreshSide()
      setMessage(
        name === 'save'
          ? '草稿已保存'
          : name === 'accept' || name === 'save-accept'
            ? '已接受译文'
            : name === 'batch-accept'
              ? '已批量接受所选草稿'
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
          body: { targetLang, outputs: formats.map(format => ({ format })) },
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

  useEffect(() => {
    const before = e => {
      if (dirty) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [dirty])

  return (
    <div className="workbench">
      <div className="workbench-head">
        <div>
          <a data-ui="quiet" href={`#${projectPath(projectId)}`} onClick={event => {
            if (dirtyRef.current && !window.confirm(t('Your changes are unsaved. Return to the project anyway?'))) event.preventDefault()
          }}>
            <Icon name="back" />返回项目
          </a>
          <a data-ui="text-link" href={`#${projectDocumentPath(projectId, docId)}`} onClick={event => {
            if (dirtyRef.current && !window.confirm(t('Your changes are unsaved. Return to direct translation anyway?'))) event.preventDefault()
          }}>{t('Direct translation')}</a>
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
              {document.value?.format === 'pdf' ? (
                document.value.language === 'en' ? (
                  <>
                    <option value="zh-CN">简体中文（zh-CN）</option>
                    <option value="zh">中文（zh）</option>
                  </>
                ) : (
                  <option value="en">English</option>
                )
              ) : (
                <>
                  <option value="zh-CN">简体中文（zh-CN）</option>
                  <option value="zh">中文（zh）</option>
                  <option value="en">English</option>
                </>
              )}
            </Select>
          </label>
          <Button variant="secondary" busy={!!busy} onClick={() => translate('all')}>
            生成全文草稿
          </Button>
        </div>
      </div>

      {document.value?.format === 'pdf' && (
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
              <h4>导出已接受译文</h4>
              <div className="check-list">
                {['pdf', 'md', 'json']
                  .filter(f => document.value?.availableOutputs?.includes(f))
                  .map(f => (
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
                disabled={!formats.length}
                onClick={exportNow}
              >
                创建冻结快照并导出
              </Button>
              <p className="hint">所有所选格式共享同一份快照。</p>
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

// Use only the fields shown by the picker. Task progress and project recency
// change the owner snapshot, but do not change either set of choices.
function joinCandidateVersion(snapshot) {
  if (!snapshot) return null
  const rows = snapshot.state?.projects ?? []
  const items = rows.map(({ id, title }) => [id, title]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return JSON.stringify([snapshot.generation, snapshot.subscriptionId, items])
}

function App({ dataDomainRef, ownerGeneration }) {
  const [locationState, setLocationState] = useState(() => {
    const path = route()
    const meta = readSettingsHistory(history.state)
    const initial = initialSettingsLocation(path)
    return meta && isSettingsOverlayPath(path)
      ? { ...initial, background: meta.background }
      : initial
  })
  const [epoch, setEpoch] = useState(0)
  const [snapshot, setSnapshot] = useState(null)
  const [taskTick, setTaskTick] = useState(0)
  const [capabilityTick, setCapabilityTick] = useState(0)
  const [settingsTick, setSettingsTick] = useState(0)
  const [previewSettingsTarget, setPreviewSettingsTarget] = useState(null)
  const previewGrantKey = dataDomainRef ? entryPreviewStorage(dataDomainRef) : null
  const [previewEntryGrant, setPreviewEntryGrant] = useState(() => readEntryPreview(previewGrantKey, ownerGeneration))
  const grantEntryPreview = useCallback(policy => {
    setPreviewEntryGrant(writeEntryPreview(previewGrantKey, ownerGeneration, policy))
  }, [previewGrantKey, ownerGeneration])
  const revokeEntryPreview = useCallback(grant => {
    if (!grant) return
    clearEntryPreview(previewGrantKey, ownerGeneration, grant)
    setPreviewEntryGrant(current => current?.id === grant.id ? null : current)
  }, [previewGrantKey, ownerGeneration])
  useEffect(() => {
    const changed = event => {
      if (event.key === previewGrantKey || event.key === null) setPreviewEntryGrant(readEntryPreview(previewGrantKey, ownerGeneration))
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [previewGrantKey, ownerGeneration])
  const [entryWrites, setEntryWrites] = useState(0)
  const [entryWriteError, setEntryWriteError] = useState('')
  const entryWriteQueue = useRef(Promise.resolve())
  const [connected, setConnected] = useState(false)
  const [theme, setTheme] = useState(() => readPreference('ivoraige.theme') || 'system')
  const [water, setWater] = useState(() => readPreference('ivoraige.bridge-water') || 'little')
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)')
  const [collapsed, setCollapsed] = useState(
    () => readPreference('ivoraige.sidebar') === 'collapsed'
  )

  const capabilities = useRemote(() => api('/capabilities'), [capabilityTick])
  const locale = useInterfaceLocale({
    available: capabilities.value?.operations?.some(op => op.id === 'getInterfaceLocale' && op.available),
    generation: snapshot?.generation,
    revision: snapshot?.state?.settings?.find(row => row.namespace === 'locale')?.revision,
    settingsOnly,
  })
  const { t } = locale
  const features = capabilities.value?.features || []
  const hasTasks = !settingsOnly && features.includes('tasks')
  const ordinarySettingsVersion = JSON.stringify([settingsTick, snapshot?.generation,
    snapshot?.state?.settings?.filter(({ namespace }) => ['llm-pi-ai', 'ivoraige-model'].includes(namespace))
      .map(({ namespace, revision }) => [namespace, revision]).sort() ?? []])
  const projectedTasks = snapshot?.state?.tasks
  const taskVersion = useMemo(() => projectedTasks
    ? JSON.stringify([snapshot.generation, projectedTasks]) : epoch, [snapshot, epoch])
  const taskData = useRemote(() => hasTasks ? allPages('/tasks') : Promise.resolve([]),
    [hasTasks, taskVersion, taskTick])
  const active = (taskData.value || []).filter(t =>
    ['queued', 'running'].includes(t.state)
  ).length

  const path = locationState.background
  const projectLocation = projectLocationFromPath(path)
  const directDocument = !settingsOnly && Boolean(projectLocation?.documentId && !projectLocation.review)
  const ordinaryEditor = !settingsOnly && path === '/translate'
  const hasOrdinarySettings = capabilities.value?.operations?.some(op => op.id === 'getSettings' && op.available)
  const hasPreviewSettings = ['getOrdinaryPreview', 'ordinaryPreview']
    .every(id => capabilities.value?.operations?.some(op => op.id === id && op.available))
  const canChooseService = hasOrdinarySettings && features.includes('translation-run-overrides')
  const supportsEntryPreference = ['getTranslationEntry', 'updateTranslationEntry']
    .every(id => capabilities.value?.operations?.some(op => op.id === id && op.available))
  const translationSettingsPage = isTranslationSettings(locationState.path)
  const readOrdinarySettings = hasOrdinarySettings && (ordinaryEditor || directDocument || translationSettingsPage)
  const translationModels = useRemote(() => readOrdinarySettings ?
    api('/settings/modelconfig').then(value => ({ settings: value.settings, version: ordinarySettingsVersion })) :
    Promise.resolve(null), [readOrdinarySettings, ordinarySettingsVersion])
  const modelReadCurrent = translationModels.value?.version === ordinarySettingsVersion
  const translationSettings = { value: modelReadCurrent ? translationModels.value.settings : null,
    error: translationModels.error, loading: !!readOrdinarySettings &&
      (translationModels.loading || !modelReadCurrent && !translationModels.error) }
  const readEntryPreference = supportsEntryPreference && (ordinaryEditor || directDocument || translationSettingsPage)
  const entrySettingsVersion = JSON.stringify([snapshot?.generation,
    snapshot?.state?.settings?.find(({ namespace }) => namespace === 'ivoraige-translation-entry')?.revision])
  const entryRequest = useMemo(() => readEntryPreference ? {} : null,
    [readEntryPreference, ordinaryEditor, projectLocation?.documentId, entrySettingsVersion])
  const latestEntryRequest = useRef(entryRequest)
  latestEntryRequest.current = entryRequest
  const entryPreference = useRemote(() => entryRequest ?
    entryWriteQueue.current.then(() => api('/settings/translation-entry'))
      .then(value => ({ request: entryRequest, preference: value.preference }),
        error => ({ request: entryRequest, error: error.message })) : Promise.resolve(null), [entryRequest])
  const entryCurrent = entryPreference.value?.request === entryRequest ? entryPreference.value : null
  const translationPreference = entryCurrent?.preference ?? defaultTranslationEntry
  const entryLoading = Boolean(entryRequest && !entryCurrent)
  const entryPending = entryLoading || (!capabilities.value && !capabilities.error)
  const entryReadError = entryCurrent?.error
  function updateTranslationPreference(patch) {
    if (!supportsEntryPreference) return
    revokeEntryPreview(previewEntryGrant)
    setEntryWrites(count => count + 1)
    setEntryWriteError('')
    // Keep rapid editor selections ordered, including a read on re-entry.
    const write = entryWriteQueue.current.then(() => api('/settings/translation-entry', { method: 'PATCH', body: patch }))
    entryWriteQueue.current = write.catch(() => {})
    void write.then(result => {
      if (latestEntryRequest.current === entryRequest)
        entryPreference.setValue({ request: entryRequest, preference: result.preference })
    }, error => setEntryWriteError(error.message)).finally(() => setEntryWrites(count => count - 1))
  }
  const taskId = taskIdFromPath(path)
  const canJoinTaskDocument = Boolean(taskId && !projectLocation &&
    capabilities.value?.operations?.some(op => op.id === 'addProjectDocument' && op.available))
  const needsJoinCandidates = ordinaryEditor || canJoinTaskDocument
  const candidateVersion = useMemo(() => needsJoinCandidates ? joinCandidateVersion(snapshot) : null, [snapshot, needsJoinCandidates])
  const detailVersion = projectedTasks && taskId
    ? JSON.stringify([snapshot.generation, projectedTasks.find(item => item.id === taskId)])
    : epoch
  const lastTask = useRef(null)
  useEffect(() => {
    rememberTask(dataDomainRef, taskId, lastTask.current, projectLocation?.projectId)
    lastTask.current = taskId
  }, [dataDomainRef, taskId, projectLocation?.projectId])
  const settingsOpen = isSettingsOverlayPath(locationState.path)
  const servicePage = isServicePath(locationState.path)
  const pluginPage = isPluginListPath(locationState.path) &&
    (!isPdfDetailPath(locationState.path) || Array.isArray(capabilities.value?.plugins))
  const catalogExists = useRef(false)
  catalogExists.current = Array.isArray(capabilities.value?.plugins)
  const hideWorkspace = servicePage || pluginPage
  const resourceEntry = isModelManagerPath(locationState.path) ? '/services'
    : pluginPage ? '/plugins' : isPdfDetailPath(locationState.path) ? pdfPluginPath : path
  const locationRef = useRef(locationState)
  const captureRouteVisit = useCallback(() => {
    const visit = locationRef.current
    return () => locationRef.current === visit && route() === visit.path
  }, [])
  const historyRef = useRef(
    readSettingsHistory(history.state) ?? {
      index: 0,
      origin: null,
      background: locationState.background,
    }
  )
  const restoringRef = useRef(null)
  const handlingRef = useRef(false)
  const guardRef = useRef({ dirty: false, busy: false })
  const workspaceDirty = useRef(false)
  const onWorkspaceDirtyChange = useCallback(dirty => { workspaceDirty.current = dirty }, [])
  const [settingsRuntime] = useState(() =>
    createSettingsRuntime({ general: GeneralSettings, models: Settings, runtime: RuntimeSettings, pdf: PdfSettings })
  )
  const settingsPages = useSyncExternalStore(settingsRuntime.subscribe, settingsRuntime.getSnapshot)
  const [settingsError, setSettingsError] = useState('')
  const [confirmation, setConfirmation] = useState(null)
  const confirmationRef = useRef(null)

  const confirmDiscard = useCallback(
    message =>
      new Promise(resolve => {
        if (confirmationRef.current) {
          resolve(false)
          return
        }
        confirmationRef.current = resolve
        setConfirmation(message)
      }),
    []
  )

  const answerConfirmation = useCallback(answer => {
    const resolve = confirmationRef.current
    confirmationRef.current = null
    setConfirmation(null)
    resolve?.(answer)
  }, [])

  const onGuardChange = useCallback(value => {
    guardRef.current = value
  }, [])

  const allowSettingsExit = useCallback(async () => {
    if (confirmationRef.current || guardRef.current.busy) return false
    return (
      !guardRef.current.dirty ||
      (await confirmDiscard(t('Discard unsaved settings and leave?')))
    )
  }, [confirmDiscard])

  const allowWorkspaceExit = useCallback((current, next) =>
    current.background === next.background || !workspaceDirty.current ||
    window.confirm(t('Discard unsaved text and leave?')), [t])

  const moveSettings = useCallback(
    async (next, { replace = false, confirmed = false } = {}) => {
      next = hashRoute(next)
      if (catalogExists.current) next = canonicalPluginPath(next)
      if (settingsOnly && !isSettingsPath(next)) return
      const current = locationRef.current
      if (next === current.path || restoringRef.current !== null) return
      if (isSettingsOverlayPath(current.path) && !confirmed &&
        !sameModelManagerView(current.path, next) && !samePdfDetail(current.path, next) && !(await allowSettingsExit())) return
      const state = settingsLocation(current, next)
      if (locationRef.current !== current || !allowWorkspaceExit(current, state)) return
      const meta = nextSettingsHistory(historyRef.current, current, next, replace)
      history[replace ? 'replaceState' : 'pushState'](
        settingsHistoryState(history.state, meta),
        '',
        `#${next}`
      )
      historyRef.current = meta
      locationRef.current = state
      setLocationState(state)
    },
    [allowSettingsExit, allowWorkspaceExit]
  )

  useEffect(() => {
    const next = canonicalPluginPath(locationState.path)
    if (catalogExists.current && next !== locationState.path)
      void moveSettings(next, { replace: true, confirmed: true })
  }, [locationState.path, capabilities.value, moveSettings])

  // Every in-app link and programmatic navigation uses the same history writer.
  useEffect(() => {
    const requested = event => {
      void moveSettings(event.detail)
    }
    const clicked = event => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      const anchor = event.target.closest?.('a[href]')
      if (
        !anchor ||
        anchor.hasAttribute('download') ||
        (anchor.target && anchor.target !== '_self')
      ) {
        return
      }
      const url = new URL(anchor.href, location.href)
      if (
        url.origin !== location.origin ||
        url.pathname !== location.pathname ||
        url.search !== location.search ||
        !url.hash.startsWith('#/')
      ) {
        return
      }
      event.preventDefault()
      void moveSettings(url.hash.slice(1))
    }
    window.addEventListener('ivoraige:navigate', requested)
    document.addEventListener('click', clicked)
    return () => {
      window.removeEventListener('ivoraige:navigate', requested)
      document.removeEventListener('click', clicked)
    }
  }, [moveSettings])

  const closeSettings = useCallback(async () => {
    if (!(await allowSettingsExit())) return
    const { origin, index } = historyRef.current
    if (origin !== null && origin < index) {
      restoringRef.current = origin
      history.go(origin - index)
    } else {
      await moveSettings(locationRef.current.background, {
        replace: true,
        confirmed: true,
      })
    }
  }, [allowSettingsExit, moveSettings])

  const refreshCapabilities = useCallback(() => {
    setCapabilityTick(x => x + 1)
    setSettingsTick(x => x + 1)
  }, [])

  useEffect(() => {
    if (!readSettingsHistory(history.state)) {
      history.replaceState(settingsHistoryState(history.state, historyRef.current), '')
    }
    const sync = async () => {
      if (handlingRef.current) return
      handlingRef.current = true
      try {
        const next = route()
        const current = locationRef.current
        const previous = historyRef.current
        let target = readSettingsHistory(history.state)
        if (!target) {
          target = nextSettingsHistory(previous, current, next)
          history.replaceState(settingsHistoryState(history.state, target), '')
        }
        // A single hash traversal can emit both popstate and hashchange.
        // Until canceled navigation has been reversed, ignore its duplicate event.
        if (restoringRef.current !== null && restoringRef.current !== target.index) return
        const confirmedTraversal = restoringRef.current === target.index
        if (confirmedTraversal) {
          restoringRef.current = null
          if (next === current.path) return // Canceled Back/Forward reached the original entry.
        }
        if (next === current.path) {
          historyRef.current = target
          return
        }
        const state = settingsLocation(current, next)
        const exitsSettings = isSettingsOverlayPath(current.path) &&
          !sameModelManagerView(current.path, next) && !samePdfDetail(current.path, next)
        if (!confirmedTraversal &&
          ((exitsSettings && !(await allowSettingsExit())) || !allowWorkspaceExit(current, state))) {
          const delta = reverseSettingsTraversal(previous, target)
          if (delta) {
            restoringRef.current = previous.index
            history.go(delta)
          } else {
            history.replaceState(settingsHistoryState(history.state, previous), '', `#${current.path}`)
          }
          return
        }
        historyRef.current = target
        locationRef.current = state
        setLocationState(state)
      } finally {
        handlingRef.current = false
      }
    }
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
    }
  }, [allowSettingsExit, allowWorkspaceExit])

  useEffect(() => {
    let alive = true
    settingsRuntime
      .sync(capabilities.value?.settingsPages ?? [])
      .catch(error => {
        if (alive) setSettingsError(error.message)
      })
    return () => {
      alive = false
    }
  }, [settingsRuntime, capabilities.value])

  useEffect(
    () => () => {
      settingsRuntime.dispose()
    },
    [settingsRuntime]
  )

  useEffect(() => {
    if (!settingsOpen) guardRef.current = { dirty: false, busy: false }
  }, [settingsOpen])

  useLayoutEffect(() => {
    const scheme = (theme === 'dark' || (theme !== 'light' && systemDark)) ? 'night' : 'day'
    const root = document.documentElement
    root.dataset.theme = scheme
    document.querySelector('link[rel="icon"]')?.setAttribute('href', `/assets/ivoraige-mark-${scheme}.svg`)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim())
    writePreference('ivoraige.theme', theme)
  }, [theme, systemDark])

  useEffect(() => {
    writePreference('ivoraige.bridge-water', water)
  }, [water])

  useEffect(() => {
    const readChange = event => {
      if (event.key === 'ivoraige.theme' && ['system', 'dark', 'light'].includes(event.newValue)) setTheme(event.newValue)
      if (event.key === 'ivoraige.bridge-water' && ['off', 'little', 'many'].includes(event.newValue)) setWater(event.newValue)
    }
    window.addEventListener('storage', readChange)
    return () => window.removeEventListener('storage', readChange)
  }, [])

  useEffect(() => {
    if (!settingsOnly) return
    const guardClose = event => {
      if (!guardRef.current.dirty && !guardRef.current.busy) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', guardClose)
    return () => window.removeEventListener('beforeunload', guardClose)
  }, [])

  useEffect(() => {
    writePreference('ivoraige.sidebar', collapsed ? 'collapsed' : 'expanded')
  }, [collapsed])

  useEffect(() => {
    const sync = observeOwnerState({
      onState(value) {
        setSnapshot(value)
        setEpoch(x => x + 1)
        setCapabilityTick(x => x + 1)
      },
      onStatus(status) {
        // Reading the next snapshot does not disconnect an established stream.
        if (status !== 'synchronizing') setConnected(status === 'synchronized')
      },
    })
    return () => sync.stop()
  }, [])

  const pages = [
    ['/', t('Home'), 'home'],
    ...(capabilities.value ? [['/translate', t('Text translation'), 'doc']] : []),
    ...(features.includes('projects') ? [['/projects', t('Projects'), 'book']] : []),
    ...(settingsPages.some(page => page.id === 'models') ? [['/services', t('Services'), 'model']] : []),
    ...(capabilities.value?.plugins?.length ? [['/plugins', t('Plugins'), 'book']] : []),
  ]

  useEffect(() => {
    const key = e => {
      if (settingsOpen || document.querySelector('dialog[open]')) return
      if (!(e.ctrlKey || e.metaKey) || !/^\d$/.test(e.key)) return
      const item = pages[Number(e.key) - 1]
      if (item) {
        e.preventDefault()
        navigate(item[0])
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [pages.map(p => p[0]).join(','), settingsOpen])

  const connection = <span className={`connection ${connected ? 'online' : 'offline'}`} role="status">
    {connected ? t('Connected') : t('Connecting')}
  </span>

  const redirectingLegacyPlugin = catalogExists.current && canonicalPluginPath(locationState.path) !== locationState.path
  const settingsSurface = settingsOpen && !pluginPage && !redirectingLegacyPlugin ? (
        <SettingsWindow
          runtime={settingsRuntime}
          path={locationState.path}
          appearance={<AppearanceSettings {...{ theme, setTheme, water, setWater }} />}
          entries={<EntrySettings />}
          translation={supportsEntryPreference || hasPreviewSettings ? {
            preview: hasPreviewSettings ? <DefaultPreviewSettings
              model={entryReadError ? null : initialTranslationModel(translationSettings.value, translationPreference, canChooseService)}
              languages={translationPreference.languages ?? defaultTranslationEntry.languages}
              version={ordinarySettingsVersion} loading={entryPending || translationSettings.loading}
              contextError={entryReadError || translationSettings.error}
              grant={previewEntryGrant} setGrant={grantEntryPreview} revokeGrant={revokeEntryPreview} /> : undefined,
            mount: ordinaryEditor ? setPreviewSettingsTarget : undefined,
            entry: supportsEntryPreference ? { preference: translationPreference, settings: translationSettings,
              allowServiceChoice: canChooseService,
              updatePreference: updateTranslationPreference, saving: entryWrites > 0, loading: entryLoading,
              preferenceError: entryWriteError || entryReadError } : undefined,
          } : undefined}
          navigate={moveSettings}
          standalone={settingsOnly || servicePage}
          resourceLinks={!settingsOnly && !servicePage ? [
            ...(settingsPages.some(page => page.id === 'models') ? [{ href: '/services', label: t('Services') }] : []),
            ...(capabilities.value?.plugins?.length ? [{ href: '/plugins', label: t('Plugins') }] : []),
          ] : []}
          close={settingsOnly || servicePage ? undefined : closeSettings}
          confirmDiscard={confirmDiscard}
          confirmation={confirmation}
          answerConfirmation={answerConfirmation}
          onGuardChange={onGuardChange}
          refreshKey={capabilityTick}
          capabilities={{
            ...capabilities,
            error: capabilities.error || settingsError,
          }}
          refreshCapabilities={refreshCapabilities}
          api={api}
          useRemote={useRemote}
          Button={Button}
          ErrorBox={ErrorBox}
        />
  ) : null

  return (
    <LocaleContext.Provider value={locale}>
      {!settingsOnly && <div className={`app-shell ${collapsed ? 'collapsed' : ''}`}>
        <aside className="sidebar">
          <Brand />
          <WorkspaceNav pages={pages} path={resourceEntry} active={active} />
          <div className="sidebar-bottom">
            <button
              data-ui="quiet" className="collapse-button" aria-label={collapsed ? t('Expand sidebar') : t('Collapse sidebar')}
              onClick={() => setCollapsed(!collapsed)}
              title={collapsed ? t('Expand sidebar') : t('Collapse sidebar')}
            >
              <Icon name={collapsed ? 'next' : 'back'} /><span>{t('Collapse sidebar')}</span>
            </button>
            {capabilities.value && (
              <a
                data-ui="navigation" aria-current={isSettingsPath(locationState.path) ? 'page' : undefined} className={isSettingsPath(locationState.path) ? 'selected' : undefined}
                href={desktopView === 'desktop' ? '/?view=desktop-settings' : '#/settings'}
                target={desktopView === 'desktop' ? '_blank' : undefined}
                onClick={event => {
                  if (desktopView === 'desktop') return
                  event.preventDefault()
                  void moveSettings('/settings')
                }}
                title={t('Settings')}
              >
                <Icon name="settings" />
                <span className="nav-text">{t('Settings')}</span>
              </a>
            )}
            <div className="sidebar-footer">{connection}</div>
          </div>
        </aside>

        <div className="content">
          <div className="content-scroll">
            {capabilities.error && <ErrorBox message={capabilities.error} />}
            {servicePage && settingsSurface}
            {pluginPage && <PluginCatalog key={canonicalPluginPath(locationState.path).split('?')[0]}
              path={canonicalPluginPath(locationState.path)} capabilities={capabilities.value}
              api={api} Button={Button} ErrorBox={ErrorBox} refreshCapabilities={refreshCapabilities}
              refreshKey={capabilityTick} onGuardChange={onGuardChange}
              confirmation={confirmation} answerConfirmation={answerConfirmation} />}
            <div className="workspace-view" hidden={hideWorkspace}>
            {path === '/translate' ? (
              <OrdinaryTranslation capabilities={capabilities.value} dataDomainRef={dataDomainRef}
                settingsVersion={ordinarySettingsVersion} projectCandidateVersion={candidateVersion}
                settings={translationSettings} servicePreference={translationPreference}
                servicePreferenceLoading={entryPending} servicePreferenceError={entryWriteError || entryReadError}
                updateServicePreference={updateTranslationPreference}
                previewSettingsTarget={previewSettingsTarget} interactive={!settingsOpen}
                entryPreviewGrant={previewEntryGrant} revokeEntryPreview={revokeEntryPreview}
                onWorkspaceDirtyChange={onWorkspaceDirtyChange} />
            ) : projectLocation?.documentId && features.includes('projects') && features.includes('workbench') ? (
              projectLocation.review ? <ProjectDocument key={JSON.stringify([projectLocation.projectId, projectLocation.documentId])}
                location={projectLocation} epoch={epoch} interactive={!settingsOpen} /> :
              <div className="project-document-surface">
                <div className="project-document-links">
                  <a data-ui="text-link" href={`#${projectPath(projectLocation.projectId)}`}><Icon name="back" />{t('Back to project')}</a>
                  <a data-ui="text-link" href={`#${projectDocumentPath(projectLocation.projectId, projectLocation.documentId, { review: true })}`}>{t('Segment review')}</a>
                </div>
                <DirectDocumentTranslation key={JSON.stringify([projectLocation.projectId, projectLocation.documentId])}
                  projectId={projectLocation.projectId} docId={projectLocation.documentId} taskId={projectLocation.directTaskId}
                  capabilities={capabilities.value} captureRouteVisit={captureRouteVisit}
                  taskState={projectedTasks && { generation: snapshot.generation, tasks: projectedTasks }}
                  taskStateSynchronized={connected}
                  settings={translationSettings} servicePreference={translationPreference}
                  servicePreferenceLoading={entryPending} servicePreferenceError={entryWriteError || entryReadError}
                  updateTranslationPreference={updateTranslationPreference}
                  onTask={id => navigate(projectDocumentPath(projectLocation.projectId, projectLocation.documentId, { taskId: id }))} />
              </div>
            ) : projectLocation && !projectLocation.documentId && features.includes('projects') ? (
              <ProjectDetail key={projectLocation.projectId} id={projectLocation.projectId} taskId={projectLocation.taskId}
                captureRouteVisit={captureRouteVisit} epoch={epoch}
                canImport={capabilities.value?.operations?.find(op => op.id === 'importDocument')?.available ?? hasTasks}
                canUseTasks={hasTasks}
                inputFormats={capabilities.value?.inputFormats}
                pdfStatus={capabilities.value?.components?.babeldoc} mineruStatus={capabilities.value?.components?.mineru}
                TaskCard={TaskCard} DocumentCard={DocumentCard} />
            ) : path.split('?')[0] === '/projects' && features.includes('projects') ? (
              <Projects epoch={epoch} captureRouteVisit={captureRouteVisit}
                startCreating={new URLSearchParams(path.split('?')[1]).get('new') === '1'} />
            ) : taskId && features.includes('tasks') ? (
              <TaskDetail key={taskId} id={taskId} epoch={detailVersion}
                canJoinDocument={canJoinTaskDocument} candidateVersion={candidateVersion} />
            ) : path.startsWith('/tasks') && features.includes('tasks') ? (
              <Tasks data={taskData} refresh={() => setTaskTick(n => n + 1)} />
            ) : (
              <Welcome capabilities={capabilities.value} tasks={taskData} documents={snapshot?.state?.documents}
                water={water} projects={snapshot?.state?.projects} captureRouteVisit={captureRouteVisit} />
            )}
            </div>
          </div>
        </div>
      </div>}

      {!servicePage && settingsSurface}
    </LocaleContext.Provider>
  )
}

const root = createRoot(document.getElementById('root'))
function Pairing() {
  const { t, lang } = workbenchLocale(null)
  useLayoutEffect(() => {
    document.documentElement.lang = lang
    document.title = t('ivoraige · Translation workbench')
  }, [lang])
  return <main style={{ maxWidth: 560, margin: '12vh auto', padding: 24 }} role="status">
    <h1>{t('Local authorization required')}</h1>
    <p>{t('Open the workbench from the ivoraige launcher to access documents, tasks and settings.')}</p>
  </main>
}
const pairing = <Pairing />
window.addEventListener('ivoraige:owner-lost', () => { clearOwnerSession(); root.render(pairing) })
bootstrapOwnerSession().then(result => {
  if (result.authorized && !settingsOnly) restoreTaskLocation(result.dataDomainRef)
  root.render(result.authorized ? <App dataDomainRef={result.dataDomainRef} ownerGeneration={result.generation} /> : pairing)
})
