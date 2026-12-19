import { UpdateNotice } from './update-notice.jsx'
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
import { Button, Empty, ErrorBox, Icon, kindNames, status, useMediaQuery, useRemote } from './ui.jsx'
import { Welcome } from './welcome.jsx'
import { useFirstRun } from './use-first-run.mjs'
import { editorService, FirstService } from './first-service.jsx'
import { IntroductionSettings, useDesktopTour } from './getting-started.jsx'
import { WorkbenchTour } from './workbench-tour.jsx'
import { OrdinaryTranslation } from './ordinary-translation.jsx'
import { DocumentTranslation } from './document-translation.jsx'
import { ProjectDocument } from './project-document-review.jsx'
import { projectWorkflowPath } from './project-workflow-state.mjs'
import { Projects, ProjectDetail } from './projects.jsx'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { Brand, WorkspaceNav } from './workspace-nav.jsx'
import { readPreference, writePreference } from './preferences.mjs'
import { defaultTranslationEntry, initialTranslationModel } from './translation-service-preferences.mjs'
import { DefaultPreviewSettings } from './translation-preview-settings.jsx'
import { clearEntryPreview, entryPreviewStorage, readEntryPreview, writeEntryPreview } from './preview-entry-consent.mjs'
import { bootstrapOwnerSession, ownerSessionLost, subscribeOwnerLoss } from './host-session.mjs'
import './watercolor.css'

const desktopView = new URLSearchParams(location.search).get('view')
const settingsOnly = desktopView === 'desktop-settings'
const route = () => {
  const path = hashRoute(location.hash)
  return settingsOnly && !isSettingsPath(path) ? '/settings' : path
}

