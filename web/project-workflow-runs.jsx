import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { navigate, projectDocumentPath, projectTaskPath } from './navigation.mjs'
import { Button, ErrorBox, Select, status, useRemote } from './ui.jsx'
import { workflowCopy } from './project-workflow-copy.mjs'
import { workflowLabel } from './project-workflow-editor.jsx'
import { hasWorkflowOperation, projectWorkflowPath, runInputs } from './project-workflow-state.mjs'

const enc = encodeURIComponent
const LIVE = new Set(['queued', 'running', 'cancelling', 'canceling', 'paused', 'ready', 'waiting-decision'])
const availableDestinations = value => Array.isArray(value) ? value.filter(row => {
  if (!row || typeof row.stepId !== 'string' || typeof row.model !== 'string' || !row.model.trim() ||
      typeof row.endpoint !== 'string' || !row.endpoint.trim()) return false
  try {
    const url = new URL(row.endpoint)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}) : []
const destinationLabel = ({ stepId, model, endpoint }) => `${stepId} · ${model} · ${endpoint}`
const externalStepIds = steps => steps.filter(step => step.capability?.effect === 'external').map(step => step.id)
const hasDestinations = (rows, expected) => expected.length > 0 && expected.every(id => rows.some(row => row.stepId === id))
const planInputs = value => value && typeof value === 'object' && !Array.isArray(value)
const makeIdempotencyKey = () => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  return 'web-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}
const signatureOf = request => JSON.stringify(request)
const retryIntentStorageKey = (projectId, runId, stepId) =>
  'ivoraige.workflow-retry.' + JSON.stringify([projectId, runId, stepId])

function retryIntent(projectId, runId, stepId, fallback) {
  const key = retryIntentStorageKey(projectId, runId, stepId)
  let id = fallback.get(key)
  if (!id) {
    try { id = globalThis.sessionStorage?.getItem(key) } catch { /* An embedded browser can deny session storage. */ }
  }
  id ||= makeIdempotencyKey()
  fallback.set(key, id)
  try { globalThis.sessionStorage?.setItem(key, id) } catch { /* Keep the token for the current mounted view. */ }
  return { key, id }
}

function forgetRetryIntent(key, fallback) {
  fallback.delete(key)
  try { globalThis.sessionStorage?.removeItem(key) } catch { /* Storage may be unavailable. */ }
}
const emptyObject = Object.freeze({})

function RunStatus({ state }) {
  const t = workflowCopy(useLocale())
  if (state === 'ready') return <span className="status">{t('Ready')}</span>
  if (state === 'blocked') return <span className="status">{t('Blocked')}</span>
  if (state === 'waiting-decision') return <span className="status">{t('Waiting for your decision')}</span>
  if (['unknown', 'outcome-unknown'].includes(state)) return <span className="status">{t('Unknown outcome')}</span>
  return status(state)
}

function Reference({ value, projectId, documents }) {
  const locale = useLocale()
  if (!value) return null
  if (Array.isArray(value)) return <ul>{value.map((item, index) =>
    <li key={index}><Reference value={item} projectId={projectId} documents={documents} /></li>)}</ul>
  if (typeof value !== 'object') return <code>{String(value)}</code>
  const document = documents.find(item => item.id === value.id || item.id === value.documentId)
  if ((value.type === 'document' || value.type === 'translation') && document)
    return <><a data-ui="text-link" href={`#${projectDocumentPath(projectId, document.id, {
      taskId: value.type === 'translation' ? value.taskId ?? value.id : undefined,
    })}`}>{document.title}</a>{value.version != null && value.version !== 'current' && <small> · {String(value.version)}</small>}</>
  if (value.type === 'translation' && value.id)
    return <a data-ui="text-link" href={`#${projectTaskPath(projectId, value.id)}`}>{workflowLabel(locale, 'translation')}</a>
  if (value.type === 'artifact' && value.id)
    return <a data-ui="text-link" href={`/api/artifacts/${enc(value.id)}/download`}>{value.name ?? value.id}</a>
  const title = workflowLabel(locale, value.type ?? '')
  return <>{title && <>{title} · </>}<code>{value.name ?? value.id ?? '—'}</code>
    {value.version != null && value.version !== 'current' && <small> · {String(value.version)}</small>}</>
}

export function WorkflowRunForm({ projectId, workflow, documents, capabilities, dirty, captureRouteVisit, onRun }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const revisionId = workflow.revision?.id ?? workflow.latestRevisionId
  const definition = workflow.revision?.definition
  const [selection, setSelection] = useState({})
  const [targets, setTargets] = useState([])
  const [plan, setPlan] = useState(null)
  const [authorized, setAuthorized] = useState(false)
  const [error, setError] = useState(null)
  const [requestFailed, setRequestFailed] = useState(false)
  const [busy, setBusy] = useState('')
  const busyRef = useRef(false)
  const uncertain = useRef(null)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  if (!definition || !revisionId || !hasWorkflowOperation(capabilities, 'plan')) return null
  const path = `/projects/${enc(projectId)}/workflows/${enc(workflow.id)}`
  const request = { revisionId, targets, inputs: runInputs(definition, selection, documents) }
  const signature = signatureOf(request)
  const planned = plan?.signature === signature ? plan.value : null
  const externalSteps = externalStepIds(planned?.steps ?? [])
  const external = externalSteps.length > 0
  const destinations = availableDestinations(planned?.externalDestinations)
  const externalReady = external && hasDestinations(destinations, externalSteps) &&
    typeof planned.consentToken === 'string' && Boolean(planned.consentToken)
  const requiredInputs = Object.keys(planned?.requiredInputs ?? {})
  const dispatchInputs = Object.fromEntries(requiredInputs.filter(name => request.inputs[name]).map(name => [name, request.inputs[name]]))
  const missingInput = requiredInputs.some(name => !request.inputs[name])
  const blocked = dirty || Boolean(busy)
  const reset = () => { setPlan(null); setAuthorized(false); setError(null); setRequestFailed(false) }
  async function preview(event) {
    event.preventDefault()
    if (blocked || !targets.length || busyRef.current) return
    busyRef.current = true
    setBusy('plan')
    setError(null)
    setRequestFailed(false)
    setAuthorized(false)
    setPlan(null)
    try {
      const response = await api(path + '/plan', { method: 'POST', body: { revisionId, targets } })
      const value = response.plan ?? response
      if (!Array.isArray(value.steps) || !planInputs(value.requiredInputs)) throw new Error(t('Workflow definition is not available.'))
      if (alive.current) setPlan({ signature, value })
    } catch (failure) {
      if (alive.current) setError(failure)
    } finally {
      busyRef.current = false
      if (alive.current) setBusy('')
    }
  }
  async function start() {
    if (blocked || !planned || busyRef.current || missingInput || (external && (!externalReady || !authorized))) return
    const isCurrent = captureRouteVisit()
    busyRef.current = true
    setBusy('run')
    setError(null)
    setRequestFailed(false)
    if (uncertain.current?.signature !== signature) uncertain.current = { signature, id: makeIdempotencyKey() }
    try {
      const { run } = await api(path + '/runs', { method: 'POST', body: {
        ...request, inputs: dispatchInputs, idempotencyKey: uncertain.current.id, ...(external && externalReady && authorized ? { confirmedExternal: true, consentToken: planned.consentToken } : {}),
      } })
      if (!run?.id) throw new Error(t('Workflow run is not available.'))
      uncertain.current = null
      if (alive.current) {
        onRun(run)
        if (isCurrent()) navigate(projectWorkflowPath(projectId, { runId: run.id }))
      }
    } catch (failure) {
      if (alive.current) { setError(failure); setRequestFailed(true) }
    } finally {
      busyRef.current = false
      if (alive.current) setBusy('')
    }
  }

  return <section className="workflow-run-form" aria-label={t('Run a saved workflow')}>
    <h3>{t('Run a saved workflow')}</h3>
    <p className="muted">{t('Review the saved version and selected documents before starting.')}</p>
    {dirty && <p role="status">{t('Save your changes before planning a run.')}</p>}
    <form onSubmit={preview}>
      <fieldset className="workflow-group" disabled={blocked}>
        <legend>{t('Workflow inputs')}</legend>
        {Object.entries(definition.inputs).map(([name, input]) => {
          const type = typeof input === 'string' ? input : input.type
          const label = `${name} · ${workflowLabel(locale, type)}`
          const collection = type === 'document[]'
          return type === 'document' || collection ? <label className="workflow-field" key={name}><span>{label}</span>
            <Select value={selection[name] ?? (collection ? [] : '')} multiple={collection} onChange={event => {
              const value = collection ? [...event.target.selectedOptions].map(option => option.value) : event.target.value
              reset()
              setSelection({ ...selection, [name]: value })
            }}>
              {!collection && <option value="">{t('Choose a document')}</option>}
              {documents.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}
            </Select>
          </label> : <p role="status" key={name}>{label} · {t('This input type has no picker in this version.')}</p>
        })}
      </fieldset>
      <fieldset className="workflow-group" disabled={blocked}>
        <legend>{t('Target outputs')}</legend>
        {Object.keys(definition.outputs).map(name => <label className="workflow-checkbox" key={name}>
          <input type="checkbox" checked={targets.includes(name)} onChange={event => {
            reset(); setTargets(event.target.checked ? [...targets, name] : targets.filter(item => item !== name))
          }} /> {name}
        </label>)}
      </fieldset>
      <Button type="submit" variant="secondary" busy={busy === 'plan'} disabled={blocked || !targets.length}>{t('Preview run')}</Button>
    </form>
    <ErrorBox message={error} />
    {requestFailed && <p role="status">{t('The run may already have been accepted. The next attempt uses the same request identity.')}</p>}
    {planned && !dirty && <section className="workflow-plan" aria-label={t('Review run plan')}>
      <h4>{t('Run plan')}</h4>
      <p>{t('Only the selected outputs and their dependencies will run.')}</p>
      <p>{t('Workflow revision')} <code>{revisionId}</code></p>
      {requiredInputs.length > 0 && <dl className="workflow-ports">{requiredInputs.map(name => <React.Fragment key={name}>
        <dt>{name}</dt><dd>{request.inputs[name]
          ? <Reference value={request.inputs[name]} projectId={projectId} documents={documents} /> : t('Required')}</dd>
      </React.Fragment>)}</dl>}
      <ol>{planned.steps.map(step => <li key={step.id}>{workflowLabel(locale, step.operation)} <code>{step.id}</code></li>)}</ol>
      {external && <div className="workflow-external">
        {externalReady ? <>
          <p>{t('This run can send selected content to an external service and may incur charges.')}</p>
          <ul>{destinations.map(row => <li key={row.stepId}>{destinationLabel(row)}</li>)}</ul>
          <label className="workflow-checkbox"><input type="checkbox" checked={authorized} disabled={Boolean(busy)}
            onChange={event => setAuthorized(event.target.checked)} /> {t('Confirm external calls for this run')}</label>
        </> : <ErrorBox message={t('Cannot verify the external destination. Refresh before sending anything.')} />}
      </div>}
      {hasWorkflowOperation(capabilities, 'start') &&
        <Button type="button" busy={busy === 'run'} disabled={blocked || missingInput || (external && (!externalReady || !authorized))}
          onClick={() => void start()}>{t('Start run')}</Button>}
    </section>}
  </section>
}

function Decision({ action, onDecide, disabled, projectId, documents }) {
  const t = workflowCopy(useLocale())
  const [choice, setChoice] = useState('')
  const choices = Object.entries(action.choices ?? {})
  const active = choices.some(([name]) => name === choice)
  if (!choices.length) return null
  return <section className="workflow-decision" aria-label={t('Waiting for your decision')}>
    <h4>{t('Compare outputs before choosing')}</h4>
    <ul>{choices.map(([name, value]) => <li key={name}><strong>{name}</strong> · <Reference value={value}
      projectId={projectId} documents={documents} /></li>)}</ul>
    <label className="workflow-field"><span>{t('Choose a result')}</span>
      <Select value={active ? choice : ''} onChange={event => setChoice(event.target.value)} disabled={disabled}>
        <option value="">{t('Choose a result')}</option>
        {choices.map(([name]) => <option key={name} value={name}>{name}</option>)}
      </Select>
    </label>
    <Button type="button" variant="secondary" disabled={disabled || !active}
      onClick={() => onDecide({ stepId: action.stepId, choice })}>{t('Submit decision')}</Button>
  </section>
}

export function WorkflowRunDetails({ projectId, runId, documents, capabilities, epoch, onUpdate, visible, captureRouteVisit }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const [tick, setTick] = useState(0)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const updating = useRef(false)
  const retriesInFlight = useRef(new Map())
  const alive = useRef(false)
  const endpoint = `/projects/${enc(projectId)}/runs/${enc(runId)}`
  const data = useRemote(() => api(endpoint).then(response => response.run), [endpoint, epoch, tick])
  const run = data.value
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    const shouldPoll = visible && run && LIVE.has(run.state) && !data.error && !data.loading
    if (!shouldPoll) return
    let timer
    const schedule = () => {
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(() => setTick(value => value + 1),
        ['paused', 'ready', 'waiting-decision'].includes(run.state) ? 4000 : 1600)
    }
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', schedule) }
  }, [visible, run, data.error, data.loading])
  if (data.error || !run) return <section aria-label={t('Workflow run details')}>
    <ErrorBox message={data.error} onRetry={() => setTick(value => value + 1)} />
    {!data.error && <p role="status">{t(data.loading ? 'Loading run…' : 'Workflow run is not available.')}</p>}
  </section>

  const controls = run.availableActions ?? emptyObject
  const decisions = controls.decisions ?? []
  const retries = new Set(controls.retryStepIds ?? [])
  const externalRetries = new Set(controls.retryConfirmedExternalStepIds ?? [])
  const runDefinition = run.definition?.definition ?? run.definition
  const rawSteps = run.steps ?? {}
  const steps = Array.isArray(rawSteps) ? rawSteps : Object.entries(rawSteps).map(([id, state]) => ({ id, ...state }))
  const destinations = availableDestinations(run.externalDestinations)
  function confirmExternal(expected) {
    if (!hasDestinations(destinations, expected)) {
      setError(t('Cannot verify the external destination. Refresh before sending anything.'))
      return false
    }
    const scope = destinations.map(destinationLabel).join('\n')
    return globalThis.confirm(t('Retrying may repeat an external call and may incur charges. Send again?') + '\n\n' + scope)
  }
  async function act(name, body = {}) {
    if (updating.current || !hasWorkflowOperation(capabilities, name)) return
    const isCurrent = captureRouteVisit()
    updating.current = true
    setBusy(true)
    setError(null)
    const retry = name === 'retry' ? retryIntent(projectId, runId, body.stepId, retriesInFlight.current) : null
    try {
      const { run: updated } = await api(endpoint + '/' + name, {
        method: 'POST', body: retry ? { ...body, idempotencyKey: retry.id } : body,
      })
      if (!updated?.id) throw new Error(t('Workflow run is not available.'))
      if (retry) forgetRetryIntent(retry.key, retriesInFlight.current)
      if (alive.current) {
        if (updated.id === runId) {
          data.setValue(updated)
          setTick(value => value + 1)
        } else if (isCurrent()) {
          // Local retries create a derived run, not a rewrite of the old
          // history. Move to the accepted result only from the original view.
          navigate(projectWorkflowPath(projectId, { runId: updated.id }))
        }
        onUpdate(updated)
      }
    } catch (failure) {
      if (alive.current) { setError(failure); setTick(value => value + 1) }
    } finally {
      updating.current = false
      if (alive.current) setBusy(false)
    }
  }
  return <section className="workflow-run-details" aria-label={t('Workflow run details')}>
    <div className="workflow-step-head">
      <h3>{t('Workflow run details')}</h3>
      <Button type="button" variant="quiet" disabled={data.loading} onClick={() => setTick(value => value + 1)}>{locale.t('Refresh')}</Button>
    </div>
    <p><code>{run.id}</code> · <RunStatus state={run.state} /></p>
    {run.priorRunId && <p><a data-ui="text-link" href={`#${projectWorkflowPath(projectId, { runId: run.priorRunId })}`}>
      {t('View prior run')} <code>{run.priorRunId}</code>
    </a></p>}
    {run.workflowId && <p><a data-ui="text-link" href={`#${projectWorkflowPath(projectId, { workflowId: run.workflowId, revisionId: run.revisionId })}`}>
      {t('Workflow revision')} <code>{run.revisionId}</code>
    </a></p>}
    <ErrorBox message={error || run.error} />
    <div className="workflow-actions">
      {controls.cancel === true && hasWorkflowOperation(capabilities, 'cancel') &&
        <Button type="button" variant="secondary" disabled={busy} onClick={() => {
          if (globalThis.confirm(t('Cancel this workflow run?'))) void act('cancel')
        }}>{t('Cancel run')}</Button>}
      {controls.resume === true && hasWorkflowOperation(capabilities, 'resume') &&
        <Button type="button" variant="secondary" disabled={busy} onClick={() => {
          const external = controls.resumeConfirmedExternalRequired === true
          if (!external || confirmExternal(externalStepIds(steps)))
            void act('resume', external ? { confirmedExternal: true } : undefined)
        }}>{t('Resume run')}</Button>}
    </div>
    {steps.length > 0 && <ol className="workflow-step-list">
      {steps.map(step => {
        const operation = step.operation ?? runDefinition?.steps?.find(item => item.id === step.id)?.operation
        const attempts = run.attempts?.[step.id] ?? step.attempts ?? []
        const current = attempts.at(-1)
        const retry = retries.has(step.id)
        const taskId = current?.taskId ?? step.taskId
        const state = current?.state ?? step.state ?? (decisions.some(action => action.stepId === step.id) ? 'waiting-decision' : 'queued')
        return <li className="workflow-step" key={step.id}>
          <div className="workflow-step-head">
            <h4>{operation ? workflowLabel(locale, operation) : step.id}</h4> <RunStatus state={state} />
          </div>
          <ErrorBox message={current?.error ?? step.error} />
          {taskId && <a data-ui="text-link" href={`#${projectTaskPath(projectId, taskId)}`}>{t('Job details')}</a>}
          {attempts.length > 0 && <details>
            <summary>{t('Attempts')} · {attempts.length}</summary>
            <ul>{attempts.map((attempt, index) => <li key={attempt.id ?? index}>
              <RunStatus state={attempt.state} /> {attempt.taskId && <a data-ui="text-link"
                href={`#${projectTaskPath(projectId, attempt.taskId)}`}>{t('Job details')}</a>}
              {attempt.error && <ErrorBox message={attempt.error} />}
            </li>)}</ul>
          </details>}
          {retry && hasWorkflowOperation(capabilities, 'retry') &&
            <Button type="button" variant="secondary" disabled={busy} onClick={() => {
              const external = externalRetries.has(step.id)
              const confirmed = external ? confirmExternal([step.id]) : globalThis.confirm(
                t('Retry this step and its affected downstream steps? Existing results will not be overwritten.'))
              if (confirmed) void act('retry', { stepId: step.id, ...(external ? { confirmedExternal: true } : {}) })
            }}>{t('Retry step')}</Button>}
        </li>
      })}
    </ol>}
    {hasWorkflowOperation(capabilities, 'decide') && decisions.map(action =>
      <Decision key={action.stepId} action={action} projectId={projectId} documents={documents}
        disabled={busy} onDecide={body => void act('decide', body)} />)}
    <h4>{t('Run output')}</h4>
    {Object.keys(run.outputs ?? {}).length > 0 ? <dl className="workflow-ports">
      {Object.entries(run.outputs).map(([name, value]) => <React.Fragment key={name}>
        <dt>{name}</dt><dd><Reference value={value} projectId={projectId} documents={documents} /></dd>
      </React.Fragment>)}
    </dl> : <p className="muted">{t('No run output yet.')}</p>}
  </section>
}
