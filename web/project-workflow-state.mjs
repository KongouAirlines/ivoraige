import { projectPath } from './navigation.mjs'

export const workflowOps = Object.freeze({
  list: 'listProjectWorkflows',
  read: 'getProjectWorkflow',
  save: 'saveProjectWorkflow',
  capabilities: 'listProjectWorkflowCapabilities',
  templates: 'listProjectWorkflowTemplates',
  template: 'getProjectWorkflowTemplate',
  saveTemplate: 'saveProjectWorkflowTemplate',
  instantiate: 'instantiateProjectWorkflowTemplate',
  plan: 'planProjectWorkflow',
  start: 'startProjectWorkflowRun',
  run: 'getProjectWorkflowRun',
  cancel: 'cancelProjectWorkflowRun',
  resume: 'resumeProjectWorkflowRun',
  retry: 'retryProjectWorkflowStep',
  decide: 'decideProjectWorkflowStep',
})

export const hasWorkflowOperation = (capabilities, op) =>
  capabilities?.operations?.some(operation => operation.id === workflowOps[op] && operation.available) === true

export function projectWorkflowPath(projectId, { workflowId, runId, create, revisionId } = {}) {
  const query = new URLSearchParams({ view: 'workflows' })
  if (workflowId) query.set('workflow', workflowId)
  if (runId) query.set('run', runId)
  if (revisionId && workflowId) query.set('revision', revisionId)
  if (create) query.set('new', '1')
  return `${projectPath(projectId)}?${query}`
}

export function projectWorkflowLocation(path) {
  const query = new URLSearchParams(path?.split('?')[1] ?? '')
  if (query.get('view') !== 'workflows') return null
  return { workflowId: query.get('workflow') || null, runId: query.get('run') || null, revisionId: query.get('revision') || null, create: query.get('new') === '1' }
}

export const blankDefinition = () => ({ inputs: {}, steps: [], outputs: {} })

export const updateStep = (definition, id, update) => ({
  ...definition, steps: definition.steps.map(step => step.id === id ? update(step) : step),
})

export function moveStep(definition, index, direction) {
  const next = index + direction
  if (index < 0 || next < 0 || index >= definition.steps.length || next >= definition.steps.length) return definition
  const steps = [...definition.steps]
  ;[steps[index], steps[next]] = [steps[next], steps[index]]
  return { ...definition, steps }
}

export function nextStepId(definition, base = 'step') {
  const occupied = new Set(definition.steps.map(step => step.id))
  let count = 1
  while (occupied.has(`${base}-${count}`)) count++
  return `${base}-${count}`
}

export function withoutStep(definition, stepId) {
  return {
    ...definition,
    steps: definition.steps.filter(step => step.id !== stepId).map(step => ({
      ...step, bindings: Object.fromEntries(Object.entries(step.bindings ?? {}).filter(([, value]) => value.step !== stepId)),
    })),
    outputs: Object.fromEntries(Object.entries(definition.outputs).filter(([, value]) => value.step !== stepId)),
  }
}

export const stepHasDependents = (definition, stepId) =>
  definition.steps.some(step => Object.values(step.bindings ?? {}).some(binding => binding.step === stepId)) ||
  Object.values(definition.outputs).some(output => output.step === stepId)

const portKey = descriptor => typeof descriptor === 'string' ? descriptor
  : descriptor && `${descriptor.type}:${descriptor.version ?? 1}:${descriptor.cardinality ?? 'one'}`

const compatible = (source, target) => {
  if (!source || !target) return false
  if (typeof source === 'string' && typeof target !== 'string')
    return source === target.type && (target.version ?? 1) === 1 && (target.cardinality ?? 'one') === 'one'
  if (typeof source !== 'string' && typeof target === 'string') return compatible(target, source)
  return portKey(source) === portKey(target)
}

export function workflowBindingChoices(definition, descriptors, stepId, port) {
  // A candidate may occur later in presentation order, but it must never
  // reach back to the edited step through explicit dependency edges.
  const stepFor = new Map(definition.steps.map(step => [step.id, step]))
  function reachesEdited(id, seen = new Set()) {
    if (id === stepId) return true
    if (seen.has(id)) return false
    seen.add(id)
    return Object.values(stepFor.get(id)?.bindings ?? {}).some(binding =>
      binding.step && reachesEdited(binding.step, seen))
  }
  return [
    ...Object.entries(definition.inputs).filter(([, input]) => compatible(input, port))
      .map(([name]) => ({ input: name })),
    ...definition.steps.filter(step => !reachesEdited(step.id)).flatMap(step => {
      const outputs = descriptors.get(step.operation)?.outputs ?? {}
      return Object.entries(outputs).filter(([, output]) => compatible(output, port))
        .map(([output]) => ({ step: step.id, output }))
    }),
  ]
}

export function runInputs(definition, selected, documents) {
  const byId = new Map(documents.map(document => [document.id, document]))
  return Object.fromEntries(Object.entries(definition.inputs).flatMap(([name, input]) => {
    const type = typeof input === 'string' ? input : input.type
    const asRef = id => byId.has(id) ? { type: 'document', id, version: 'current' } : null
    if (type === 'document[]') {
      if (!Array.isArray(selected[name])) return []
      const documents = selected[name].map(asRef).filter(Boolean)
      return documents.length ? [[name, documents]] : []
    }
    const ref = type === 'document' ? asRef(selected[name]) : null
    return ref ? [[name, ref]] : []
  }))
}

export const workflowOutputChoices = (definition, descriptors) => [
  ...Object.keys(definition.inputs).map(input => ({ input })),
  ...definition.steps.flatMap(step => Object.keys(descriptors.get(step.operation)?.outputs ?? {})
    .map(output => ({ step: step.id, output }))),
]

export const validPortName = value => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)

export function removeInput(definition, name) {
  return {
    ...definition,
    inputs: Object.fromEntries(Object.entries(definition.inputs).filter(([key]) => key !== name)),
    steps: definition.steps.map(step => ({
      ...step, bindings: Object.fromEntries(Object.entries(step.bindings ?? {}).filter(([, value]) => value.input !== name)),
    })),
    outputs: Object.fromEntries(Object.entries(definition.outputs).filter(([, value]) => value.input !== name)),
  }
}

export function builtInWorkflowTemplates(capabilities) {
  const enabled = new Set(capabilities.filter(item => item.available !== false).map(item => item.operation))
  const doc = { input: 'document' }
  const artifact = step => ({ step, output: 'artifact' })
  return [
    ...(enabled.has('sourceExport') ? [{ id: 'builtin-source', name: 'Export structured source',
      labels: { en: 'Export structured source', 'zh-CN': '导出原文结构' },
      definition: { inputs: { document: 'document' }, steps: [
        { id: 'export', operation: 'sourceExport', bindings: { document: doc }, params: { format: 'md' } },
      ], outputs: { result: artifact('export') } } }] : []),
    ...(enabled.has('directTranslate') && enabled.has('directExport') ? [{ id: 'builtin-direct', name: 'Direct translation and export',
      labels: { en: 'Direct translation and export', 'zh-CN': '直接翻译并导出' },
      definition: { inputs: { document: 'document' }, steps: [
        { id: 'translate', operation: 'directTranslate', bindings: { document: doc }, params: {} },
        { id: 'export', operation: 'directExport', bindings: { translation: { step: 'translate', output: 'translation' } },
          params: { format: 'md' } },
      ], outputs: { result: artifact('export') } } }] : []),
  ]
}
