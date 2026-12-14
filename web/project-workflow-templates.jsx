import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { navigate } from './navigation.mjs'
import { Button, ErrorBox, Select, useRemote } from './ui.jsx'
import { workflowCopy } from './project-workflow-copy.mjs'
import { WorkflowParameterField, workflowLabel } from './project-workflow-editor.jsx'
import { projectWorkflowPath } from './project-workflow-state.mjs'

const enc = encodeURIComponent

export function SaveWorkflowTemplate({ projectId, workflow, templates, dirty, onSave }) {
  const t = workflowCopy(useLocale())
  const [templateId, setTemplateId] = useState('')
  const [previous, setPrevious] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [saved, setSaved] = useState(null)
  const pending = useRef(false)
  const chosen = templates.find(template => template.id === templateId)
  const current = Boolean(!templateId || (previous && previous === chosen?.latestRevisionId))
  const workRevision = workflow.revision?.id
  if (!workRevision) return null
  async function save(event) {
    event.preventDefault()
    if (pending.current || !name.trim() || dirty || !current) return
    pending.current = true
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      const { template } = await api(`/projects/${enc(projectId)}/workflow-templates`, { method: 'POST', body: {
        workflowId: workflow.id, workflowRevisionId: workRevision,
        ...(templateId ? { templateId, expectedRevisionId: previous } : {}), name: name.trim(),
      } })
      setSaved(template)
      setTemplateId('')
      setPrevious(null)
      setName('')
      onSave()
    } catch (failure) { setError(failure) }
    finally { pending.current = false; setBusy(false) }
  }
  return <details className="workflow-template">
    <summary>{t('Save as template')}</summary>
    <form className="workflow-group" onSubmit={save}>
      <p className="muted">{t('A template keeps the reusable steps, not documents or service credentials.')}</p>
      {templates.length > 0 && <label className="workflow-field"><span>{t('Template to update')}</span>
        <Select aria-label={t('Template to update')} value={templateId} disabled={busy} onChange={event => {
          const id = event.target.value
          const selection = templates.find(template => template.id === id)
          setTemplateId(id)
          setPrevious(selection?.latestRevisionId ?? null)
          setName(selection?.name ?? '')
          setSaved(null)
        }}>
          <option value="">{t('Create a separate template')}</option>
          {templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
        </Select>
      </label>}
      <label className="workflow-field"><span>{t('Template name')}</span>
        <input data-ui="input" value={name} onChange={event => setName(event.target.value)} maxLength={160} required disabled={busy} />
      </label>
      {!current && <p role="status">{t('The template changed. Select it again to work from its latest version.')}</p>}
      {dirty && <p role="status">{t('Save your changes before saving a template.')}</p>}
      {saved && <p role="status">{t('Template saved')} · {saved.name}</p>}
      <ErrorBox message={error} />
      <Button type="submit" variant="secondary" busy={busy} disabled={!name.trim() || dirty || !current}>{t('Save as template')}</Button>
    </form>
  </details>
}

function Instantiate({ projectId, template, capabilities, captureRouteVisit, onCreate }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const [name, setName] = useState(template.name)
  const [parameters, setParameters] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const pending = useRef(false)
  const definition = template.revision?.definition
  if (!definition) return null
  const unsupported = new Set()
  const missing = definition.steps.flatMap(step => {
    const fields = capabilities.find(item => item.operation === step.operation)?.parameterFields ?? []
    return (template.revision.missingParameters?.[step.id] ?? []).map(fieldName => {
      const field = fields.find(item => item.name === fieldName)
      if (!field || (field.type === 'model' && !field.options?.length)) unsupported.add(step.id + '/' + fieldName)
      return { step, fieldName, field }
    })
  })
  const incomplete = missing.some(({ step, fieldName }) => !Object.hasOwn(parameters[step.id] ?? {}, fieldName))
  async function instantiate(event) {
    event.preventDefault()
    if (pending.current || !name.trim() || incomplete || unsupported.size) return
    const isCurrent = captureRouteVisit()
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      const { workflow } = await api(`/projects/${enc(projectId)}/workflow-templates/${enc(template.id)}/instantiate`,
        { method: 'POST', body: { revisionId: template.revision.id, name: name.trim(), parameters } })
      if (!workflow?.id) throw new Error(t('Workflow definition is not available.'))
      if (isCurrent()) {
        onCreate(workflow)
        navigate(projectWorkflowPath(projectId, { workflowId: workflow.id }))
      }
    } catch (failure) { setError(failure) }
    finally { pending.current = false; setBusy(false) }
  }
  return <form className="workflow-group" onSubmit={instantiate}>
    <p>{t('Version')} <code>{template.revision.id}</code></p>
    <ol className="workflow-template-steps">
      {definition.steps.map(step => <li key={step.id}>{workflowLabel(locale, step.operation)} · {step.id}</li>)}
    </ol>
    <label className="workflow-field"><span>{t('Workflow name')}</span>
      <input data-ui="input" value={name} onChange={event => setName(event.target.value)} maxLength={160} required disabled={busy} />
    </label>
    {missing.length > 0 && <fieldset className="workflow-group" disabled={busy}>
      <legend>{t('Parameters to set locally')}</legend>
      {missing.map(({ step, fieldName, field }) => <div key={step.id + '/' + fieldName}>
        {unsupported.has(step.id + '/' + fieldName) ? <p role="status">{step.id} · {workflowLabel(locale, fieldName)} · {t('This parameter has no local choice available.')}</p> :
          <WorkflowParameterField label={`${step.id} · ${workflowLabel(locale, fieldName, field.labels)}`}
            field={{ ...field, required: true }} value={parameters[step.id]?.[fieldName]} disabled={busy} onChange={value => {
              const next = { ...parameters[step.id] }
              if (value === undefined) delete next[fieldName]
              else next[fieldName] = value
              setParameters({ ...parameters, [step.id]: next })
            }} />}
      </div>)}
    </fieldset>}
    <ErrorBox message={error} />
    <Button type="submit" variant="secondary" busy={busy} disabled={!name.trim() || incomplete || unsupported.size > 0}>
      {t('Create from saved template')}
    </Button>
  </form>
}

export function SavedWorkflowTemplates({ projectId, templates, capabilities, captureRouteVisit, onCreate }) {
  const t = workflowCopy(useLocale())
  const [selected, setSelected] = useState('')
  const [tick, setTick] = useState(0)
  const latest = templates.find(template => template.id === selected)
  const data = useRemote(
    () => latest ? api(`/projects/${enc(projectId)}/workflow-templates/${enc(latest.id)}?revisionId=${enc(latest.latestRevisionId)}`) : Promise.resolve(null),
    [projectId, latest?.id, latest?.latestRevisionId, tick],
  )
  const template = data.value?.template?.id === selected && data.value.template.revision?.id === latest?.latestRevisionId
    ? data.value.template : null
  if (!templates.length) return null
  return <details className="workflow-template">
    <summary>{t('Saved templates')}</summary>
    <label className="workflow-field"><span>{t('Saved templates')}</span>
      <Select value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">{t('Choose a template')}</option>
        {templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
      </Select>
    </label>
    {selected && data.loading && <p role="status">{t('Loading workflow…')}</p>}
    <ErrorBox message={data.error} onRetry={() => setTick(value => value + 1)} />
    {template && <Instantiate key={template.revision.id} projectId={projectId} template={template}
      capabilities={capabilities} captureRouteVisit={captureRouteVisit} onCreate={onCreate} />}
  </details>
}
