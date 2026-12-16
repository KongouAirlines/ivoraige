import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { navigate } from './navigation.mjs'
import { useLocale } from './interface-locale.jsx'
import { Button, ErrorBox, Select, useSavingGuard } from './ui.jsx'
import { workflowCopy } from './project-workflow-copy.mjs'
import {
  blankDefinition, moveStep, nextStepId, projectWorkflowPath, removeInput, stepHasDependents, updateStep,
  validPortName, withoutStep, workflowBindingChoices, workflowOutputChoices,
} from './project-workflow-state.mjs'

const enc = encodeURIComponent
const knownLabels = {
  sourceExport: ['Export source structure', '导出原文结构'],
  directTranslate: ['Direct translation', '直接翻译'],
  chooseOutput: ['Choose an output', '人工选取产物'],
  directExport: ['Export direct translation', '导出直接译文'],
  document: ['Document', '文档'],
  artifact: ['Output file', '产物文件'],
  translation: ['Frozen translation', '冻结译文'],
  targetLang: ['Target language', '目标语言'],
  format: ['Format', '格式'],
}

export function workflowLabel(locale, value, labels) {
  const fallback = knownLabels[value]?.[locale.lang === 'zh-CN' ? 1 : 0] ?? value
  return labels && typeof labels === 'object' ? locale.label(labels, fallback) : fallback
}

function bindingLabel(value, t) {
  return 'input' in value ? `${t('Input')} · ${value.input}` : `${value.step} · ${value.output}`
}

function BindingSelect({ label, choices, value, onChange, output = false, disabled }) {
  const t = workflowCopy(useLocale())
  const serialized = value ? JSON.stringify(value) : ''
  const found = choices.some(choice => JSON.stringify(choice) === serialized)
  return <label className="workflow-field"><span>{label}</span>
    <Select value={serialized} disabled={disabled} onChange={event => {
      const selected = choices.find(choice => JSON.stringify(choice) === event.target.value)
      onChange(selected)
    }}>
      <option value="">{t(output ? 'Choose an output' : 'Unconnected')}</option>
      {!found && serialized && <option value={serialized} disabled>{t('Stored binding is no longer available')} · {bindingLabel(value, t)}</option>}
      {choices.map(choice => <option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>{bindingLabel(choice, t)}</option>)}
    </Select>
  </label>
}

export function WorkflowParameterField({ field, value, onChange, disabled, label: displayLabel }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const label = displayLabel ?? workflowLabel(locale, field.name, field.labels)
  const choices = field.options ?? field.enum ?? field.values
  const readValue = value ?? field.default
  if (Array.isArray(choices)) return <label className="workflow-field"><span>{label}</span>
    <Select value={readValue == null ? '' : JSON.stringify(readValue)} disabled={disabled} onChange={event => {
      onChange(event.target.value === '' ? undefined : JSON.parse(event.target.value))
    }}>
      {(!field.required || readValue == null) && <option value="">{t(field.type === 'model' && !field.required ? 'Use the configured default service' : 'Choose a value')}</option>}
      {choices.map(option => {
        const candidate = option?.value ?? option
        return <option key={JSON.stringify(candidate)} value={JSON.stringify(candidate)}>
          {option?.labels ? locale.label(option.labels, String(candidate)) : option?.label ?? String(candidate)}
        </option>
      })}
      {readValue != null && !choices.some(option => JSON.stringify(option?.value ?? option) === JSON.stringify(readValue)) &&
        <option value={JSON.stringify(readValue)} disabled>{String(readValue)} · {t('Stored binding is no longer available')}</option>}
    </Select>
  </label>
  if (field.type === 'boolean') return <label className="workflow-checkbox">
    <input type="checkbox" checked={Boolean(readValue)} disabled={disabled} onChange={event => onChange(event.target.checked)} /> {label}
  </label>
  if (['string', 'language', 'integer', 'number'].includes(field.type)) {
    const numeric = field.type === 'integer' || field.type === 'number'
    return <label className="workflow-field"><span>{label}{field.required ? ` · ${t('Required')}` : ''}</span>
      <input data-ui="input" type={numeric ? 'number' : 'text'} step={field.type === 'integer' ? 1 : 'any'}
        min={numeric ? field.min : undefined} max={numeric ? field.max : undefined}
        maxLength={field.maxLength} required={field.required} value={readValue ?? ''} disabled={disabled}
        onChange={event => onChange(event.target.value === '' ? undefined : numeric ? event.target.valueAsNumber : event.target.value)} />
    </label>
  }
  return null
}

