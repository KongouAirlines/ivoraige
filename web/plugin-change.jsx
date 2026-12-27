import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { Button, ErrorBox } from './ui.jsx'

const terminal = new Set(['completed', 'failed', 'killed'])
const prepared = new Map([
  ['install', 'Installation pending restart'], ['enable', 'Enable on restart'],
  ['disable', 'Disable on restart'], ['remove', 'Removal pending restart'],
])
const phases = new Map([
  ['queued', 'Queued'], ['preparing', 'Preparing'], ['checking', 'Checking package…'],
  ['downloading', 'Downloading package…'], ['unpacking', 'Unpacking files…'], ['stopping', 'Canceling…'],
])
const failures = new Map([
  ['CONFLICT', 'Another operation is in progress. Refresh before trying again.'],
  ['PRECONDITION_FAILED', 'Check the plugin requirements and refresh its status.'],
  ['COMPONENT_MISSING', 'Required files are missing. Check the package and its runtime.'],
  ['INVALID_ARGUMENT', 'Choose a complete, compatible plugin package.'],
  ['NOT_FOUND', 'The requested item is no longer available. Refresh the plugin status.'],
  ['UPSTREAM_FAILURE', 'Check the package source and your connection, then try again.'],
  ['DISK_FULL', 'Free some disk space and try again.'],
  ['CANCELED', 'Canceled'],
  ['INTERRUPTED', 'The change was interrupted. Check the current state before retrying.'],
])

export const pendingChange = (action, t) => t(prepared.get(action) ?? 'Restart to apply the change')

function Pending({ action }) {
  const { t } = useLocale()
  return <section className="plugin-change" role="status">
    <h3>{pendingChange(action, t)}</h3>
    <p>{t('Save your work and wait for tasks to finish. Stop other services that share these settings first.')}</p>
    <p>{t('Closing the browser leaves the service running. Choose Quit ivoraige in the tray or press Ctrl+C in the terminal that started it.')}</p>
    <details>
      <summary>{t('No tray or terminal on Windows?')}</summary>
      <p>{t('Open PowerShell in the installation folder and run this command.')}</p>
      <code>.\ivoraige-cli.exe host exit --wait</code>
      <p>{t('For custom data, add --store with the original database path and reuse --registry-root if set.')}{' '}
        {new URLSearchParams(location.search).get('view') !== 'desktop' &&
          <a data-ui="text-link" href="./host-control-guide.html#检查和安全停止" target="_blank" rel="noreferrer">
            {t('How to stop the service safely')}
          </a>}
      </p>
    </details>
    <p>{t('Reopen ivoraige after the service stops to see the change.')}</p>
  </section>
}

function Progress({ task, cancel, stopping }) {
  const { t, number } = useLocale()
  const { bytes, totalBytes } = task
  const pct = Number.isFinite(bytes) && bytes >= 0 && totalBytes > 0 ? Math.min(100, Math.floor(bytes * 100 / totalBytes)) : null
  return <>
    <div role="status">
      {t(stopping ? 'Canceling…' : phases.get(task.phase) ?? phases.get(task.state) ?? 'Preparing')}
      {pct != null ? <> {number(pct)}%
        <div className="track" data-ui="progress" role="progressbar" aria-label={t('Task progress')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: pct + '%' }} />
        </div>
      </> : bytes > 0 && <> {t('{size} bytes', { size: number(bytes) })}</>}
    </div>
    <div><Button variant="secondary" disabled={stopping || task.phase === 'prepared'} onClick={cancel}>{t('Cancel task')}</Button></div>
  </>
}

