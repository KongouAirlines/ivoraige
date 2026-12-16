import { useLocale } from './interface-locale.jsx'
import { projectWorkflowPath } from './project-workflow-state.mjs'
import { ProjectPdfTools } from './project-pdf-tools.jsx'
import { DocumentTerms, useDocumentTerms } from './document-terms.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { allPages, api, query } from './client.mjs'
import { projectDocumentPath, projectPath, projectTaskPath } from './navigation.mjs'
import { Button, ErrorBox, Icon, Select, status, useRemote } from './ui.jsx'
import { modelReference, serviceKey, translationServiceChoices, translationServiceLabel } from './translation-service-preferences.mjs'
import { translationLanguages } from '../src/translation-languages.mjs'
import { DocumentSegment } from './document-segment.jsx'
import { DocumentChecks } from './document-checks.jsx'
import { continuedTable, DocumentTable } from './document-table.jsx'
import { Workbench } from './project-document-review.jsx'
import { readPreference, writePreference } from './preferences.mjs'
import './document-translation.css'

const enc = encodeURIComponent
const languages = translationLanguages.map(([code]) => code)
const pageSize = 50
const active = new Set(['queued', 'running'])
const retryable = new Set(['paused', 'failed'])
const post = (path, body) => api(path, { method: 'POST', body })
const layoutNotes = new Map([
  ['pdf_layout_outside_page', 'Text may extend beyond the page.'],
  ['pdf_layout_image_text', 'An image may overlap text.'],
  ['pdf_layout_text_overlap', 'Text may overlap other text.'],
  ['pdf_inspection_partial', 'Some layout checks could not be completed.'],
  ['pdf_layout_scaled', 'Some blocks were scaled to fit the source layout.'],
  ['pdf_layout_font_exception', 'The size of a heading was adjusted locally.'],
  ['pdf_layout_small_text', 'Some text is smaller than 6 pt. Check the exported PDF.'],
  ['pdf_layout_approximate', 'Some positions are approximate. Check grouped items.'],
  ['pdf_title_clearance_unavailable', 'A heading may be close to adjacent text.'],
  ['pdf_title_geometry_conflict', 'Check a possible overlap near a heading.'],
  ['pdf_unrecognized_page_image', 'An unrecognized page was retained as an image.'],
  ['pdf_drawing_layer_incomplete', 'Some source drawings could not be restored.'],
  ['pdf_font_fallback', 'A fallback font was used. Check special characters.'],
  ['pdf_figure_label_source', 'Some figure labels could not be placed safely. The original labels were kept.'],
  ['pdf_table_fallback', 'A table used a fallback. Check its content against the original.'],
  ['pdf_formula_fallback', 'Check formulas displayed using a fallback.'],
  ['pdf_formula_clearance_unavailable', 'Check spacing around a formula.'],
  ['pdf_table_clearance_unavailable', 'Check spacing around a table.'],
  ['pdf_layout_visual_fallback', 'A visual region was rebuilt from its contents.'],
  ['pdf_layout_reflow_fallback', 'Some content was reflowed. Check pagination.'],
  ['pdf_duplicate_anchor', 'Check destinations for repeated link anchors.'],
  ['pdf_layout_placeholder', 'A block could not be rendered. Check the original.'],
  ['pdf_content_placeholder', 'A block could not be rendered. Check the original.'],
])

function DocumentNotes({ warnings, exported = false }) {
  const { t, number, lang } = useLocale()
  if (!warnings?.length) return null
  const describe = message => {
    const paged = /^(.*): ([0-9, –…()]+)$/.exec(message)
    if (paged) {
      const pages = lang === 'zh-CN' ? paged[2].replaceAll(', ', '、') : paged[2]
      return t(/^\d+$/.test(pages) ? 'Page {pages} · {note}' : 'Pages {pages} · {note}',
        { pages, note: t(layoutNotes.get(paged[1]) ?? paged[1]) })
    }
    return t(layoutNotes.get(message) ?? message)
  }
  return <details className="document-notes">
    <summary>{t(exported ? 'Layout notes ({count})' : 'Import notes ({count})', { count: number(warnings.length) })}</summary>
    <ul>{warnings.map((warning, index) => <li key={index}>{describe(warning)}</li>)}</ul>
  </details>
}

const failureReasons = {
  'request-envelope': 'The model returned the request instead of a translation.',
  'placeholder-mismatch': 'The translation changed protected placeholders.',
  'model-failure': 'The translation service failed for this segment.',
  'context-echo': 'The model repeated context instead of translating this segment.',
}
const isFailed = decision => decision?.type === 'keepOriginal' && !!decision.reason && decision.reason !== 'not-needed'
function SegmentWarning({ row, table }) {
  const { t, number, lang } = useLocale()
  const next = useRef(0)
  function locate(event) {
    const cells = event.currentTarget.closest('article').querySelectorAll('.document-table-kept')
    if (!cells.length) return
    const cell = cells[next.current++ % cells.length]
    cell.focus({ preventScroll: true })
    cell.scrollIntoView?.({ block: 'center', inline: 'center' })
  }
  const cells = /^Table cells kept the original text: (.+)$/.exec(row.warning)
  const page = row.unit.locator?.pageIndex
  const paged = cells?.[1].startsWith('P')
  const locations = cells?.[1].replace(/(?:P(\d+))?R(\d+)C(\d+)/g, (_, p, r, c) => {
    const pos = { row: number(Number(r)), column: number(Number(c)) }
    return p ? t('page {page}, row {row}, column {column}', { ...pos, page: number(Number(p)) })
      : t('row {row}, column {column}', pos)
  })
  const note = cells ? t('Check original values kept at {cells}. Count the header as row 1.',
    { cells: lang === 'zh-CN' ? locations.replaceAll(', ', '、') : locations }) : t(row.warning)
  return <p className="direct-result-failure">{Number.isInteger(page) && !paged ?
    t('Page {pages} · {note}', { pages: number(page + 1), note }) : note}
    {table?.kept.size > 0 && <Button variant="quiet" onClick={locate}>
      {table.kept.size > 1 ? t('Find next kept value') : t('Find kept value')}
    </Button>}
  </p>
}
function chineseScript(code) {
  try {
    const locale = new Intl.Locale(code)
    return locale.language === 'zh' ? locale.maximize().script : null
  } catch { return null }
}
function sameTranslationLanguage(source, target) {
  const script = chineseScript(source)
  return source === target || Boolean(script && source !== 'zh' && script === chineseScript(target))
}

