import { useLocale } from './interface-locale.jsx'
import { projectWorkflowPath } from './project-workflow-state.mjs'
import { ProjectPdfTools } from './project-pdf-tools.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { allPages, api, query } from './client.mjs'
import { projectDocumentPath, projectPath, projectTaskPath } from './navigation.mjs'
import { Button, ErrorBox, Icon, Select, status, useRemote } from './ui.jsx'
import { modelReference, serviceKey, translationServiceChoices, translationServiceLabel } from './translation-service-preferences.mjs'
import './direct-document-translation.css'

const enc = encodeURIComponent
const languages = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'de', 'es']
const active = new Set(['queued', 'running'])
const retryable = new Set(['paused', 'failed'])
const post = (path, body) => api(path, { method: 'POST', body })
const failureReasons = {
  'request-envelope': 'The model returned the request instead of a translation.',
  'placeholder-mismatch': 'The translation changed protected placeholders.',
  'model-failure': 'The translation service failed for this segment.',
  'context-echo': 'The model repeated context instead of translating this segment.',
}
const isFailed = decision => decision?.type === 'keepOriginal' && !!decision.reason && decision.reason !== 'not-needed'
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

export function DirectDocumentTranslation({ projectId, docId, taskId: requestedTaskId, capabilities,
  onTask, captureRouteVisit, settings, servicePreference, servicePreferenceLoading, servicePreferenceError,
  updateTranslationPreference, taskState, taskStateSynchronized = false }) {
  const { t, date, languageName, number } = useLocale()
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
  const [target, setTarget] = useState('')
  const [selection, setSelection] = useState('')
  const [exportTaskId, setExportTaskId] = useState('')
  const [output, setOutput] = useState('')
  const [page, setPage] = useState({ taskId: '', cursors: [], jumped: false })
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [complaint, setComplaint] = useState('')
  const running = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const metadata = useRemote(() => api(path), [path, tick])
  const document = metadata.value?.document
  const owned = document?.id === docId && document?.projectId === projectId
  const history = useRemote(() => owned && has('listTasks')
    ? allPages('/tasks', { docId, kind: 'translate' }).then(list => list.filter(task => task.mode === 'direct'))
    : Promise.resolve([]), [owned, has('listTasks'), docId, tick])
  const last = history.value?.at(-1)
  const translationTaskId = requestedTaskId || selection || last?.id || ''
  const loadingHistory = owned && !requestedTaskId && !selection && history.loading
  const taskRevision = id => taskState && JSON.stringify([
    taskState.generation, taskState.tasks.find(row => row.id === id),
  ])
  const translation = useTask(owned && translationTaskId ? projectTask(translationTaskId) : null,
    tick, taskRevision(translationTaskId), taskStateSynchronized && !!taskState, { canResume: true })
  const job = translation.task?.docId === docId && translation.task?.mode === 'direct' ? translation.task : null
  const exportJob = useTask(owned && exportTaskId ? projectTask(exportTaskId) : null,
    tick, taskRevision(exportTaskId), taskStateSynchronized && !!taskState)
  const savedExports = useRemote(() => owned && job?.state === 'succeeded' && has('listArtifacts')
    ? allPages(path + '/artifacts').then(items => ({ run: job.id, items: items.filter(item => item.translationTaskId === job.id) }))
    : Promise.resolve([]), [owned, job?.id, job?.state, has('listArtifacts'), path, exportJob.task?.state, tick])
  const waiting = !!translationTaskId && (!translation.task && !translation.error || !!job && (active.has(job.state) || job.state === 'paused'))
  const resultId = job?.state === 'succeeded' ? job.id : ''
  const preferred = job?.targetLang || servicePreference?.languages?.target || 'zh-CN'
  // Import's plain ‘zh’ has no script information. Never silently use a
  // Chinese default for it, but allow an explicitly chosen Chinese script.
  const sameDefault = sameTranslationLanguage(document?.language, preferred) ||
    document?.language === 'zh' && Boolean(chineseScript(preferred))
  const targetLang = target || (sameDefault ? '' : preferred)
  const sameLanguage = targetLang && sameTranslationLanguage(document?.language, targetLang)
  const activeCursors = resultId && resultId === page.taskId ? page.cursors : []
  const result = useRemote(() => {
    if (!resultId) return Promise.resolve(null)
    const cursor = activeCursors.at(-1)
    return api(path + '/direct-translations/' + enc(resultId) + '/units' + query({ limit: 50, cursor }))
      .then(data => ({ ...data, resultId, cursor }))
  }, [resultId, path, activeCursors.at(-1), tick])
  const shown = result.value?.resultId === resultId && result.value?.cursor === activeCursors.at(-1) ? result.value : null
  const exportOutputs = shown?.outputFormats ?? []
  const format = exportOutputs.includes(output) ? output : exportOutputs.includes('md') ? 'md' : exportOutputs[0]
  const formatsReady = Boolean(shown && !result.error && format)
  const canStart = owned && !loadingHistory && !waiting && !busy && targetLang && !sameLanguage &&
    document.translatableCount > 0 && has('translate') && has('listDirectTranslationUnits') &&
    (!canUseOverrides || !!chosenService) && !(has('getSettings') && (settings?.loading || settings?.error || settings?.value && !chosenService))

  async function perform(action) {
    if (running.current) return
    running.current = true
    setBusy(true); setComplaint('')
    const current = captureRouteVisit?.() ?? (() => alive.current)
    try { await action(current) }
    catch (failure) { if (current()) setComplaint(failure.message) }
    finally { running.current = false; if (alive.current) setBusy(false) }
  }
  function start() {
    void perform(async current => {
      const { taskId } = await post(path + '/translate', { targetLang, mode: 'direct',
        ...(canUseOverrides && chosenService ? { modelRef: modelReference(chosenService) } : {}) })
      if (current()) { setSelection(taskId); setExportTaskId(''); onTask?.(taskId) }
    })
  }
  function retryFailed() {
    void perform(async current => {
      const { taskId } = await post(path + '/translate', {
        targetLang: job.targetLang, mode: 'direct', retryFailedFrom: resultId,
      })
      if (current()) { setSelection(taskId); setExportTaskId(''); onTask?.(taskId) }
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
      const { taskId } = await post(path + '/export', { contentMode: 'direct-translation',
        translationTaskId: resultId, targetLang: job.targetLang, outputs: [{ format }] })
      if (current()) setExportTaskId(taskId)
    })
  }
  const retry = () => setTick(value => value + 1)
  const failuresOnPage = shown?.items?.filter(item => isFailed(item.decision)) ?? []
  const firstFailureOnPage = failuresOnPage[0]?.unit?.id
  const documentView = useRef(null)
  function focusFailure() {
    const segment = documentView.current?.querySelector('.direct-result-failed')
    segment?.scrollIntoView?.({ block: 'center' })
    segment?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (page.focusFailure && resultId === page.taskId && firstFailureOnPage) focusFailure()
  }, [page, resultId, firstFailureOnPage])
  function jumpToFailure() {
    if (firstFailureOnPage) return focusFailure()
    const cursor = shown?.firstFailureCursor
    if (cursor != null && cursor !== activeCursors.at(-1))
      setPage({ taskId: resultId, cursors: [cursor], jumped: true, focusFailure: true })
  }
  const reviewHref = '#' + projectDocumentPath(projectId, docId, {
    review: true, taskId: resultId || requestedTaskId, target: resultId ? job.targetLang : undefined,
  })
  const links = <nav className="project-document-links">
    <a data-ui="text-link" href={'#' + projectPath(projectId)}><Icon name="back" />{t('Back to project')}</a>
    <a data-ui="text-link" href={reviewHref}>{t('Segment review')}</a>
  </nav>
  if (!owned) return <>{links}<main className="page">
    {metadata.loading && !document ? <p role="status">{t('Loading project document…')}</p> :
      <ErrorBox message={metadata.error || t('This document does not belong to this project.')} onRetry={metadata.error ? retry : undefined} />}
  </main></>
  return <>{links}<main className="direct-document-translation" aria-label={t('{title} · Document translation', { title: document.title })}>
    <div className="direct-document-actions">
      <div className="direct-document-identity">
        <h1 lang={document.language}>{document.title}</h1>
        <span className="hint">{t('{count} segments', { count: number(document.translatableCount) })}</span>
      </div>
      <label>{t('Target language')} <Select value={targetLang} disabled={waiting || busy} onChange={event => setTarget(event.target.value)}>
        <option value="" disabled>{t('Choose target language')}</option>
        {targetLang && !languages.includes(targetLang) && <option value={targetLang}>{targetLang}</option>}
        {languages.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
      </Select></label>
      {canUseOverrides && <label>{t('Translation service')} <Select value={choice ?? ''} disabled={waiting || busy || !serviceChoices.length}
        onChange={event => {
          const next = serviceChoices.find(item => item.key === event.target.value)
          if (next) { setChoice(next.key); updateTranslationPreference?.({ last: modelReference(next) }) }
        }}>
        <option value="" disabled>{t('Choose a service')}</option>
        {choice && !chosenService && <option value={choice} disabled>{t('Selected service unavailable')}</option>}
        {serviceChoices.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings?.value, item)}</option>)}
      </Select></label>}
      <Button disabled={!canStart} onClick={start}>{resultId ? t('Translate the entire document again') : t('Translate the entire document')}</Button>
      {job && (active.has(job.state) || job.state === 'paused') && has('cancelTask') && <Button variant="secondary" disabled={busy} onClick={() => control('cancel')}>{t('Cancel')}</Button>}
      {job && !job.workflowAttempt && retryable.has(job.state) && has('resumeTask') && <Button variant="secondary" disabled={busy} onClick={() => control('resume')}>{t('Resume original task')}</Button>}
    </div>
    {!job && has('translate') && <p className="hint">{t('A rejected segment may be retried once and incur an extra charge. If it still fails, the source is kept for review.')}</p>}
    {job?.workflowAttempt && <p><a data-ui="text-link" href={`#${projectWorkflowPath(projectId,
      { runId: job.workflowAttempt.runId })}`}>{t('Open workflow run')}</a></p>}
    {document.format === 'pdf' && has('getProjectPdfTools') && <ProjectPdfTools projectId={projectId} docId={docId} available />}
    {!chosenService && has('getSettings') && !settings?.loading && <p className="hint"><a href="#/services" data-ui="text-link">{t('Set up a translation service in Services first.')}</a></p>}
    {sameLanguage && <p className="hint">{t('Target language must differ from the source.')}</p>}
    {document.translatableCount === 0 && <p className="hint">{t('This document has no translatable body text.')}</p>}
    {(waiting || job) && <p role="status" className="direct-document-progress">{job ? <>{shown?.coverage?.failed ? t('Completed with segments to review') : status(job.state)} · {number(job.progress?.done ?? 0)}/{t('{count} segments', { count: number(job.progress?.total ?? document.translatableCount) })}</> : t('Loading translation progress…')}</p>}
    {history.value?.length > 1 && <label className="direct-result-history">
      {t('Translation run')}{' '}
      <Select value={translationTaskId} disabled={busy} onChange={event => {
        const next = event.target.value
        if (next === translationTaskId || !history.value.some(row => row.id === next)) return
        setSelection(next); setExportTaskId(''); setComplaint(''); onTask?.(next)
      }}>
        {translationTaskId && !history.value.some(row => row.id === translationTaskId) &&
          <option value={translationTaskId}>{t('Current task')}</option>}
        {history.value.slice().reverse().map(row => <option value={row.id} key={row.id}>
          {row.createdAt ? date(row.createdAt) : row.id} · {languageName(row.targetLang)} · {t(row.state === 'succeeded' ? 'Completed' : 'Not completed')}
        </option>)}
      </Select>
    </label>}
    {translation.task && !job && <ErrorBox message={t('This task is not a direct translation of this document.')} />}
    <ErrorBox message={job?.error?.message || translation.error || history.error} onRetry={translation.error || history.error ? retry : undefined} />
    <ErrorBox message={complaint} />
    {resultId && <section aria-label={t('Direct result')}>
      <div className="direct-document-actions">
        <span className="hint">{t('Direct result')} · {job.targetLang}</span>
        <a data-ui="text-link" href={reviewHref}>
          {t('Review this result')}
        </a>
        {formatsReady && has('exportDocument') && <label>{t('Export format')} <Select value={format} onChange={event => setOutput(event.target.value)}>
          {exportOutputs.map(item => <option key={item} value={item}>{item.toUpperCase()}</option>)}
        </Select></label>}
        {formatsReady && has('exportDocument') && <Button variant="secondary"
          disabled={busy || !!exportTaskId && (!exportJob.task || active.has(exportJob.task.state)) && !exportJob.error}
          onClick={exportResult}>{t('Export translation')}</Button>}
        {exportJob.task && <span role="status">{t('Export: {state}', { state: status(exportJob.task.state) })}</span>}
      </div>
      <ErrorBox message={exportJob.error || exportJob.task?.error?.message || savedExports.error}
        onRetry={exportJob.error || savedExports.error ? retry : undefined} />
      {savedExports.value?.run === resultId && savedExports.value.items.length > 0 &&
        <ul className="direct-export-links" aria-label={t('Translation files')}>{savedExports.value.items.map(item =>
        <li key={item.id}><a data-ui="text-link" href={'/api/artifacts/' + enc(item.id) + '/download'}>{t('Download {format} · {date}', { format: item.format.toUpperCase(), date: date(item.createdAt) })}</a></li>)}</ul>}
      {result.loading && !shown && <p role="status">{t('Loading translation…')}</p>}
      <ErrorBox message={result.error} onRetry={retry} />
      {shown && <>
        {shown.coverage && <div className="direct-coverage" aria-label={t('Translation coverage')}>
          <h2>{t('Translation coverage')}</h2>
          <p>{t('{count} segments in this document', { count: number(shown.coverage.total) })}</p>
          <dl>
            {[
              ['translated', 'Translated'], ['unchanged', 'No translation needed'],
              ['failed', 'Needs review'], ['excluded', 'Outside translation scope'], ['empty', 'Empty'],
            ].map(([key, label]) => <div key={key} className={key === 'failed' && shown.coverage.failed ? 'direct-coverage-failed' : ''}>
              <dt>{t(label)}</dt><dd>{number(shown.coverage[key] ?? 0)}</dd>
            </div>)}
          </dl>
          {shown.coverage.failed > 0 && <>
            <p role="status">{t('{count} segments kept the original after a translation problem. Review them before using the result.',
              { count: number(shown.coverage.failed) })}</p>
            <div className="direct-document-actions">
              {(firstFailureOnPage || shown.firstFailureCursor != null) && <Button variant="secondary" onClick={jumpToFailure}>
                {t('Find a failed segment')}
              </Button>}
              {shown.nextFailureCursor != null && (failuresOnPage.length > 0 ||
                shown.nextFailureCursor !== shown.firstFailureCursor) && <Button variant="secondary" disabled={result.loading}
                onClick={() => setPage({ taskId: resultId, cursors: [shown.nextFailureCursor], jumped: true, focusFailure: true })}>
                {t('Next failed page')}
              </Button>}
              {has('translate') && <Button variant="secondary" disabled={busy} onClick={retryFailed}>
                {t('Retry failed segments')}
              </Button>}
            </div>
            <p className="hint">{t('Retrying starts a new task with the original model and terminology and may incur charges. The current result stays available.')}</p>
          </>}
        </div>}
        <div className="direct-result-table" ref={documentView}>
          {shown.items.map(({ unit, text, decision, sourceText, readableText }) => <article key={unit.id}
            data-unit-id={unit.id} tabIndex={isFailed(decision) ? -1 : undefined} className={isFailed(decision) ? 'direct-result-failed' : undefined}>
            {isFailed(decision) && <p className="direct-result-failure">{t('Segment {number} needs review', { number: number(unit.order + 1) })}
              {' · '}{t(failureReasons[decision.reason] ?? 'Translation failed for this segment.')}</p>}
            <pre lang={document.language} data-label={t('Source')}
              aria-label={t('Segment {number} source', { number: number(unit.order + 1) })}>{sourceText ?? unit.sourceText}</pre>
            <pre lang={decision.type === 'keepOriginal' ? document.language : job.targetLang} data-label={t('Translation')}
              aria-label={t('Segment {number} translation', { number: number(unit.order + 1) })}>{readableText ?? text}{decision.type === 'keepOriginal' &&
                <span className="hint">{decision.reason === 'not-needed' ? t(' (no translation needed)') : t(' (original kept)')}</span>}</pre>
          </article>)}
        </div>
        {(activeCursors.length > 0 || shown.nextCursor) && <div className="direct-document-actions">
          <Button variant="secondary" disabled={!activeCursors.length || result.loading}
            onClick={() => setPage({ taskId: resultId, cursors: activeCursors.slice(0, -1), jumped: page.jumped && activeCursors.length > 1 })}>{t('Previous page')}</Button>
          <span className="hint">{page.jumped && activeCursors.length ? t('Page starting at segment {number}', { number: number((shown.items[0]?.unit?.order ?? 0) + 1) }) : t('Page {number}', { number: number(activeCursors.length + 1) })}</span>
          <Button variant="secondary" disabled={!shown.nextCursor || result.loading}
            onClick={() => setPage({ taskId: resultId, cursors: [...activeCursors, shown.nextCursor], jumped: page.jumped })}>{t('Next page')}</Button>
        </div>}
      </>}
    </section>}
  </main></>
}