export function PluginChange({ plugin, api, onGuardChange, refresh, blocked }) {
  const { t, number } = useLocale()
  const { id, actions = [], installMethods = [] } = plugin
  const input = useRef(null)
  const upload = useRef(null)
  const [file, setFile] = useState(null)
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [submitted, setSubmitted] = useState()
  const [task, setTask] = useState(null)
  const [retry, setRetry] = useState(0)
  const taskId = submitted ?? plugin.taskId
  const current = taskId && task?.taskId !== taskId ? { taskId, state: 'queued' } : task
  const pending = plugin.pendingRestart || current?.state === 'completed'
  const polling = !pending && taskId && !terminal.has(current?.state)
  const dirty = !!file && !pending && !polling
  useEffect(() => { if (pending) setFile(null) }, [pending])
  useLayoutEffect(() => { onGuardChange?.({ dirty, busy }) }, [dirty, busy, onGuardChange])
  useLayoutEffect(() => () => onGuardChange?.({ dirty: false, busy: false }), [onGuardChange])

  // Only observe a known task. A lost status response must not repeat a write.
  useEffect(() => {
    if (!polling) return
    let stopped = false, timer
    async function poll() {
      try {
        const { task: next } = await api('/components/tasks/' + encodeURIComponent(taskId))
        if (stopped) return
        if (next?.taskId !== taskId || (next.pluginId && next.pluginId !== id)) throw new Error()
        setTask(next)
        if (terminal.has(next.state)) {
          setSubmitted(undefined)
          refresh?.()
        } else timer = setTimeout(poll, 1000)
      } catch {
        if (!stopped) setError('read')
      }
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [api, id, polling, taskId, retry, refresh])

  async function change(action, archive) {
    if (busy || polling || pending || blocked || !actions.includes(action)) return
    const controller = archive && new AbortController()
    upload.current = controller
    setBusy(true)
    setError(null)
    setTask(null)
    setRemove(false)
    try {
      const result = await api('/plugins/change', {
        method: 'POST', body: { id, action },
        ...(archive && { file: archive, timeout: 600000, signal: controller.signal }),
      })
      if (!result.taskId) throw new Error()
      setSubmitted(result.taskId)
      setTask({ taskId: result.taskId, action, state: 'queued' })
    } catch (cause) {
      setError(controller?.signal.aborted ? 'INTERRUPTED' : cause.code || 'unknown')
      refresh?.()
    } finally {
      upload.current = null
      setBusy(false)
    }
  }

  async function cancel() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/components/tasks/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST', body: {} })
    } catch (cause) {
      setError(cause.code || 'unknown')
    } finally {
      setBusy(false)
      setRetry(value => value + 1)
    }
  }

  const install = actions.includes('install')
  const local = install && installMethods.includes('local')
  const online = install && installMethods.includes('catalog')
  const failure = error || (!busy && !polling && (current
    ? current.state === 'failed' && (current.errorCode || 'unknown')
    : !file && plugin.lastError?.code))
  if (pending) return <Pending action={plugin.pending?.action ?? current?.action} />
  if (!polling && !busy && !failure && !actions.length && !blocked) return null

  return <section className="plugin-change" aria-label={t('Manage plugin')}>
    {failure === 'read' ? <ErrorBox message={t('Could not read progress. Retry to check the same task.')}
      onRetry={() => { setError(null); setRetry(value => value + 1) }} />
      : failure && <ErrorBox message={t(failures.get(failure) ?? 'Change failed. Refresh the plugin status and try again.')} />}
    {polling ? <Progress task={current} cancel={cancel} stopping={busy || current.state === 'stopping'} />
      : busy ? <div className="row">
        <span role="status">{upload.current ? t('Sending file…') : t('Working…')}</span>
        {upload.current && <Button variant="secondary" onClick={() => upload.current?.abort()}>{t('Cancel')}</Button>}
      </div> : blocked ? <p>{t('Finish the other plugin change before starting another.')}</p>
      : remove && actions.includes('remove') ? <>
        <p role="alert">{t('Remove {name}? Documents are kept. Using them again may require the same plugin and models.', { name: plugin.label })}</p>
        <div className="row">
          <Button variant="secondary" onClick={() => setRemove(false)}>{t('Cancel')}</Button>
          <Button onClick={() => change('remove')}>{t('Confirm removal')}</Button>
        </div>
      </> : <>
        {current?.state === 'killed' && <p role="status">{t('Canceled')}</p>}
        {(local || online) && <p>{t('Install only from a trusted source. Plugins run with your account permissions.')}</p>}
        {local && <>
          <input type="file" accept=".tar" hidden ref={input} onChange={event => {
            const selected = event.target.files[0]
            if (!selected) return
            event.target.value = ''
            setFile(selected)
            setError(null)
            setTask(null)
          }} />
          {file && <p role="status"><bdi>{file.name}</bdi> · {t('{size} bytes', { size: number(file.size) })}</p>}
        </>}
        <div className="row">
          {local && file && <Button onClick={() => change('install', file)}>{t('Install from file')}</Button>}
          {local && <Button variant={file || actions.includes('enable') ? 'secondary' : 'primary'} onClick={() => input.current.click()}>
            {file ? t('Choose another file') : t('Choose TAR file')}
          </Button>}
          {local && file && <Button variant="quiet" onClick={() => { setFile(null); setError(null) }}>{t('Clear selected file')}</Button>}
          {online && !file && <Button variant={local ? 'secondary' : 'primary'} onClick={() => change('install')}>
            {t('Download and install')}
          </Button>}
          {!file && actions.includes('enable') && <Button onClick={() => change('enable')}>{t('Enable plugin')}</Button>}
          {!file && actions.includes('disable') && <Button variant="secondary" onClick={() => change('disable')}>{t('Disable plugin')}</Button>}
          {!file && actions.includes('remove') && <Button variant="quiet" onClick={() => setRemove(true)}>{t('Remove plugin')}</Button>}
        </div>
      </>}
  </section>
}