function PdfCoverage({ coverage, warnings = [] }) {
  const { t } = useLocale()
  // Page diagnostics have their own source viewer. Callback counts are only
  // meaningful for captures which actually provide them.
  if (coverage?.pagesWithoutText) coverage = null
  if (!coverage && !warnings.length) return null
  const summary = coverage?.summary
  const callbackCount = summary?.callbackCount ?? coverage?.called ?? '—'
  const uncalledCount = summary?.uncalledCount ?? coverage?.uncalled?.length ?? '—'
  const auditOnlyLineCount = summary?.auditOnlyLineCount
  return (
    <div className="notice pdf-coverage">
      <strong>{t('PDF source coverage')}</strong>
      {coverage && (
        <>
          <p>
            {t('Captured {units} · Callbacks {calls} · Kept without a callback {kept} · Line audit {audit} · Empty {empty}', {
              units: summary?.unitCount ?? '—', calls: callbackCount, kept: uncalledCount,
              audit: auditOnlyLineCount ?? '—', empty: summary?.emptyUnitCount ?? '—',
            })}
          </p>
          <p>
            {t('Line audit and empty units can overlap with skipped units. Do not add these counts. Check the source and output even when the task succeeds.')}
          </p>
          <details>
            <summary>{t('View full coverage')}</summary>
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
          <a data-ui="text-link" href={`#${projectDocumentPath(projectId, documentId, { taskId: task.mode === 'direct' || task.fillMissing ? task.id : undefined })}`}>{t('Open document →')}</a>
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
        {!readOnly && !task.workflowAttempt && ['paused', 'failed'].includes(task.state) && task.kind !== 'import' && (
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
        {projectId && task.workflowAttempt && (
          <a data-ui="text-link" href={`#${projectWorkflowPath(projectId, { runId: task.workflowAttempt.runId })}`}>{t('Open workflow run')}</a>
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
  const [entryRefresh, reloadEntry] = useState(0)
  const entryWriteQueue = useRef(Promise.resolve())
  // Count queued writes before React commits the saving state to the controls.
  const pendingSettingsWrites = useRef(0)
  const beginSettingsWrite = useCallback(() => {
    pendingSettingsWrites.current++
    return () => { pendingSettingsWrites.current-- }
  }, [])
  const lost = useSyncExternalStore(subscribeOwnerLoss, ownerSessionLost)
  const [connected, setConnected] = useState(false)
  const [theme, setTheme] = useState(() => readPreference('ivoraige.theme') || 'system')
  const [globe, setGlobe] = useState(() => {
    const value = readPreference('ivoraige.language-globe')
    return ['off', 'static'].includes(value) ? value : 'animated'
  })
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
    beginSettingsWrite,
  })
  const { t, eventText } = locale
  const features = capabilities.value?.features || []
  const hasTasks = !settingsOnly && features.includes('tasks')
  const ordinarySettingsVersion = JSON.stringify([settingsTick, snapshot?.generation,
    snapshot?.state?.settings?.filter(({ namespace }) => ['llm-pi-ai', 'ivoraige-model', 'ivoraige-credentials'].includes(namespace))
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
  const first = useFirstRun({ disabled: lost, settingsOnly, path: locationState.path, capabilities,
    subscriptionId: snapshot?.subscriptionId,
    taskData, hasTasks, beginSettingsWrite,
    revision: JSON.stringify([taskVersion, snapshot?.state?.settings?.find(row => row.namespace === 'ivoraige-first-run')?.revision]) })
  // The shell stays inert until the tour unmounts. A frame scheduled
  // from the closing button can fire before React commits that change.
  const focusAfterTour = useRef(null)
  useLayoutEffect(() => {
    if (first.tour || !focusAfterTour.current) return
    const selector = focusAfterTour.current
    focusAfterTour.current = null
    document.querySelector(selector)?.focus({ preventScroll: true })
  }, [first.tour])
  const projectLocation = projectLocationFromPath(path)
  const directDocument = !settingsOnly && Boolean(projectLocation?.documentId && !projectLocation.review)
  const ordinaryEditor = !settingsOnly && path === '/translate'
  const sampleRequested = useRef(false)
  useEffect(() => { sampleRequested.current = false }, [ordinaryEditor])
  const hasOrdinarySettings = capabilities.value?.operations?.some(op => op.id === 'getSettings' && op.available)
  const hasPreviewSettings = ['getOrdinaryPreview', 'ordinaryPreview']
    .every(id => capabilities.value?.operations?.some(op => op.id === id && op.available))
  const canChooseService = hasOrdinarySettings && features.includes('translation-run-overrides')
  const supportsEntryPreference = ['getTranslationEntry', 'updateTranslationEntry']
    .every(id => capabilities.value?.operations?.some(op => op.id === id && op.available))
  const translationSettingsPage = isTranslationSettings(locationState.path)
  const readIntroduction = first.available && !settingsOnly && (isServicePath(locationState.path) ||
    (locationState.path === '/' && first.progress?.checklist !== 'hidden' && !first.initial && !first.step))
  const readOrdinarySettings = hasOrdinarySettings && (ordinaryEditor || directDocument || translationSettingsPage || readIntroduction)
  const translationModels = useRemote(() => readOrdinarySettings ?
    api('/settings/modelconfig').then(value => ({ settings: value.settings, version: ordinarySettingsVersion })) :
    Promise.resolve(null), [readOrdinarySettings, ordinarySettingsVersion])
  const modelReadCurrent = translationModels.value?.version === ordinarySettingsVersion
  const translationSettings = { value: modelReadCurrent ? translationModels.value.settings : null,
    error: translationModels.error, loading: !!readOrdinarySettings &&
      (translationModels.loading || !modelReadCurrent && !translationModels.error) }
  const homeGlobe = !settingsOnly && path === '/' && (globe !== 'off' || !!first.step)
  const readEntryPreference = supportsEntryPreference && (ordinaryEditor || directDocument || translationSettingsPage || homeGlobe || readIntroduction)
  const entrySettingsVersion = JSON.stringify([snapshot?.generation,
    snapshot?.state?.settings?.find(({ namespace }) => namespace === 'ivoraige-translation-entry')?.revision])
  const entryRequest = useMemo(() => readEntryPreference ? {} : null,
    [readEntryPreference, ordinaryEditor, projectLocation?.documentId, entrySettingsVersion, entryRefresh])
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
  const service = editorService({ settings: translationSettings.value, preference: translationPreference,
    overrides: canChooseService, capabilities: capabilities.value, loading: entryPending || translationSettings.loading,
    error: entryReadError || entryWriteError || translationSettings.error })
  function updateTranslationPreference(patch) {
    if (!supportsEntryPreference) return
    revokeEntryPreview(previewEntryGrant)
    const finishWrite = beginSettingsWrite()
    setEntryWrites(count => count + 1)
    setEntryWriteError('')
    // Keep rapid editor selections ordered, including a read on re-entry.
    const write = entryWriteQueue.current.then(() => api('/settings/translation-entry', { method: 'PATCH', body: patch }))
    entryWriteQueue.current = write.catch(() => {})
    void write.then(result => {
      if (latestEntryRequest.current === entryRequest)
        entryPreference.setValue({ request: entryRequest, preference: result.preference })
    }, error => setEntryWriteError(error.message)).finally(() => {
      setEntryWrites(count => count - 1)
      finishWrite()
    })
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
  const [pendingConfirmation, setConfirmation] = useState(null)
  const confirmation = pendingConfirmation
    ? (pendingConfirmation.message ?? t('Discard unsaved settings and leave?'))
    : null
  const confirmationRef = useRef(null)

  const confirmDiscard = useCallback(
    message =>
      new Promise(resolve => {
        if (confirmationRef.current) {
          resolve(false)
          return
        }
        confirmationRef.current = resolve
        setConfirmation({ message })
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
    if (confirmationRef.current || guardRef.current.busy || pendingSettingsWrites.current) return false
    return (!guardRef.current.dirty || await confirmDiscard()) && !pendingSettingsWrites.current
  }, [confirmDiscard])

  const allowWorkspaceExit = useCallback((current, next) =>
    current.background === next.background || !workspaceDirty.current ||
    window.confirm(eventText('Discard unsaved text and leave?')), [eventText])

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
      return true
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
    writePreference('ivoraige.language-globe', globe)
  }, [globe])

  useEffect(() => {
    const readChange = event => {
      if (event.key === 'ivoraige.theme' && ['system', 'dark', 'light'].includes(event.newValue)) setTheme(event.newValue)
      if (event.key === 'ivoraige.language-globe' && ['off', 'animated', 'static'].includes(event.newValue)) setGlobe(event.newValue)
    }
    window.addEventListener('storage', readChange)
    return () => window.removeEventListener('storage', readChange)
  }, [])

  useEffect(() => {
    const guardClose = event => {
      if (!guardRef.current.dirty && !guardRef.current.busy && !workspaceDirty.current && !pendingSettingsWrites.current) return
      event.preventDefault()
      // The desktop asks before destroying a native view. A queued save cannot be discarded.
      if (event instanceof CustomEvent && event.detail) {
        event.detail.busy ||= !!(guardRef.current.busy || pendingSettingsWrites.current)
      }
      event.returnValue = true
    }
    window.addEventListener('beforeunload', guardClose)
    return () => window.removeEventListener('beforeunload', guardClose)
  }, [])

  useEffect(() => {
    writePreference('ivoraige.sidebar', collapsed ? 'collapsed' : 'expanded')
  }, [collapsed])

  useEffect(() => {
    if (lost) return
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
  }, [lost])

  const pages = [
    ['/', t('Home'), 'home'],
    ...(capabilities.value ? [['/translate', t('Text translation'), 'doc']] : []),
    ...(features.includes('projects') ? [['/projects', t('Projects'), 'book']] : []),
    ...(settingsPages.some(page => page.id === 'models') ? [['/services', t('Services'), 'model']] : []),
    ...(capabilities.value?.plugins?.length ? [['/plugins', t('Plugins'), 'book']] : []),
  ]

  useEffect(() => {
    const key = e => {
      if (first.initial || first.step || first.tour || settingsOpen || document.querySelector('dialog[open]')) return
      if (!(e.ctrlKey || e.metaKey) || !/^\d$/.test(e.key)) return
      const item = pages[Number(e.key) - 1]
      if (item) {
        e.preventDefault()
        navigate(item[0])
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [pages.map(p => p[0]).join(','), settingsOpen, first.initial, first.step, first.tour])

  // Keep the same editor and its unload guards mounted. Re-pairing is an
  // explicit launcher action, never a reason to copy drafts to another owner.
  const sessionError = lost ? t('Authorization expired. Copy unsaved changes. Reopen from the launcher or run ivoraige web for the same data directory. Check saved work before retrying.') : ''
  const connection = <span className={`connection ${connected && !lost ? 'online' : 'offline'}`} role="status">
    {lost ? t('Local authorization required') : connected ? t('Connected') : t('Connecting')}
  </span>

  const redirectingLegacyPlugin = catalogExists.current && canonicalPluginPath(locationState.path) !== locationState.path
  const retryEntry = () => { setEntryWriteError(''); reloadEntry(n => n + 1) }
  const firstService = { service, settings: translationSettings.value, beginSettingsWrite, refresh() {
    if (entryReadError || entryWriteError) retryEntry()
    refreshCapabilities()
  } }
  const replay = useDesktopTour(desktopView, dataDomainRef, ownerGeneration, async () => {
    if (!first.available || first.busy || first.initial || first.step || first.tour) return false
    if (locationState.path === '/' || await moveSettings('/')) return first.open(false, true)
    return false
  })
  const trySample = async () => {
    sampleRequested.current = true
    if (!await moveSettings('/translate')) sampleRequested.current = false
  }
  const settingsSurface = settingsOpen && !pluginPage && !redirectingLegacyPlugin ? (
        <SettingsWindow
          introduction={<IntroductionSettings first={first} onTour={replay} standalone={settingsOnly} />}
          touring={!!first.tour}
          serviceOffer={!first.tour && first.available ? <FirstService {...firstService} /> : null}
          beginSettingsWrite={beginSettingsWrite}
          runtime={settingsRuntime}
          path={locationState.path}
          appearance={<AppearanceSettings {...{ theme, setTheme, globe, setGlobe }} />}
          entries={<EntrySettings beginSettingsWrite={beginSettingsWrite}
            version={JSON.stringify([snapshot?.generation, snapshot?.subscriptionId, snapshot?.state?.entries?.revision])} />}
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
            error: sessionError || capabilities.error || settingsError,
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
      {first.initial && <div className="setup-loading">
        <Button variant="quiet" onClick={() => first.close()}>{t('Open workbench')}</Button>
      </div>}
      {!settingsOnly && <div className={`app-shell ${collapsed ? 'collapsed' : ''}`}>
        <aside className="sidebar" inert={first.initial || first.step ? '' : undefined}>
          <Brand />
          <WorkspaceNav pages={pages} path={resourceEntry} active={active} />
          <div className="sidebar-bottom">
            <UpdateNotice />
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
            {(sessionError || capabilities.error) && <ErrorBox message={sessionError || capabilities.error} />}
            {servicePage && settingsSurface}
            {pluginPage && <PluginCatalog key={canonicalPluginPath(locationState.path).split('?')[0]}
              path={canonicalPluginPath(locationState.path)} capabilities={capabilities.value}
              api={api} Button={Button} ErrorBox={ErrorBox} refreshCapabilities={refreshCapabilities}
              refreshKey={capabilityTick} onGuardChange={onGuardChange}
              confirmation={confirmation} answerConfirmation={answerConfirmation} />}
            <div className="workspace-view" hidden={hideWorkspace}>
            {path === '/translate' ? (
              <OrdinaryTranslation trySample={sampleRequested.current} capabilities={capabilities.value} dataDomainRef={dataDomainRef}
                settingsVersion={ordinarySettingsVersion} projectCandidateVersion={candidateVersion}
                settings={translationSettings} servicePreference={translationPreference}
                servicePreferenceLoading={entryPending} servicePreferenceError={entryWriteError || entryReadError}
                updateServicePreference={updateTranslationPreference}
                previewSettingsTarget={previewSettingsTarget} interactive={!settingsOpen}
                entryPreviewGrant={previewEntryGrant} revokeEntryPreview={revokeEntryPreview}
                onWorkspaceDirtyChange={onWorkspaceDirtyChange} />
            ) : projectLocation?.documentId && features.includes('projects') && features.includes('workbench') ? (
              projectLocation.review ? <ProjectDocument key={JSON.stringify([projectLocation.projectId, projectLocation.documentId, projectLocation.directTaskId, projectLocation.reviewTarget])}
                location={projectLocation} epoch={epoch} interactive={!settingsOpen} dataDomainRef={dataDomainRef}
                capabilities={capabilities.value} onWorkspaceDirtyChange={onWorkspaceDirtyChange} PdfCoverage={PdfCoverage} TaskCard={TaskCard}
                requestedUnit={new URLSearchParams(path.split('?')[1]).get('unit')} /> :
              <div className="project-document-surface">
                <DocumentTranslation key={JSON.stringify([projectLocation.projectId, projectLocation.documentId, projectLocation.directTaskId])}
                  epoch={epoch} interactive={!settingsOpen} dataDomainRef={dataDomainRef}
                  onWorkspaceDirtyChange={onWorkspaceDirtyChange} PdfCoverage={PdfCoverage} TaskCard={TaskCard}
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
                captureRouteVisit={captureRouteVisit} epoch={epoch} path={path} capabilities={capabilities.value}
                interactive={!settingsOpen && !hideWorkspace} onWorkspaceDirtyChange={onWorkspaceDirtyChange}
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
                first={first} beginSettingsWrite={beginSettingsWrite}
                introduction={{ service, services: pages.some(([page]) => page === '/services'), onTry: trySample }}
                entry={{ enabled: supportsEntryPreference, loading: entryLoading, saving: entryWrites > 0,
                  error: entryReadError || entryWriteError, change: updateTranslationPreference,
                  retry: retryEntry }}
                globe={globe} languages={entryPreference.value?.preference?.languages ?? translationPreference.languages}
                paused={settingsOpen || hideWorkspace || !!first.tour}
                projects={snapshot?.state?.projects} captureRouteVisit={captureRouteVisit} />
            )}
            </div>
          </div>
        </div>
      </div>}

      {!servicePage && settingsSurface}
      {first.tour && <WorkbenchTour first={first} pages={pages} path={locationState.path} focusOnExit={focusAfterTour}
        move={moveSettings} serviceProps={firstService} />}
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
    <p>{t('Connection interrupted? Retry here. If pairing expired, reopen from the launcher or run ivoraige web for the same data directory.')}</p>
    <Button style={{ minHeight: 44 }} onClick={() => location.reload()}>{t('Retry')}</Button>
  </main>
}
const pairing = <Pairing />
bootstrapOwnerSession().then(result => {
  if (result.authorized && !settingsOnly) {
    if (desktopView === 'settings') history.replaceState(history.state, '', '/#/settings')
    else restoreTaskLocation(result.dataDomainRef)
  }
  root.render(result.authorized ? <App dataDomainRef={result.dataDomainRef} ownerGeneration={result.generation} /> : pairing)
})
