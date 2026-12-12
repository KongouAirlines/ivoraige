import { KernelError } from './errors.mjs'

export const invalidWorkflow = (message, details) => new KernelError('INVALID_ARGUMENT', message, details)
const invalid = (message, details) => { throw invalidWorkflow(message, details) }
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const secretField = /^(?:api[-_]?key|access[-_]?token|authorization|credential(?:s|value)?|password|secret|private[-_]?key)$/i
export const own = (object, key) => object != null && Object.hasOwn(object, key) ? object[key] : undefined
export const workflowKey = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(value) && !forbidden.has(value)
const typePattern = /^[a-z][A-Za-z0-9_.-]{0,63}(?:@[1-9][0-9]{0,5})?(?:\[\])?$/

export function record(value, label) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    invalid(label + ' must be an object')
  return value
}

// Persistent definitions and snapshots contain JSON only, never live service objects.
export function plainWorkflowValue(value, label = 'workflow value', depth = 0) {
  if (depth > 10) invalid(label + ' exceeds the nesting limit')
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.length <= 8192) return value
  if (Array.isArray(value) && value.length <= 1000) return value.map(item => plainWorkflowValue(item, label, depth + 1))
  const source = record(value, label), entries = Object.entries(source)
  if (entries.length > 1000) invalid(label + ' has too many fields')
  return Object.fromEntries(entries.map(([key, child]) => {
    if (key.length > 160 || forbidden.has(key) || secretField.test(key)) invalid(label + ' contains an unsupported/private field')
    return [key, plainWorkflowValue(child, label, depth + 1)]
  }))
}

function portMap(value, label, max = 40) {
  const entries = Object.entries(record(value, label))
  if (entries.length > max) invalid(label + ' has too many ports')
  return Object.fromEntries(entries.map(([name, type]) => {
    if (!workflowKey(name) || typeof type !== 'string' || !typePattern.test(type)) invalid('Invalid typed port', { name, label })
    return [name, type]
  }))
}

function binding(value, label) {
  const ref = record(value, label), keys = Object.keys(ref)
  if (keys.length === 1 && workflowKey(ref.input)) return { input: ref.input }
  if (keys.length === 2 && workflowKey(ref.step) && workflowKey(ref.output)) return { step: ref.step, output: ref.output }
  invalid('Invalid source binding', { label })
}

export function normalizeWorkflowDefinition(value) {
  const definition = record(value, 'Workflow definition')
  if (!Array.isArray(definition.steps) || definition.steps.length < 1 || definition.steps.length > 128)
    invalid('Workflow must have 1 to 128 steps')
  const inputs = portMap(definition.inputs ?? {}, 'Workflow inputs'), seen = new Set()
  const steps = definition.steps.map(raw => {
    const step = record(raw, 'Workflow step')
    if (!workflowKey(step.id) || seen.has(step.id) || !workflowKey(step.operation)) invalid('Invalid or duplicate workflow step', { stepId: step.id })
    seen.add(step.id)
    const bindings = Object.fromEntries(Object.entries(record(step.bindings ?? {}, 'Step bindings')).map(([name, ref]) => {
      if (!workflowKey(name)) invalid('Invalid port name', { name })
      return [name, binding(ref, step.id + '.' + name)]
    }))
    const params = plainWorkflowValue(record(step.params ?? {}, 'Step parameters'), 'Step parameters')
    return { id: step.id, operation: step.operation, bindings, params }
  })
  const outputs = Object.fromEntries(Object.entries(record(definition.outputs, 'Workflow outputs')).map(([name, ref]) => {
    if (!workflowKey(name)) invalid('Invalid target name', { name })
    return [name, binding(ref, name)]
  }))
  if (!Object.keys(outputs).length || Object.keys(outputs).length > 40) invalid('Workflow must declare 1 to 40 targets')
  if (Buffer.byteLength(JSON.stringify({ inputs, steps, outputs })) > 512 * 1024) invalid('Workflow definition is too large')
  return { inputs, steps, outputs }
}

function capability(value, operation) {
  if (!value)
    throw new KernelError('COMPONENT_MISSING', 'Workflow capability is unavailable', { operation })
  const effect = value.effect, version = value.version
  if (!['local', 'external', 'decision'].includes(effect) || typeof version !== 'string' || !version || version.length > 256)
    invalid('Capability has no valid version or effect', { operation })
  const inputs = portMap(value.inputs ?? {}, 'Capability input ports')
  const outputs = portMap(value.outputs ?? {}, 'Capability output ports')
  if (effect === 'decision') {
    const types = Object.values(inputs), results = Object.values(outputs)
    if (types.length < 2 || results.length !== 1 || types.some(type => type !== results[0]))
      invalid('A decision must select one of at least two compatible inputs', { operation })
  }
  return { effect, version, inputs, outputs }
}

