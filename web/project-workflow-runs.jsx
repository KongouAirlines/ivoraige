import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { navigate, projectDocumentPath, projectTaskPath } from './navigation.mjs'
import { Button, ErrorBox, Select, status, useRemote } from './ui.jsx'
import { workflowCopy } from './project-workflow-copy.mjs'
import { workflowLabel } from './project-workflow-editor.jsx'
import { hasWorkflowOperation, projectWorkflowPath, runInputs } from './project-workflow-state.mjs'

const enc = encodeURIComponent
const LIVE = new Set(['queued', 'running', 'cancelling', 'canceling', 'waiting', 'waiting-for-decision', 'waitingForDecision'])
const makeIdempotencyKey = () => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  return 'web-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}
const signatureOf = request => JSON.stringify(request)
const emptyObject = Object.freeze({})

function RunStatus({ state }) {
  const t = workflowCopy(useLocale())
  if (['waiting', 'waiting-for-decision', 'waitingForDecision'].includes(state)) return <span className="status">{t('Waiting for your decision')}</span>
  if (['unknown', 'outcome-unknown'].includes(state)) return <span className="status">{t('Unknown outcome')}</span>
  return status(state)
}

function Reference({ value, projectId, documents }) {
  const locale = useLocale()
  if (!value) return null
  if (typeof value !== 'object') return <code>{String(value)}</code>
  const document = documents.find(item => item.id === value.id || item.id === value.documentId)
  if ((value.type === 'document' || value.type === 'translation') && document)
    return <><a data-ui="text-link" href={`#${projectDocumentPath(projectId, document.id, {
      taskId: value.type === 'translation' ? value.taskId ?? value.id : undefined,
    })}`}>{document.title}</a>{value.version != null && value.version !== 'current' && <small> · {String(value.version)}</small>}</>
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
  const external = planned?.steps.some(step => step.capability?.effect === 'external') ?? false
  const requiredInputs = planned?.requiredInputs ?? []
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
      if (!Array.isArray(value.steps) || !Array.isArray(value.requiredInputs)) throw new Error(t('Workflow definition is not available.'))
      if (alive.current) setPlan({ signature, value })
    } catch (failure) {
      if (alive.current) setError(failure)
    } finally {
      busyRef.current = false
      if (alive.current) setBusy('')
    }
  }
  async function start() {
    if (blocked || !planned || busyRef.current || missingInput || (external && !authorized)) return
    const isCurrent = captureRouteVisit()
    busyRef.current = true
    setBusy('run')
    setError(null)
    setRequestFailed(false)
    if (uncertain.current?.signature !== signature) uncertain.current = { signature, id: makeIdempotencyKey() }
    try {
      const { run } = await api(path + '/runs', { method: 'POST', body: {
        ...request, idempotencyKey: uncertain.current.id, ...(external && authorized ? { confirmedExternal: true } : {}),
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
          return type === 'document' ? <label className="workflow-field" key={name}><span>{label}</span>
            <Select value={selection[name] ?? ''} onChange={event => { reset(); setSelection({ ...selection, [name]: event.target.value }) }}>
              <option value="">{t('Choose a document')}</option>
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
        <p>{t('This run can send selected content to an external service and may incur charges.')}</p>
        <label className="workflow-checkbox"><input type="checkbox" checked={authorized} disabled={Boolean(busy)}
          onChange={event => setAuthorized(event.target.checked)} /> {t('Confirm external calls for this run')}</label>
      </div>}
      {hasWorkflowOperation(capabilities, 'start') &&
        <Button type="button" busy={busy === 'run'} disabled={blocked || missingInput || (external && !authorized)}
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

export function WorkflowRunDetails({ projectId, runId, documents, capabilities, epoch, onUpdate, visible }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const [tick, setTick] = useState(0)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const updating = useRef(false)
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
      if (!document.hidden) timer = setTimeout(() => setTick(value => value + 1), 1600)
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
  async function act(name, body = {}) {
    if (updating.current || !hasWorkflowOperation(capabilities, name)) return
    updating.current = true
    setBusy(true)
    setError(null)
    try {
      const { run: updated } = await api(endpoint + '/' + name, { method: 'POST', body })
      if (alive.current) {
        if (updated?.id === runId) data.setValue(updated)
        setTick(value => value + 1)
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
          if (!external || globalThis.confirm(t('Retrying may repeat an external call and may incur charges. Send again?')))
            void act('resume', external ? { confirmedExternal: true } : undefined)
        }}>{t('Resume run')}</Button>}
    </div>
    {steps.length > 0 && <ol className="workflow-step-list">
      {steps.map(step => {
        const operation = step.operation ?? runDefinition?.steps?.find(item => item.id === step.id)?.operation
        const attempts = run.attempts?.[step.id] ?? step.attempts ?? []
        const retry = retries.has(step.id)
        return <li className="workflow-step" key={step.id}>
          <div className="workflow-step-head">
            <h4>{operation ? workflowLabel(locale, operation) : step.id}</h4> <RunStatus state={step.state} />
          </div>
          <ErrorBox message={step.error} />
          {step.taskId && <a data-ui="text-link" href={`#${projectTaskPath(projectId, step.taskId)}`}>{t('Job details')}</a>}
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
              if (globalThis.confirm(t(external
                ? 'Retrying may repeat an external call and may incur charges. Send again?'
                : 'Retry this step and its affected downstream steps? Existing results will not be overwritten.')))
                void act('retry', { stepId: step.id, ...(external ? { confirmedExternal: true } : {}) })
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