const fieldIsEditable = field =>
  ['string', 'language', 'integer', 'number', 'boolean'].includes(field.type) || Array.isArray(field.options ?? field.enum ?? field.values)

function StepEditor({ definition, step, index, descriptors, onUpdate, disabled }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const capability = descriptors.get(step.operation)
  const fields = capability?.parameterFields ?? []
  const parameterNames = new Set(fields.filter(fieldIsEditable).map(field => field.name))
  const operationChoices = [...descriptors].filter(([, item]) => item.available !== false)
  function replace(operation) {
    if (!operation || operation === step.operation) return
    if (!globalThis.confirm(t('Replacing the step disconnects its inputs and outputs. Continue?'))) return
    const stripped = withoutStep(definition, step.id)
    const steps = [...stripped.steps]
    steps.splice(index, 0, { id: step.id, operation, bindings: {}, params: {} })
    onUpdate({ ...stripped, steps })
  }
  return <li className="workflow-step">
    <div className="workflow-step-head">
      <h4>{t('Step')} {index + 1} · {workflowLabel(locale, step.operation, capability?.labels)}</h4>
      <span className="muted">{step.id}</span>
    </div>
    <label className="workflow-field"><span>{t('Choose a capability')}</span>
      <Select aria-label={`${t('Choose a capability')} · ${step.id}`} value={step.operation} disabled={disabled}
        onChange={event => replace(event.target.value)}>
        {!operationChoices.some(([id]) => id === step.operation) &&
          <option value={step.operation} disabled>{workflowLabel(locale, step.operation, capability?.labels)}</option>}
        {operationChoices.map(([operation, item]) => <option key={operation} value={operation}>
          {workflowLabel(locale, operation, item.labels)}
        </option>)}
      </Select>
    </label>
    {(!capability || capability.available === false) && <p role="status">{t('Capability is not installed or is unavailable')}</p>}
    {Object.entries(capability?.inputs ?? {}).map(([name, type]) => <BindingSelect key={name}
      label={`${t('Input')} · ${workflowLabel(locale, name)} · ${workflowLabel(locale, typeof type === 'string' ? type : type.type)}`}
      choices={workflowBindingChoices(definition, descriptors, step.id, type)} value={step.bindings?.[name]} disabled={disabled}
      onChange={selected => onUpdate(updateStep(definition, step.id, current => {
        const bindings = { ...current.bindings }
        if (selected) bindings[name] = selected
        else delete bindings[name]
        return { ...current, bindings }
      }))} />)}
    {Object.keys(capability?.outputs ?? {}).length > 0 && <dl className="workflow-ports">
      {Object.entries(capability.outputs).map(([name, type]) => <React.Fragment key={name}>
        <dt>{t('Output')} · {workflowLabel(locale, name)}</dt><dd>{workflowLabel(locale, typeof type === 'string' ? type : type.type)}</dd>
      </React.Fragment>)}
    </dl>}
    {fields.map(field => <WorkflowParameterField key={field.name} field={field} value={step.params?.[field.name]} disabled={disabled}
      onChange={value => onUpdate(updateStep(definition, step.id, current => {
        const params = { ...current.params }
        if (value === undefined) delete params[field.name]
        else params[field.name] = value
        return { ...current, params }
      }))} />)}
    {Object.keys(step.params ?? {}).some(key => !parameterNames.has(key)) && <p className="muted">{t('Advanced options are preserved when saving.')}</p>}
    <div className="workflow-actions">
      <Button type="button" variant="quiet" aria-label={`${t('Move up')} · ${step.id}`} disabled={disabled || index === 0}
        onClick={() => onUpdate(moveStep(definition, index, -1))}>{t('Move up')}</Button>
      <Button type="button" variant="quiet" aria-label={`${t('Move down')} · ${step.id}`} disabled={disabled || index === definition.steps.length - 1}
        onClick={() => onUpdate(moveStep(definition, index, 1))}>{t('Move down')}</Button>
      <Button type="button" variant="quiet" aria-label={`${t('Remove step')} · ${step.id}`} disabled={disabled} onClick={() => {
        if (!stepHasDependents(definition, step.id) ||
            globalThis.confirm(t('Remove this step and disconnect the affected inputs and outputs? Saved versions will not change.')))
          onUpdate(withoutStep(definition, step.id))
      }}>{t('Remove step')}</Button>
    </div>
  </li>
}

