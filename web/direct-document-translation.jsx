import React, { useEffect, useRef, useState } from 'react'
import { allPages, api, query } from './client.mjs'
import { Button, ErrorBox, Select, status, useRemote } from './ui.jsx'
import { modelReference, serviceKey, translationServiceChoices, translationServiceLabel } from './translation-service-preferences.mjs'
import './direct-document-translation.css'

const enc = encodeURIComponent
const languages = [['zh-CN', '简体中文'], ['zh-TW', '繁體中文'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语'],
  ['fr', '法语'], ['de', '德语'], ['es', '西班牙语']]
const active = new Set(['queued', 'running'])
const retryable = new Set(['paused', 'failed'])
const done = new Set(['succeeded', 'failed', 'canceled', 'abandoned', 'paused'])
const post = (path, body) => api(path, { method: 'POST', body })

function useTask(path, refresh) {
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
        if (!done.has(task.state)) timer = setTimeout(read, 450)
      } catch (failure) { if (!stopped) setError({ path, message: failure.message }) }
    }
    void read()
    return () => { stopped = true; clearTimeout(timer) }
  }, [path, refresh])
  return { task: path && value?.path === path ? value.task : null, error: path && error?.path === path ? error.message : null }
}

export function DirectDocumentTranslation({ projectId, docId, taskId: requestedTaskId, capabilities,
  onTask, captureRouteVisit, settings, servicePreference, servicePreferenceLoading, servicePreferenceError,
  updateTranslationPreference }) {
  const has = id => capabilities?.operations?.some(op => op.id === id && op.available)
  const path = '/documents/' + enc(docId)
  const projectTask = id => '/projects/' + enc(projectId) + '/tasks/' + enc(id)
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
  const [page, setPage] = useState({ taskId: '', cursors: [] })
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [complaint, setComplaint] = useState('')
  const running = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const metadata = useRemote(() => api(path), [path, tick])
  const document = metadata.value?.document
  const owned = document?.id === docId && document?.projectId === projectId
  const history = useRemote(() => owned && has('listTasks') && !requestedTaskId && !selection
    ? allPages('/tasks', { docId, kind: 'translate' }).then(list => list.filter(task => task.mode === 'direct'))
    : Promise.resolve([]), [owned, has('listTasks'), docId, requestedTaskId, selection, tick])
  const last = history.value?.at(-1)
  const translationTaskId = requestedTaskId || selection || last?.id || ''
  const loadingHistory = owned && !requestedTaskId && !selection && history.loading
  const translation = useTask(owned && translationTaskId ? projectTask(translationTaskId) : null, tick)
  const job = translation.task?.docId === docId && translation.task?.mode === 'direct' ? translation.task : null
  const exportJob = useTask(owned && exportTaskId ? projectTask(exportTaskId) : null, tick)
  const savedExports = useRemote(() => owned && job?.state === 'succeeded' && has('listArtifacts')
    ? allPages(path + '/artifacts').then(items => ({ run: job.id, items: items.filter(item => item.translationTaskId === job.id) }))
    : Promise.resolve([]), [owned, job?.id, job?.state, has('listArtifacts'), path, exportJob.task?.state, tick])
  const waiting = !!translationTaskId && (!translation.task && !translation.error || !!job && (active.has(job.state) || job.state === 'paused'))
  const resultId = job?.state === 'succeeded' ? job.id : ''
  const targetLang = target || job?.targetLang || servicePreference?.languages?.target || 'zh-CN'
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
  const canStart = owned && !loadingHistory && !waiting && !busy && document.language !== targetLang &&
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
  if (metadata.loading && !document) return <main className="page"><p role="status">正在读取项目文档…</p></main>
  if (!owned) return <main className="page"><ErrorBox message={metadata.error || '此文档不属于当前项目。'} onRetry={metadata.error ? retry : undefined} /></main>
  return <main className="direct-document-translation" aria-label={document.title + ' · 文档翻译'}>
    <div className="direct-document-actions">
      <div className="direct-document-identity"><strong>{document.title}</strong> <span className="hint">{document.translatableCount} 段</span></div>
      <label>目标语言 <Select value={targetLang} disabled={waiting || busy} onChange={event => setTarget(event.target.value)}>
        {!languages.some(([code]) => code === targetLang) && <option value={targetLang}>{targetLang}</option>}
        {languages.map(([code, title]) => <option key={code} value={code}>{title}</option>)}
      </Select></label>
      {canUseOverrides && <label>翻译服务 <Select value={choice ?? ''} disabled={waiting || busy || !serviceChoices.length}
        onChange={event => {
          const next = serviceChoices.find(item => item.key === event.target.value)
          if (next) { setChoice(next.key); updateTranslationPreference?.({ last: modelReference(next) }) }
        }}>
        <option value="" disabled>请选择服务</option>
        {choice && !chosenService && <option value={choice} disabled>所选服务已不可用</option>}
        {serviceChoices.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings?.value, item)}</option>)}
      </Select></label>}
      <Button disabled={!canStart} onClick={start}>{resultId ? '重新翻译全文' : '翻译全文'}</Button>
      {job && (active.has(job.state) || job.state === 'paused') && has('cancelTask') && <Button variant="secondary" disabled={busy} onClick={() => control('cancel')}>取消</Button>}
      {job && retryable.has(job.state) && has('resumeTask') && <Button variant="secondary" disabled={busy} onClick={() => control('resume')}>继续原任务</Button>}
    </div>
    {!chosenService && has('getSettings') && !settings?.loading && <p className="hint">请先在<a href="#/services" data-ui="text-link">服务</a>中配置翻译服务。</p>}
    {document.language === targetLang && <p className="hint">目标语言需与原文不同。</p>}
    {document.translatableCount === 0 && <p className="hint">此文档没有可翻译的正文。</p>}
    {(waiting || job) && <p role="status" className="direct-document-progress">{job ? <>{status(job.state)} · {job.progress?.done ?? 0}/{job.progress?.total ?? document.translatableCount} 段</> : '正在读取翻译进度…'}</p>}
    {translation.task && !job && <ErrorBox message="这个任务不是本文档的直接翻译。" />}
    <ErrorBox message={job?.error?.message || translation.error || history.error} onRetry={translation.error || history.error ? retry : undefined} />
    <ErrorBox message={complaint} />
    {resultId && <section aria-label="直接译文">
      <div className="direct-document-actions">
        <span className="hint">直接译文 · {job.targetLang}</span>
        {formatsReady && has('exportDocument') && <label>导出格式 <Select value={format} onChange={event => setOutput(event.target.value)}>
          {exportOutputs.map(item => <option key={item} value={item}>{item.toUpperCase()}</option>)}
        </Select></label>}
        {formatsReady && has('exportDocument') && <Button variant="secondary"
          disabled={busy || !!exportTaskId && (!exportJob.task || active.has(exportJob.task.state)) && !exportJob.error}
          onClick={exportResult}>导出译文</Button>}
        {exportJob.task && <span role="status">导出：{status(exportJob.task.state)}</span>}
      </div>
      <ErrorBox message={exportJob.error || exportJob.task?.error?.message || savedExports.error}
        onRetry={exportJob.error || savedExports.error ? retry : undefined} />
      {savedExports.value?.run === resultId && savedExports.value.items.length > 0 &&
        <ul className="direct-export-links" aria-label="译文文件">{savedExports.value.items.map(item =>
        <li key={item.id}><a data-ui="text-link" href={'/api/artifacts/' + enc(item.id) + '/download'}>下载 {item.format.toUpperCase()} · {new Date(item.createdAt).toLocaleString()}</a></li>)}</ul>}
      {result.loading && !shown && <p role="status">正在读取译文…</p>}
      <ErrorBox message={result.error} onRetry={retry} />
      {shown && <>
        <div className="direct-result-table">
          {shown.items.map(({ unit, text, decision, sourceText, readableText }) => <article key={unit.id}>
            <pre aria-label={'第 ' + (unit.order + 1) + ' 段原文'}>{sourceText ?? unit.sourceText}</pre>
            <pre aria-label={'第 ' + (unit.order + 1) + ' 段译文'}>{readableText ?? text}{decision.type === 'keepOriginal' && <span className="hint">（保留原文）</span>}</pre>
          </article>)}
        </div>
        {(activeCursors.length > 0 || shown.nextCursor) && <div className="direct-document-actions">
          <Button variant="secondary" disabled={!activeCursors.length || result.loading}
            onClick={() => setPage({ taskId: resultId, cursors: activeCursors.slice(0, -1) })}>上一页</Button>
          <span className="hint">第 {activeCursors.length + 1} 页</span>
          <Button variant="secondary" disabled={!shown.nextCursor || result.loading}
            onClick={() => setPage({ taskId: resultId, cursors: [...activeCursors, shown.nextCursor] })}>下一页</Button>
        </div>}
      </>}
    </section>}
  </main>
}