export function planWorkflow(rawDefinition, registry, rawTargets) {
  const definition = normalizeWorkflowDefinition(rawDefinition)
  const steps = new Map(definition.steps.map(step => [step.id, step]))
  const descriptors = new Map()
  for (const step of steps.values()) {
    const provider = own(registry, step.operation)
    const cap = capability(provider, step.operation)
    descriptors.set(step.id, cap)
    const parameterNames = new Set((provider.parameterFields ?? []).map(field => typeof field === 'string' ? field : field.name))
    const unknownParams = Object.keys(step.params).filter(name => !parameterNames.has(name))
    if (unknownParams.length && (provider.parameterFields || !provider.validateParams))
      invalid('Workflow contains unsupported parameters', { stepId: step.id, fields: unknownParams })
    const liveError = provider.validateParams?.(structuredClone(step.params))
    if (liveError === false || typeof liveError === 'string') invalid(typeof liveError === 'string' ? liveError : 'Invalid workflow parameters', { stepId: step.id })
    const expected = Object.keys(cap.inputs)
    if (expected.length !== Object.keys(step.bindings).length || expected.some(port => !own(step.bindings, port)))
      invalid('Bindings must match all declared inputs', { stepId: step.id })
  }
  function refType(ref) {
    if (own(ref, 'input')) return own(definition.inputs, ref.input) ?? invalid('Unknown workflow input', { input: ref.input })
    return own(descriptors.get(ref.step)?.outputs, ref.output) ?? invalid('Unknown workflow step output', ref)
  }
  const dependencies = new Map()
  for (const step of steps.values()) {
    const descriptor = descriptors.get(step.id), requires = new Set()
    for (const [port, ref] of Object.entries(step.bindings)) {
      const expectedType = descriptor.inputs[port], actualType = refType(ref)
      if (expectedType !== actualType) invalid('Incompatible workflow ports', { stepId: step.id, port, expectedType, actualType })
      if (ref.step) requires.add(ref.step)
    }
    dependencies.set(step.id, [...requires])
  }
  const marks = new Map(), topological = []
  function visit(stepId) {
    if (marks.get(stepId) === 1) invalid('Workflow contains a dependency cycle', { stepId })
    if (marks.get(stepId) === 2) return
    marks.set(stepId, 1)
    dependencies.get(stepId).forEach(visit)
    marks.set(stepId, 2)
    topological.push(stepId)
  }
  for (const stepId of steps.keys()) visit(stepId)
  const availableTargets = Object.fromEntries(Object.entries(definition.outputs).map(([name, ref]) => [name, refType(ref)]))
  const targets = rawTargets === undefined ? Object.keys(availableTargets) : rawTargets
  if (!Array.isArray(targets) || !targets.length || new Set(targets).size !== targets.length ||
      targets.some(name => !workflowKey(name) || !own(availableTargets, name))) invalid('Select existing workflow targets')
  const selected = new Set(), inputs = new Set()
  function take(ref) {
    if (ref.input) { inputs.add(ref.input); return }
    if (!selected.has(ref.step)) {
      selected.add(ref.step)
      for (const upstream of Object.values(steps.get(ref.step).bindings)) take(upstream)
    }
  }
  for (const target of targets) take(definition.outputs[target])
  for (const stepId of selected) {
    const { operation } = steps.get(stepId)
    if (own(registry, operation)?.available === false)
      throw new KernelError('COMPONENT_MISSING', 'Workflow capability is unavailable', { operation, stepId })
  }
  return {
    definition, targets: [...targets], targetTypes: availableTargets,
    requiredInputs: Object.fromEntries([...inputs].map(name => [name, definition.inputs[name]])),
    steps: topological.filter(id => selected.has(id)).map(id => ({
      ...steps.get(id), dependencies: dependencies.get(id), capability: descriptors.get(id),
    })),
  }
}

export function workflowReference(value, type) {
  if (type.endsWith('[]')) {
    if (!Array.isArray(value) || value.length > 1000) invalid('Expected a bounded collection of references', { type })
    return value.map(ref => workflowReference(ref, type.slice(0, -2)))
  }
  const ref = record(value, 'Workflow reference')
  if (ref.type !== type || typeof ref.id !== 'string' || !ref.id || ref.id.length > 512 ||
      typeof ref.version !== 'string' || !ref.version || ref.version.length > 512)
    invalid('Expected an explicitly versioned workflow reference', { type })
  return { type, id: ref.id, version: ref.version }
}