export function WorkflowEditor({ projectId, saved, capabilities, templates, canSave, historical, onDirtyChange, captureRouteVisit, onSaved }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const revision = saved?.revision
  const [name, setName] = useState(saved?.name ?? '')
  const [definition, setDefinition] = useState(() => revision?.definition ?? blankDefinition())
  const [inputName, setInputName] = useState('')
  const [inputType, setInputType] = useState('')
  const [outputName, setOutputName] = useState('')
  const [outputSource, setOutputSource] = useState()
  const [addOperation, setAddOperation] = useState('')
  const [templateKey, setTemplateKey] = useState('')
  const [busy, setBusy] = useState(false)
  useSavingGuard(busy)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState('')
  const [baseline, setBaseline] = useState(() => ({ name: saved?.name ?? '', definition: revision?.definition ?? blankDefinition(), revisionId: revision?.id }))
  const saving = useRef(false)
  const alive = useRef(false)
  const dirty = name !== baseline.name || JSON.stringify(definition) !== JSON.stringify(baseline.definition)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    onDirtyChange(dirty || busy)
    return () => onDirtyChange(false)
  }, [dirty, busy, onDirtyChange])
  useEffect(() => {
    // A refresh can expose an external save. Never overwrite local edits or
    // silently replace their concurrency token with the new server revision.
    if (saved && revision && revision.id !== baseline.revisionId && !dirty && !busy) {
      setName(saved.name)
      setDefinition(revision.definition)
      setBaseline({ name: saved.name, definition: revision.definition, revisionId: revision.id })
    }
  }, [saved, revision, dirty, busy, baseline.revisionId])

  const descriptors = new Map(capabilities.map(item => [item.operation, item]))
  const selectable = capabilities.filter(item => item.available !== false)
  const inputTypes = [...new Set(selectable.flatMap(item => Object.values(item.inputs ?? {}))
    .filter(type => typeof type === 'string'))].sort()
  const selectedInputType = inputTypes.includes(inputType) ? inputType : inputTypes[0] ?? ''
  const outputChoices = workflowOutputChoices(definition, descriptors)
  const template = templates.find(item => item.id === templateKey)
  const canEdit = canSave && !busy
  const submittable = Boolean(name.trim() && Object.keys(definition.outputs).length)
  const hasInput = value => Object.prototype.hasOwnProperty.call(definition.inputs, value)
  const hasOutput = value => Object.prototype.hasOwnProperty.call(definition.outputs, value)

  function addInput() {
    const key = inputName.trim()
    if (!validPortName(key) || hasInput(key) || !selectedInputType) return
    setDefinition({ ...definition, inputs: { ...definition.inputs, [key]: selectedInputType } })
    setInputName('')
  }
  function addOutput() {
    const key = outputName.trim()
    if (!validPortName(key) || hasOutput(key) || !outputSource) return
    setDefinition({ ...definition, outputs: { ...definition.outputs, [key]: outputSource } })
    setOutputName('')
    setOutputSource(undefined)
  }
  async function save(copy = false) {
    if (!canEdit || !submittable || saving.current) return
    const isCurrent = captureRouteVisit()
    saving.current = true
    setBusy(true)
    setError(null)
    setMessage('')
    const workflowId = !copy && saved?.id
    const path = `/projects/${enc(projectId)}/workflows${workflowId ? '/' + enc(workflowId) : ''}`
    try {
      const { workflow } = await api(path, { method: workflowId ? 'PATCH' : 'POST', body: {
        name: name.trim(), definition,
        ...(workflowId ? { workflowId, expectedRevisionId: baseline.revisionId } : {}),
      } })
      if (!workflow?.id) throw new Error(t('Workflow definition is not available.'))
      if (!alive.current) return
      const savedDefinition = workflow.revision?.definition ?? definition
      setName(workflow.name)
      setDefinition(savedDefinition)
      setBaseline({ name: workflow.name, definition: savedDefinition, revisionId: workflow.revision?.id ?? workflow.latestRevisionId })
      setMessage(t('Workflow saved'))
      setBusy(false)
      onDirtyChange(false)
      onSaved(workflow)
      if (isCurrent() && !workflowId) navigate(projectWorkflowPath(projectId, { workflowId: workflow.id }))
    } catch (failure) {
      if (alive.current) setError(failure)
    } finally {
      saving.current = false
      if (alive.current) setBusy(false)
    }
  }

  return <section className="workflow-editor" aria-label={t('Workflow name')}>
    <form className="workflow-editor-form" onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="workflow-editor-head">
        <label className="workflow-field"><span>{t('Workflow name')}</span>
          <input data-ui="input" value={name} onChange={event => setName(event.target.value)} maxLength={160}
            required disabled={!canEdit} />
        </label>
        {revision?.id && <div className="workflow-version"><span>{t('Workflow revision')}</span> <code>{revision.id}</code></div>}
      </div>
      {!saved && canSave && templates.length > 0 && <div className="workflow-inline">
        <label className="workflow-field"><span>{t('Workflow templates')}</span>
          <Select value={templateKey} onChange={event => setTemplateKey(event.target.value)} disabled={!canEdit}>
            <option value="">{t('Start without a template')}</option>
            {templates.map(item => <option key={item.id} value={item.id}>{workflowLabel(locale, item.name ?? item.id, item.labels)}</option>)}
          </Select>
        </label>
        <Button type="button" variant="secondary" disabled={!canEdit || !template?.definition} onClick={() => {
          if (dirty && definition.steps.length && !globalThis.confirm(t('Replacing the step disconnects its inputs and outputs. Continue?'))) return
          setDefinition(structuredClone(template.definition))
          setOutputSource(undefined)
          if (!name.trim()) setName(workflowLabel(locale, template.name ?? template.id, template.labels))
        }}>{t('Use template')}</Button>
      </div>}
      <fieldset className="workflow-group" disabled={!canEdit}>
        <legend>{t('Workflow inputs')}</legend>
        {Object.entries(definition.inputs).map(([key, type]) => <div className="workflow-item" key={key}>
          <code>{key}</code><span>{workflowLabel(locale, typeof type === 'string' ? type : type.type)}</span>
          <Button type="button" variant="quiet" aria-label={`${t('Remove input')} · ${key}`} onClick={() => {
            const connected = definition.steps.some(step => Object.values(step.bindings ?? {}).some(value => value.input === key)) ||
              Object.values(definition.outputs).some(value => value.input === key)
            if (connected && !globalThis.confirm(t('Remove this input and disconnect all references to it?'))) return
            setDefinition(removeInput(definition, key)); setOutputSource(undefined)
          }}>{t('Remove input')}</Button>
        </div>)}
        <div className="workflow-inline">
          <label className="workflow-field"><span>{t('Input name')}</span>
            <input data-ui="input" value={inputName} onChange={event => setInputName(event.target.value)} maxLength={64}
              title={t('Use letters, numbers, dashes or underscores, starting with a letter.')} />
          </label>
          <label className="workflow-field"><span>{t('Input type')}</span>
            <Select value={selectedInputType} onChange={event => setInputType(event.target.value)}>
              {inputTypes.map(type => <option key={type} value={type}>{workflowLabel(locale, type)}</option>)}
            </Select>
          </label>
          <Button type="button" variant="secondary" disabled={!validPortName(inputName.trim()) || hasInput(inputName.trim()) || !selectedInputType}
            onClick={addInput}>{t('Add input')}</Button>
        </div>
      </fieldset>
      <fieldset className="workflow-group" disabled={!canEdit}>
        <legend>{t('Steps')}</legend>
        <ol className="workflow-step-list">
          {definition.steps.map((step, index) => <StepEditor key={step.id} definition={definition} step={step}
            index={index} descriptors={descriptors} onUpdate={next => { setDefinition(next); setOutputSource(undefined) }} disabled={!canEdit} />)}
        </ol>
        <div className="workflow-inline">
          <label className="workflow-field"><span>{t('Choose a capability')}</span>
            <Select value={addOperation} onChange={event => setAddOperation(event.target.value)}>
              <option value="">{t(selectable.length ? 'Choose a capability' : 'Waiting for compatible capabilities')}</option>
              {selectable.map(item => <option key={item.operation} value={item.operation}>{workflowLabel(locale, item.operation, item.labels)}</option>)}
            </Select>
          </label>
          <Button type="button" variant="secondary" disabled={!selectable.some(item => item.operation === addOperation)} onClick={() => {
            setDefinition({ ...definition, steps: [...definition.steps, { id: nextStepId(definition), operation: addOperation, bindings: {}, params: {} }] })
          }}>{t('Add step')}</Button>
        </div>
      </fieldset>
      <fieldset className="workflow-group" disabled={!canEdit}>
        <legend>{t('Workflow outputs')}</legend>
        {Object.entries(definition.outputs).map(([key, value]) => <div className="workflow-item" key={key}>
          <code>{key}</code><span>{bindingLabel(value, t)}</span>
          <Button type="button" variant="quiet" aria-label={`${t('Remove output')} · ${key}`} onClick={() => {
            setDefinition({ ...definition, outputs: Object.fromEntries(Object.entries(definition.outputs).filter(([name]) => name !== key)) })
          }}>{t('Remove output')}</Button>
        </div>)}
        <div className="workflow-inline">
          <label className="workflow-field"><span>{t('Output name')}</span>
            <input data-ui="input" value={outputName} onChange={event => setOutputName(event.target.value)} maxLength={64}
              title={t('Use letters, numbers, dashes or underscores, starting with a letter.')} />
          </label>
          <BindingSelect label={t('Choose an output')} output choices={outputChoices} value={outputSource} onChange={setOutputSource} />
          <Button type="button" variant="secondary" disabled={!validPortName(outputName.trim()) || hasOutput(outputName.trim()) || !outputSource}
            onClick={addOutput}>{t('Add output')}</Button>
        </div>
      </fieldset>
      <ErrorBox message={error} />
      {message && <p role="status">{message}</p>}
      {canSave && <div className="workflow-actions">
        <Button type="submit" busy={busy} disabled={!submittable || !dirty}>{t('Save workflow')}</Button>
        {saved && <Button type="button" variant="secondary" disabled={busy || !submittable} onClick={() => void save(true)}>
          {t('Save as a new workflow')}
        </Button>}
        {dirty && <span className="muted">{t('Unsaved changes')}</span>}
      </div>}
    </form>
    {historical && <p><a data-ui="text-link" href={`#${projectWorkflowPath(projectId, { workflowId: saved.id })}`}>
      {t('Show latest revision')}
    </a></p>}
    {saved?.revisions?.length > 1 && <details>
      <summary>{t('Previous revisions')}</summary>
      <ul>{saved.revisions.map(item => <li key={item.id}>
        <a data-ui="text-link" href={`#${projectWorkflowPath(projectId, { workflowId: saved.id, revisionId: item.id })}`}
          aria-current={item.id === revision?.id ? 'page' : undefined}><code>{item.id}</code></a> · {locale.date(item.createdAt)}
      </li>)}</ul>
    </details>}
  </section>
}