function useTask(path, refresh, revision, synchronized, { canResume = false } = {}) {
  const [value, setValue] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (!path) return
    let stopped = false, timer
    setError(null)
    async function read() {
      try {
        const { task } = await api(path)
        if (stopped) return
        setValue({ path, task })
        setError(null)
        // Synchronized windows get a scoped revision from the owner stream;
        // poll only when it is unavailable, and less often for resumable jobs.
        if (!synchronized && (active.has(task.state) || canResume && retryable.has(task.state)))
          timer = setTimeout(read, active.has(task.state) ? 450 : 1500)
      } catch (failure) { if (!stopped) setError({ path, message: failure.message }) }
    }
    void read()
    return () => { stopped = true; clearTimeout(timer) }
  }, [path, refresh, revision, synchronized, canResume])
  return { task: path && value?.path === path ? value.task : null, error: path && error?.path === path ? error.message : null }
}

export function DocumentTranslation({ epoch, interactive, dataDomainRef, onWorkspaceDirtyChange,
  PdfCoverage, TaskCard, projectId, docId, taskId: requestedTaskId, capabilities,
  onTask, captureRouteVisit, settings, servicePreference, servicePreferenceLoading, servicePreferenceError,
  updateTranslationPreference, taskState, taskStateSynchronized = false }) {
  const { t, date, languageName, number, lang } = useLocale()
  const has = id => capabilities?.operations?.some(op => op.id === id && op.available)
  const path = '/documents/' + enc(docId)
  const projectTask = id => projectTaskPath(projectId, id)
  const canUseOverrides = has('getSettings') && capabilities?.features?.includes('translation-run-overrides')
  const [choice, setChoice] = useState(null)
  const serviceChoices = canUseOverrides ? translationServiceChoices(settings?.value) : []
  const defaultService = settings?.value?.selected
  const chosenService = canUseOverrides ? serviceChoices.find(row => row.key === choice) : defaultService
  useEffect(() => {
    if (!canUseOverrides || choice !== null || settings?.loading || !settings?.value || servicePreferenceLoading) return
    const initial = servicePreference?.mode === 'fixed' ? servicePreference.fixed : servicePreference?.last ?? defaultService
    setChoice(servicePreferenceError ? '' : serviceKey(initial))
  }, [canUseOverrides, choice, settings?.loading, settings?.value, servicePreference, servicePreferenceLoading, servicePreferenceError, defaultService])
  const supportsCurrent = capabilities?.features?.includes('current-translation')
  const supportsBatch = capabilities?.features?.includes('draft-batch-retry')
  const targetKey = dataDomainRef && 'ivoraige.document.language.' + JSON.stringify([dataDomainRef, projectId, docId])
  const [chosenTarget, setTarget] = useState('')
  const [recentTarget] = useState(() => {
    if (!targetKey) return ''
    const saved = readPreference(targetKey)
    if (saved) return saved
    try {
      const review = JSON.parse(readPreference('ivoraige.review.' + JSON.stringify([dataDomainRef, projectId, docId])))
      return typeof review?.targetLang === 'string' ? review.targetLang : ''
    } catch { return '' }
  })
  const [started, setStarted] = useState(null)
  const [legacyBatch, setLegacyBatch] = useState(null)
  const [termsOpen, setTermsOpen] = useState(false)
  const [withContext, setWithContext] = useState(true)
  const [editing, setEditing] = useState(null)
  // A preference refresh in a different window must not unmount this draft.
  // Keep its language for this edit only. An automatic choice stays automatic.
  const termTarget = editing?.termTarget
  const target = termTarget || chosenTarget
  const [review, setReview] = useState(null)
  const [notice, setNotice] = useState(null)
  const [exportTaskId, setExportTaskId] = useState('')
  const [output, setOutput] = useState('')
  const [page, setPage] = useState({ taskId: '', cursors: [], jumped: false })
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [blockedRetry, setBlockedRetry] = useState(null)
  const [complaint, setComplaint] = useState('')
  const running = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const metadata = useRemote(() => api(path), [path, tick])
  const document = metadata.value?.document
  const owned = document?.id === docId && document?.projectId === projectId
  // Changes in other documents must not reload this page or the editor.
  const translationStates = supportsCurrent && taskState && JSON.stringify(taskState.tasks
    .filter(row => row.docId === docId && row.kind === 'translate')
    .map(row => [row.id, row.state]))
  const history = useRemote(() => owned && has('listTasks')
    ? allPages('/tasks', { docId, kind: 'translate' }).then(list => list.filter(task =>
      task.docId === docId && (!task.projectId || task.projectId === projectId) && (task.mode === 'direct' || task.fillMissing || task.termRefresh)))
    : Promise.resolve(owned ? [] : null), [owned, has('listTasks'), docId, tick, translationStates])
  const historical = history.value?.filter(row => row.mode === 'direct') ?? []
  const selectedTarget = target || recentTarget
  const last = history.value?.findLast(row => !supportsCurrent || (row.fillMissing || row.termRefresh) &&
    (!selectedTarget || row.targetLang === selectedTarget))
  // Follow a new task immediately, before its admission reaches task history.
  const translationTaskId = started || requestedTaskId || last?.id || ''
  useEffect(() => {
    if (started && !requestedTaskId && history.value?.some(row => row.id === started)) setStarted(null)
  }, [started, requestedTaskId, history.value])
  const loadingHistory = owned && !requestedTaskId && !history.value && !history.error
  const taskRevision = id => taskState && JSON.stringify([
    taskState.generation, taskState.tasks.find(row => row.id === id),
  ])
  const translation = useTask(owned && translationTaskId ? projectTask(translationTaskId) : null,
    tick, taskRevision(translationTaskId), taskStateSynchronized && !!taskState, { canResume: true })
  const job = translation.task?.id === translationTaskId && translation.task.docId === docId &&
    (!translation.task.projectId || translation.task.projectId === projectId) &&
    (translation.task.mode === 'direct' || translation.task.fillMissing || translation.task.termRefresh) ? translation.task : null
  const currentView = supportsCurrent && (!requestedTaskId || !!started || job?.fillMissing || job?.termRefresh)
  const exportJob = useTask(owned && exportTaskId ? projectTask(exportTaskId) : null,
    tick, taskRevision(exportTaskId), taskStateSynchronized && !!taskState)
  const waiting = !!legacyBatch || !!translationTaskId && (!translation.task && !translation.error || !!job && (active.has(job.state) || job.state === 'paused'))
  const savedTargets = document?.savedTargetLanguages ?? []
  const preferred = (requestedTaskId || waiting ? job?.targetLang : null) || recentTarget || last?.targetLang || savedTargets[0] ||
    historical.at(-1)?.targetLang || servicePreference?.languages?.target || 'zh-CN'
  // Plain zh has no script information. Keep explicit user choices.
  const sameDefault = sameTranslationLanguage(document?.language, preferred) ||
    document?.language === 'zh' && !requestedTaskId && !recentTarget && !last && !savedTargets.length && !historical.length && Boolean(chineseScript(preferred))
  const targetLang = target || (sameDefault ? '' : preferred)
  const sameLanguage = targetLang && sameTranslationLanguage(document?.language, targetLang)
  const resultId = currentView ? owned && targetLang && !sameLanguage && !loadingHistory && (target || !servicePreferenceLoading) ? 'current.' + targetLang : '' :
    job?.mode === 'direct' && job.state === 'succeeded' ? job.id : ''
  const activeCursors = resultId && resultId === page.taskId ? page.cursors : []
  const cursor = activeCursors.at(-1)
  const aroundUnitId = currentView && page.taskId === resultId ? page.aroundUnitId : undefined
  const progress = currentView ? job?.progress?.done : undefined
  const result = useRemote(() => {
    if (!resultId || review) return Promise.resolve(null)
    const url = currentView ? path + '/units' + query({ view: 'current', targetLang, limit: pageSize, cursor, aroundUnitId }) :
      path + '/direct-translations/' + enc(resultId) + '/units' + query({ limit: pageSize, cursor })
    return api(url).then(data => ({ ...data, resultId, cursor, aroundUnitId,
      completedTask: job?.state === 'succeeded' ? job.id : null }))
  }, [resultId, path, cursor, aroundUnitId, tick, progress, job?.id, job?.state, translationStates, review])
  const shown = result.value?.resultId === resultId && result.value?.cursor === cursor &&
    result.value?.aroundUnitId === aroundUnitId ? result.value : null
  const savedExports = useRemote(() => owned && resultId && has('listArtifacts')
    ? allPages(path + '/artifacts').then(items => ({ run: resultId, items: items.filter(item => currentView ?
      item.contentMode === 'current-translation' && item.targetLang === targetLang : item.translationTaskId === resultId).reverse() }))
    : Promise.resolve(null), [owned, resultId, has('listArtifacts'), path, exportJob.task?.state, tick])
  const files = savedExports.value?.run === resultId ? savedExports.value.items : []
  // Replaying a frozen snapshot creates a distinct file. Show the most
  // recent download per format, retaining every copy in export history.
  const latestFiles = [], earlierFiles = []
  for (const file of files) {
    if (file.snapshotId === files[0].snapshotId && !latestFiles.some(item => item.format === file.format))
      latestFiles.push(file)
    else earlierFiles.push(file)
  }
  function downloadLinks(items) {
    return <ul className="direct-export-links" aria-label={t('Translation files')}>{items.map(item =>
      <li key={item.id}><a data-ui="text-link" href={'/api/artifacts/' + enc(item.id) + '/download'}>{t('Download {format} · {date}',
        { format: item.format.toUpperCase(), date: date(item.createdAt) })}</a>
        <DocumentNotes warnings={item.warnings} exported />
      </li>)}</ul>
  }
  const exportOutputs = shown?.outputFormats ?? []
  const format = [output, document?.format, 'md'].find(value => value && exportOutputs.includes(value)) ?? exportOutputs[0]
  const coverage = shown?.coverage
  const formatsReady = Boolean(shown && !result.error && format)
  const canExport = formatsReady && !editing && !busy && !result.loading && (!currentView ||
    !waiting && !coverage?.missing && !coverage?.outdated) &&
    !(exportTaskId && (!exportJob.task || active.has(exportJob.task.state)) && !exportJob.error)
  const groups = shown?.retryGroups ?? []
  const gaps = coverage && coverage.missing + coverage.failed - groups.reduce((count, group) => count + group.count, 0)
  const showStart = !(waiting && (job?.batchRetry || job?.termRefresh)) && (!currentView || !coverage || gaps > 0 || waiting)
  const includeTerms = currentView && !!resultId && has('inspectDocumentTerms') && !review
  const terms = useDocumentTerms({ projectId, docId, targetLang, enabled: includeTerms && termsOpen, waiting,
    revision: JSON.stringify([tick, job?.id, job?.state, translationStates]) })
  const canSetContext = capabilities?.features?.includes('document-context') && document?.translatableCount >= 3 && shown?.canSetContext
  const refreshable = terms.report?.refresh.count > 0 && capabilities?.features?.includes('document-term-refresh')
  const canRetry = !busy && !editing && !waiting && !result.loading && !result.error
  const prior = currentView && gaps > 0 && !notice?.applied && !waiting && has('applyDirectTranslation') &&
    historical.findLast(row => row.targetLang === targetLang && row.state === 'succeeded')
  const canStart = owned && !loadingHistory && !waiting && !busy && !editing && targetLang && !sameLanguage &&
    document.translatableCount > 0 && has('translate') && (currentView ? gaps > 0 && !result.error :
      !supportsCurrent && has('listDirectTranslationUnits')) &&
    (!canUseOverrides || !!chosenService) && !(has('getSettings') && (settings?.loading || settings?.error || settings?.value && !chosenService))
  function rememberLanguage(value) {
    setTarget(value)
    if (targetKey) writePreference(targetKey, value)
  }
  useEffect(() => {
    if (!currentView || review) return
    const refresh = () => setTick(value => value + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [currentView, review])

  async function perform(action) {
    if (running.current) return
    running.current = true
    setBusy(true); setComplaint('')
    const current = captureRouteVisit?.() ?? (() => alive.current)
    try { await action(current) }
    catch (failure) { if (current()) setComplaint(failure.message) }
    finally { running.current = false; if (alive.current) setBusy(false) }
  }
  function start(retryFailedFrom, unitId, remaining = [], termPreviewKey, confirmedUnitIds) {
    const background = supportsBatch && remaining.length > 0
    if (prior && !retryFailedFrom && !termPreviewKey && !window.confirm(t('Translate without using the previous result? This may incur charges for text you have already translated.'))) return
    setBlockedRetry(null)
    void perform(async current => {
      let taskId
      try { ({ taskId } = await post(path + '/translate', {
        targetLang: currentView ? targetLang : job?.targetLang ?? targetLang,
        ...(termPreviewKey ? { mode: 'careful', termPreviewKey } :
          currentView ? { mode: 'careful', fillMissing: true } : { mode: 'direct' }),
        ...(!termPreviewKey && !retryFailedFrom && canSetContext && withContext
          ? { documentContext: true } : {}),
        ...(background ? { retryFailedTaskIds: [retryFailedFrom, ...remaining] } :
          retryFailedFrom ? { retryFailedFrom, ...(unitId ? { unitIds: [unitId] } : {}) } :
          canUseOverrides && chosenService ? { modelRef: modelReference(chosenService) } : {}),
        ...(confirmedUnitIds ? { unitIds: confirmedUnitIds } : {}),
      })) } catch (error) {
        if (current() && error.details?.reason === 'blocked-retry-segments')
          setBlockedRetry({ retryFailedFrom, remaining, path, resultId, ...error.details })
        else throw error
        return
      }
      if (current()) {
        setExportTaskId('')
        if (currentView) {
          rememberLanguage(targetLang)
          setStarted(taskId)
          setLegacyBatch(!background && remaining.length ? { taskId, remaining } : null)
          setNotice(null)
          setTick(value => value + 1)
        } else onTask?.(taskId)
      }
    })
  }
  // Older hosts accept only one source task per request.
  useEffect(() => {
    if (!legacyBatch || busy || running.current) return
    if (translation.error || result.error || !currentView || translationTaskId !== legacyBatch.taskId ||
        job && !active.has(job.state) && !['paused', 'succeeded'].includes(job.state)) {
      setLegacyBatch(null)
      return
    }
    if (job?.state !== 'succeeded' || shown?.completedTask !== legacyBatch.taskId || result.loading || editing || review) return
    const pending = legacyBatch.remaining.filter(id => groups.some(group => group.taskId === id))
    setLegacyBatch(null)
    if (pending.length) start(pending[0], undefined, pending.slice(1))
  }, [legacyBatch, busy, translation.error, result.error, currentView, translationTaskId, job, shown, result.loading, editing, review])
  function applyHistory(run) {
    void perform(async current => {
      const summary = await post('/operations/applyDirectTranslation', {
        docId, projectId, targetLang: run.targetLang, translationTaskId: run.id,
      })
      if (!current()) return
      rememberLanguage(run.targetLang)
      setNotice({ applied: run.id, added: summary.added, outdated: summary.outdated })
      setTick(value => value + 1)
    })
  }
  function control(action) {
    void perform(async current => {
      await post('/tasks/' + enc(job.id) + '/' + action, {})
      if (current()) setTick(value => value + 1)
    })
  }
  function exportResult() {
    void perform(async current => {
      const { taskId } = await post(path + '/export', currentView ?
        { contentMode: 'current-translation', targetLang, outputs: [{ format }] } :
        { contentMode: 'direct-translation', translationTaskId: resultId, targetLang: job.targetLang, outputs: [{ format }] })
      if (current()) setExportTaskId(taskId)
    })
  }
  const retry = () => setTick(value => value + 1)
  const failuresOnPage = shown?.items?.filter(item => isFailed(item.decision)) ?? []
  const firstFailureOnPage = failuresOnPage[0]?.unit?.id
  const documentView = useRef(null)
  const focusedPage = useRef(null)
  useEffect(() => {
    if (!shown || focusedPage.current === page || page.taskId !== resultId || review) return
    focusedPage.current = page
    if (page.focusFailure && firstFailureOnPage) {
      focusFailure()
      return
    }
    const article = [...(documentView.current?.querySelectorAll('article') ?? [])]
      .find(el => el.dataset.unitId === aroundUnitId) ?? documentView.current?.firstElementChild
    article?.scrollIntoView?.({ block: aroundUnitId ? 'center' : 'start' })
    article?.querySelector('button.draft-text, .draft-table .draft-row-tools button')?.focus({ preventScroll: true })
  }, [page, shown, aroundUnitId, firstFailureOnPage, resultId, review])
  function focusFailure() {
    const segment = documentView.current?.querySelector('.direct-result-failed')
    segment?.scrollIntoView?.({ block: 'center' })
    segment?.focus({ preventScroll: true })
  }
  function jumpToFailure() {
    if (firstFailureOnPage) return focusFailure()
    const cursor = shown?.firstFailureCursor
    if (cursor != null && cursor !== activeCursors.at(-1))
      setPage({ taskId: resultId, cursors: [cursor], jumped: true, focusFailure: true })
  }
  const reviewHref = '#' + projectDocumentPath(projectId, docId, {
    review: true, taskId: currentView ? undefined : resultId || requestedTaskId || last?.id,
    target: currentView ? targetLang : resultId ? job.targetLang : undefined,
  })
  function openReview(unit) {
    if (editing || busy) return
    setReview({ unit, targetLang })
  }
  const links = <nav className="project-document-links">
    <a data-ui="text-link" href={'#' + projectPath(projectId)}><Icon name="back" />{t('Back to project')}</a>
    {currentView ? !editing && <a data-ui="text-link" href={reviewHref} onClick={event => {
      if (event.metaKey || event.ctrlKey) return
      event.preventDefault()
      openReview()
    }}>{t('Review tools')}</a> : <a data-ui="text-link" href={reviewHref}>{t('Segment review')}</a>}
  </nav>
  if (!owned) return <>{links}<main className="page">
    {metadata.loading && !document ? <p role="status">{t('Loading project document…')}</p> :
      <ErrorBox message={metadata.error || t('This document does not belong to this project.')} onRetry={metadata.error ? retry : undefined} />}
  </main></>
  if (review && currentView) return <Workbench docId={docId} projectId={projectId} document={document}
    dataDomainRef={dataDomainRef} epoch={epoch} interactive={interactive} capabilities={capabilities}
    onWorkspaceDirtyChange={onWorkspaceDirtyChange} requestedUnit={review.unit} routeTarget={review.targetLang || undefined}
    PdfCoverage={PdfCoverage} TaskCard={TaskCard} onRead={(language, unitId) => {
      rememberLanguage(language)
      if (language !== targetLang) setStarted(null)
      setExportTaskId('')
      if (unitId) setPage({ taskId: 'current.' + language, aroundUnitId: unitId, cursors: [] })
      setReview(null)
      setNotice(null)
      retry()
    }} />
  return <>{links}<main className="direct-document-translation" aria-label={t('{title} · Document translation', { title: document.title })}>
    <div className="direct-document-actions">
      <div className="direct-document-identity">
        <h1 lang={document.language}>{document.title}</h1>
        <span className="hint">{t('{count} segments', { count: number(document.translatableCount) })}</span>
      </div>
      {(currentView || !supportsCurrent) && <>
      <label>{t('Target language')} <Select value={targetLang} disabled={waiting || busy || !!editing} onChange={event => {
        rememberLanguage(event.target.value)
        setStarted(null)
        setExportTaskId('')
        setNotice(null)
        if (currentView && requestedTaskId) onTask?.(null)
      }}>
        <option value="" disabled>{t('Choose target language')}</option>
        {[...new Set([...languages, ...savedTargets, targetLang])].filter(Boolean).map(code =>
          <option key={code} value={code}>{languageName(code)}</option>)}
      </Select></label>
      {canUseOverrides && (showStart || refreshable) && <label>{t('Translation service')} <Select value={choice ?? ''}
        title={chosenService ? translationServiceLabel(settings?.value, chosenService) : undefined} disabled={waiting || busy || !!editing || !serviceChoices.length}
        onChange={event => {
          const next = serviceChoices.find(item => item.key === event.target.value)
          if (next) { setChoice(next.key); updateTranslationPreference?.({ last: modelReference(next) }) }
        }}>
        <option value="" disabled>{t('Choose a service')}</option>
        {choice && !chosenService && <option value={choice} disabled>{t('Selected service unavailable')}</option>}
        {serviceChoices.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings?.value, item)}</option>)}
      </Select></label>}
      {showStart && canSetContext && <label>
        <input type="checkbox" checked={withContext} disabled={waiting || busy || !!editing}
          onChange={event => setWithContext(event.target.checked)} />
        {t('Include the heading and up to two source paragraphs on each side within the chapter')}
      </label>}
      {showStart && <Button disabled={!canStart} onClick={() => start()}>
        {currentView ? coverage?.translated ? t('Translate remaining segments') : t('Translate the entire document') :
          resultId ? t('Translate the entire document again') : t('Translate the entire document')}
      </Button>}
      </>}
      {job?.state === 'running' && !job.workflowAttempt && has('pauseTask') &&
        <Button variant="secondary" disabled={busy} onClick={() => control('pause')}>{t('Pause')}</Button>}
      {job && (active.has(job.state) || job.state === 'paused') && has('cancelTask') && <Button variant="secondary" disabled={busy} onClick={() => control('cancel')}>{t('Cancel')}</Button>}
      {job && !job.workflowAttempt && retryable.has(job.state) && has('resumeTask') && <Button variant="secondary" disabled={busy} onClick={() => control('resume')}>{t('Resume original task')}</Button>}
    </div>
    {includeTerms && <DocumentTerms key={targetLang} state={terms} projectId={projectId} docId={docId}
      sourceLang={document.language} targetLang={targetLang} disabled={busy || waiting || !!editing && !termTarget}
      canConfirm={has('confirmDocumentTerm')} open={termsOpen} setOpen={open => { terms.reset(); setTermsOpen(open) }}
      canRefresh={refreshable && canRetry && has('translate') && (!has('getSettings') || !!chosenService)}
      onRefresh={key => start(null, null, [], key)} onToggle={active => setEditing(active ? { termTarget: targetLang } : null)}
      onDirtyChange={onWorkspaceDirtyChange} onChange={retry}
      onLocate={aroundUnitId => setPage({ taskId: resultId, aroundUnitId, cursors: [] })} />}
    <DocumentNotes warnings={document.warnings} />
    {prior && <div className="notice">
      <p>{t('A previous translation is available for this language. Use it without calling the model or replacing your edits.')}</p>
      <Button variant="secondary" disabled={busy || !!editing} onClick={() => applyHistory(prior)}>{t('Fill blanks from the last translation')}</Button>
    </div>}
    {currentView && notice?.added !== undefined && <p className="hint" role="status">{t('{count} segments added. {outdated} outdated segments skipped.', {
      count: number(notice.added), outdated: number(notice.outdated),
    })}</p>}
    {(currentView ? gaps > 0 && !waiting : !job) && has('translate') && <p className="hint">{t('A rejected segment may be retried once and incur an extra charge. If it still fails, the source is kept for review.')}</p>}
    {job?.workflowAttempt && <p><a data-ui="text-link" href={`#${projectWorkflowPath(projectId,
      { runId: job.workflowAttempt.runId })}`}>{t('Open workflow run')}</a></p>}
    {document.format === 'pdf' && has('getProjectPdfTools') && <ProjectPdfTools projectId={projectId} docId={docId} available />}
    {(!supportsCurrent || currentView && (gaps > 0 || refreshable)) && !chosenService && has('getSettings') && !settings?.loading && <p className="hint"><a href="#/services" data-ui="text-link">{t('Set up a translation service in Services first.')}</a></p>}
    {sameLanguage && <p className="hint">{t('Target language must differ from the source.')}</p>}
    {document.translatableCount === 0 && <p className="hint">{t('This document has no translatable body text.')}</p>}
    {currentView && notice?.saved && <p className="hint" role="status">{t('Segment {number} saved', { number: number(notice.saved) })}</p>}
    {(waiting || job && (!currentView || job.state !== 'succeeded')) && <p role="status" className="direct-document-progress">{job ? <>{job.state === 'succeeded' && shown?.coverage?.failed ? t('Completed with segments to review') : status(job.state)} · {number(job.progress?.done ?? 0)}/{t('{count} segments', { count: number(job.progress?.total ?? document.translatableCount) })}</> : t('Loading translation progress…')}</p>}
    {waiting && job?.batchRetry && active.has(job.state) && <p className="hint">{t('You can close this page. All selected segments will continue in the background while the service runs.')}</p>}
    {(historical.length > (supportsCurrent ? 0 : 1) || supportsCurrent && job?.mode === 'direct') && <label className="direct-result-history">
      {t('Translation run')}{' '}
      <Select value={currentView ? '' : translationTaskId} disabled={busy || !!editing} onChange={event => {
        const next = event.target.value
        if (next === translationTaskId || next && !historical.some(row => row.id === next)) return
        setExportTaskId(''); setComplaint(''); onTask?.(next || null)
      }}>
        {supportsCurrent && <option value="">{t('Current translation')}</option>}
        {!currentView && translationTaskId && !historical.some(row => row.id === translationTaskId) &&
          <option value={translationTaskId}>{t('Current task')}</option>}
        {historical.slice().reverse().map(row => <option value={row.id} key={row.id}>
          {row.createdAt ? date(row.createdAt) : row.id} · {languageName(row.targetLang)} · {t(row.state === 'succeeded' ? 'Completed' : 'Not completed')}
        </option>)}
      </Select>
    </label>}
    {translation.task && !job && <ErrorBox message={t('This task is not a direct translation of this document.')} />}
    <ErrorBox message={job?.error?.message || translation.error || history.error} onRetry={translation.error || history.error ? retry : undefined} />
    <ErrorBox message={complaint} />
    {resultId && <section aria-label={currentView ? t('Current translation') : t('Direct result')}>
      <div className="direct-document-actions document-output">
        {currentView ? <div className="draft-summary">
          <h2>{t('Current translation')}</h2>
          {coverage && <span className="hint">{t('{translated} translated · {missing} untranslated', {
            translated: number(coverage.translated), missing: number(coverage.missing),
          })}</span>}
          {coverage?.translated > 0 && !editing && has('writeRevision') && <span className="hint">{t('Click a translation to edit it.')}</span>}
        </div> : <>
          <span className="hint">{t('Direct result')} · {job.targetLang}</span>
          <a data-ui="text-link" href={reviewHref}>{t('Review this result')}</a>
          {has('applyDirectTranslation') && !notice &&
            <Button variant="secondary" onClick={() => applyHistory(job)} disabled={busy}>{t('Fill blank segments from this result')}</Button>}
          {notice?.added !== undefined && <span role="status">{t('{count} segments added. {outdated} outdated segments skipped.', {
            count: number(notice.added), outdated: number(notice.outdated),
          })} <Button variant="quiet" onClick={() => onTask?.(null)}>{t('Open current translation')}</Button></span>}
        </>}
        {formatsReady && has('exportDocument') && <label>{t('Export format')} <Select value={format} onChange={event => setOutput(event.target.value)}>
          {exportOutputs.map(item => <option key={item} value={item}>{item.toUpperCase()}</option>)}
        </Select></label>}
        {formatsReady && has('exportDocument') && <Button variant={currentView && canExport ? 'primary' : 'secondary'}
          disabled={!canExport} onClick={exportResult}>{currentView ? t('Export current translation') : t('Export translation')}</Button>}
        {exportJob.task && <span role="status">{t('Export')} {status(exportJob.task.state)}</span>}
      </div>
      <ErrorBox message={exportJob.error || exportJob.task?.error?.message || savedExports.error}
        onRetry={exportJob.error || savedExports.error ? retry : undefined} />
      {latestFiles.length > 0 && downloadLinks(latestFiles)}
      {earlierFiles.length > 0 && <details><summary>{t('Previous exports')}</summary>{downloadLinks(earlierFiles)}</details>}
      {currentView && !waiting && has('checkDocument') && <DocumentChecks key={docId + resultId}
        projectId={projectId} docId={docId} targetLang={targetLang} sourceLang={document.language}
        revision={tick} tasks={translationStates} disabled={!!editing || busy}
        layout={files.find(file => file.format === 'pdf')} layoutNotes={layoutNotes}
        canSuggest={has('suggestSegmentTranslation') && (!canUseOverrides || !!chosenService)}
        modelRef={canUseOverrides && chosenService ? modelReference(chosenService) : undefined}
        canSave={has('saveSegmentCorrection')} onLocate={aroundUnitId => setPage({ taskId: resultId, aroundUnitId, cursors: [] })}
        onSaved={order => { setNotice({ saved: order + 1 }); setExportTaskId(''); retry() }} />}
      {result.loading && !shown && <p role="status">{t('Loading translation…')}</p>}
      <ErrorBox message={result.error} onRetry={retry} />
      {shown && <>
        {currentView && coverage?.outdated > 0 && <p className="notice" role="status">{t('Context or terms changed for {count} segments. Check and save those translations before export.', { count: number(coverage.outdated) })}
          {shown.firstOutdatedUnitId && <Button variant="quiet" disabled={!!editing}
            onClick={() => setPage({ taskId: resultId, aroundUnitId: shown.firstOutdatedUnitId, cursors: [] })}>
            {t('Find a changed segment')}
          </Button>}
        </p>}
        {shown.coverage && <div className={currentView ? 'draft-coverage' : 'direct-coverage'} aria-label={t('Translation coverage')}>
          {!currentView && <><h2>{t('Translation coverage')}</h2>
            <p>{t('{count} segments in this document', { count: number(shown.coverage.total) })}</p></>}
          <dl>
            {[
              ['translated', 'Translated'], ['unchanged', 'No translation needed'],
              ['failed', 'Needs review'], ['excluded', 'Outside translation scope'], ['empty', 'Empty'],
            ].filter(([key]) => !currentView || key !== 'translated' && shown.coverage[key] > 0).map(([key, label]) => <div key={key} className={key === 'failed' && shown.coverage.failed ? 'direct-coverage-failed' : ''}>
              <dt>{t(label)}</dt><dd>{number(shown.coverage[key] ?? 0)}</dd>
            </div>)}
          </dl>
          {blockedRetry?.path === path && blockedRetry.resultId === resultId &&
            [blockedRetry.retryFailedFrom, ...blockedRetry.remaining].every(id => groups.some(group => group.taskId === id)) && <div role="status">
            <p>{t('These segments cannot use their original translation service:')}</p>
            <ul>{blockedRetry.blocked.map(group => <li key={group.taskId}>
              {[group.provider, group.model, group.configurationTag].filter(Boolean).join(' / ') || t('Original service unavailable')}: {group.segments.map(segment => number(segment.number)).join(', ')}
            </li>)}</ul>
            {blockedRetry.availableUnitIds.length > 0 && <Button variant="secondary" disabled={!canRetry}
              onClick={() => start(blockedRetry.retryFailedFrom, undefined, blockedRetry.remaining, undefined, blockedRetry.availableUnitIds)}>
              {t('Retry only the {count} available segments', { count: number(blockedRetry.availableUnitIds.length) })}
            </Button>}
          </div>}
          {shown.coverage.failed > 0 && <>
            <p role="status">{t('{count} segments kept the original after a translation problem. Review them before using the result.',
              { count: number(shown.coverage.failed) })}</p>
            <div className="direct-document-actions">
              {(firstFailureOnPage || shown.firstFailureCursor != null) && <Button variant="secondary" disabled={!!editing} onClick={jumpToFailure}>
                {t('Find a failed segment')}
              </Button>}
              {shown.nextFailureCursor != null && (failuresOnPage.length > 0 ||
                shown.nextFailureCursor !== shown.firstFailureCursor) && <Button variant="secondary" disabled={!!editing || result.loading}
                onClick={() => setPage({ taskId: resultId, cursors: [shown.nextFailureCursor], jumped: true, focusFailure: true })}>
                {t('Next failed page')}
              </Button>}
              {has('translate') && (currentView ? groups.length > 0 &&
                <Button variant="secondary" disabled={!canRetry}
                  onClick={() => start(groups[0].taskId, undefined, groups.slice(1).map(group => group.taskId))}>
                  {t('Retry all failed segments')}</Button> :
                <Button variant="secondary" disabled={busy} onClick={() => start(resultId)}>{t('Retry failed segments')}</Button>)}
            </div>
            {!(job?.batchRetry && waiting) && <p className="hint">{supportsBatch && groups.length > 1 ?
              t('All failed segments will run as one background task. Each keeps its original model, prompt and terminology. Charges may apply.') :
              t('Retrying starts a new task with the original model and terminology and may incur charges. The current result stays available.')}</p>}
            {!supportsBatch && (legacyBatch || groups.length > 1) && <p className="hint">{t('Keep this page open to start each remaining group. Closing it does not stop the active task.')}</p>}
          </>}
        </div>}
        <div className="direct-result-table" ref={documentView}>
          {shown.items.map(row => {
            const { unit, text, decision, sourceText, readableText } = row
            const table = editing === unit.id ? undefined : continuedTable(row)
            return <article key={unit.id}
            data-unit-id={unit.id} tabIndex={isFailed(decision) ? -1 : undefined} className={isFailed(decision) ? 'direct-result-failed' : undefined}>
            {row.warning && <SegmentWarning row={row} table={table} />}
            {isFailed(decision) && <div className="direct-result-failure">
              <span>{t('Segment {number} needs review', { number: number(unit.order + 1) })}
                {' · '}{t(failureReasons[decision.reason] ?? 'Translation failed for this segment.')}</span>
              {currentView && has('translate') && capabilities.features.includes('draft-segment-retry') &&
                groups.some(group => group.taskId === row.taskId) &&
                <Button variant="secondary" disabled={!canRetry} aria-label={t('Retry segment {number}', { number: number(unit.order + 1) })}
                  onClick={() => start(row.taskId, unit.id)}>{t('Retry this segment')}</Button>}
            </div>}
            {!table && <pre data-label={t('Source')}
              aria-label={t('Segment {number} source', { number: number(unit.order + 1) })}><span lang={document.language}>{sourceText ?? unit.sourceText}</span></pre>}
            {currentView ? <DocumentSegment row={row} targetLang={targetLang} sourceLang={document.language} table={table}
              pdf={document.format === 'pdf'} editing={editing} canEdit={has('writeRevision')} onReview={openReview}
              onWorkspaceDirtyChange={onWorkspaceDirtyChange} onEdit={id => { rememberLanguage(targetLang); setEditing(id); setNotice(null) }}
              onClose={revision => {
                setEditing(null)
                if (revision) { setNotice({ saved: unit.order + 1 }); setExportTaskId('') }
                retry()
              }} /> : table ? <DocumentTable table={table} sourceLang={document.language} targetLang={targetLang} /> :
            <pre data-label={t('Translation')} aria-label={t('Segment {number} translation', { number: number(unit.order + 1) })}>
              <span lang={decision.type === 'keepOriginal' ? document.language : job.targetLang}>{readableText ?? text}</span>{decision.type === 'keepOriginal' &&
                <span className="hint" lang={lang}>{decision.reason === 'not-needed' ? t(' (no translation needed)') : t(' (original kept)')}</span>}</pre>}
          </article>})}
        </div>
        {(currentView ? shown.previousCursor || shown.nextCursor : activeCursors.length > 0 || shown.nextCursor) && <div className="direct-document-actions">
          <Button variant="secondary" disabled={!!editing || (currentView ? !shown.previousCursor : !activeCursors.length) || result.loading}
            onClick={() => setPage({ taskId: resultId, cursors: currentView ? [shown.previousCursor] : activeCursors.slice(0, -1), jumped: page.jumped && activeCursors.length > 1 })}>{t('Previous page')}</Button>
          <span className="hint">{currentView ? t('Page {number}', { number: number(Math.floor((shown.items[0]?.unit.order ?? 0) / pageSize) + 1) }) :
            page.jumped && activeCursors.length ? t('Page starting at segment {number}', { number: number((shown.items[0]?.unit?.order ?? 0) + 1) }) : t('Page {number}', { number: number(activeCursors.length + 1) })}</span>
          <Button variant="secondary" disabled={!!editing || !shown.nextCursor || result.loading}
            onClick={() => setPage({ taskId: resultId, cursors: currentView ? [shown.nextCursor] : [...activeCursors, shown.nextCursor], jumped: page.jumped })}>{t('Next page')}</Button>
        </div>}
      </>}
    </section>}
  </main></>
}
