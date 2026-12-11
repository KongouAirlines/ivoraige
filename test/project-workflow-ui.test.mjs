import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'
import {
  builtInWorkflowTemplates, moveStep, projectWorkflowLocation, projectWorkflowPath, runInputs,
  withoutStep, workflowBindingChoices, workflowOps,
} from '../web/project-workflow-state.mjs'

const capabilities = [
  { operation: 'sourceExport', version: '1', effect: 'local', inputs: { document: 'document' },
    outputs: { artifact: 'artifact' }, parameterFields: [{ name: 'format', type: 'select', values: ['md', 'json'] }] },
  { operation: 'directTranslate', version: '1', effect: 'external', inputs: { document: 'document' },
    outputs: { translation: 'translation' }, parameterFields: [{ name: 'targetLang', type: 'language' }] },
  { operation: 'directExport', version: '1', effect: 'local', inputs: { translation: 'translation' },
    outputs: { artifact: 'artifact' }, parameterFields: [{ name: 'format', type: 'select', values: ['md', 'json'] }] },
]

test('workflow card relationships remain explicit through reorder and proven disconnection', () => {
  const definition = builtInWorkflowTemplates(capabilities)[1].definition
  const descriptors = new Map(capabilities.map(capability => [capability.operation, capability]))
  assert.deepEqual(workflowBindingChoices(definition, descriptors, 'export', 'translation'), [{ step: 'translate', output: 'translation' }])
  assert.deepEqual(workflowBindingChoices(definition, descriptors, 'translate', 'document'), [{ input: 'document' }])
  assert.deepEqual(moveStep(definition, 0, 1).steps[0].bindings, { translation: { step: 'translate', output: 'translation' } })
  const remove = withoutStep(definition, 'translate')
  assert.deepEqual(remove.steps[0].bindings, {})
  assert.deepEqual(remove.outputs, definition.outputs)
  assert.deepEqual(withoutStep(definition, 'export').outputs, {})
  const cyclic = {
    inputs: { document: 'document' },
    steps: [...definition.steps, { id: 'dependent', operation: 'sourceExport', bindings: { document: { step: 'export', output: 'artifact' } } }],
    outputs: definition.outputs,
  }
  assert.deepEqual(workflowBindingChoices(cyclic, descriptors, 'export', 'artifact'), [])
  assert.deepEqual(runInputs(definition, { document: 'foreign' }, [{ id: 'local' }]), {})
  assert.deepEqual(runInputs(definition, { document: 'local' }, [{ id: 'local' }]), {
    document: { type: 'document', id: 'local', version: 'current' },
  })
  assert.deepEqual(projectWorkflowLocation(projectWorkflowPath('project.test', { workflowId: 'a&b', runId: 'x/y', revisionId: 'historical' })),
    { workflowId: 'a&b', runId: 'x/y', revisionId: 'historical', create: false })
  assert.equal(builtInWorkflowTemplates(capabilities.filter(capability => capability.operation !== 'directTranslate')).length, 1)
})

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
const projectId = 'project.demo'
const flowId = 'workflow.1'
const runId = 'run.1'
const endpoint = `/api/projects/${projectId}`
const row = { id: projectId, title: 'Workflow demo', updatedAt: '2026-12-08T09:00:00Z' }
const example = { id: 'doc.1', title: 'Field notes', projectId, unitCount: 1, format: 'txt' }

async function until(read, diagnostic) {
  for (let i = 0; i < 200; i++) {
    const reached = read()
    if (reached) return reached
    await delay(10)
  }
  assert.fail(diagnostic)
}

function mount(t, hash, state) {
  const { window } = new JSDOM(html, { url: 'http://localhost/#' + hash, runScripts: 'outside-only', pretendToBeVisual: true })
  const doc = window.document
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  window.fetch = async (url, { method = 'GET', body } = {}) => {
    const path = String(url).split('?')[0]
    const input = body ? JSON.parse(body) : undefined
    let result
    let code = 200
    state.calls.push({ method, path, input })
    if (path === '/api/capabilities') result = {
      features: ['projects', 'documents', 'workbench'], settingsPages: [], inputFormats: ['txt'],
      operations: state.withoutWorkflow ? [] : Object.entries(workflowOps).map(([key, id]) => ({ id, available: key !== 'resume' })),
    }
    else if (path === endpoint) result = { project: row }
    else if (path === endpoint + '/documents') result = { items: [example], nextCursor: null }
    else if (path === endpoint + '/tasks') result = { items: [], nextCursor: null }
    else if (path === endpoint + '/workflow-capabilities') result = { capabilities }
    else if (path === endpoint + '/workflows' && method === 'POST') {
      const { definition, name } = input
      state.workflow = { id: flowId, projectId, latestRevisionId: 'revision.1', name, updatedAt: row.updatedAt,
        revision: { id: 'revision.1', createdAt: row.updatedAt, definition }, revisions: [{ id: 'revision.1', createdAt: row.updatedAt }] }
      result = { workflow: state.workflow }
    } else if (path === endpoint + '/workflows') result = { workflows: state.workflow ? [state.workflow] : [], runs: state.run ? [state.run] : [] }
    else if (path === endpoint + '/workflows/' + flowId) result = { workflow: state.workflow }
    else if (path === endpoint + '/workflows/' + flowId + '/plan') result = {
      plan: { steps: state.workflow.revision.definition.steps.map(step => ({
        ...step, capability: capabilities.find(item => item.operation === step.operation),
      })), targets: input.targets, requiredInputs: ['document'] },
    }
    else if (path === endpoint + '/workflows/' + flowId + '/runs' && method === 'POST') {
      state.run ??= { id: runId, report: 'fixture', workflowId: flowId, revisionId: 'revision.1',
        state: 'running', steps: [{ id: 'translate', state: 'running', taskId: 'task.1' }],
        outputs: {}, availableActions: { cancel: true, resume: true, retryStepIds: [], decisions: [] } }
      if (state.loseResponse) {
        state.loseResponse = false
        code = 503
        result = { error: { message: 'Response lost' } }
      } else result = { run: state.run }
    }
    else if (path === endpoint + '/runs/' + runId) result = { run: state.run }
    else if (path === endpoint + '/runs/' + runId + '/cancel' && method === 'POST') {
      state.run = { ...state.run, state: 'canceled', availableActions: { cancel: false, resume: false } }
      result = { run: state.run }
    } else if (path === endpoint + '/workflow-templates') result = { templates: [] }
    else result = { items: [], nextCursor: null }
    return { ok: code === 200, status: code, json: async () => result }
  }
  mockOwnerSession(window, { languages: ['en'] })
  window.confirm = () => true
  window.eval(bundle)
  return { window, doc }
}
function setInput(window, node, value) {
  const proto = node instanceof window.HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value)
  node.dispatchEvent(new window.Event(node instanceof window.HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}
const button = (doc, name) => [...doc.querySelectorAll('button')].find(item => item.textContent.trim() === name)
const field = (doc, prefix) => [...doc.querySelectorAll('.workflow-field')].find(item => item.firstElementChild?.textContent === prefix)
  ?.querySelector('input,select')

test('project workflow starts only after planning and external confirmation, and reloads the same scoped run', async t => {
  const state = { calls: [], loseResponse: true }
  const { window, doc } = mount(t, `/projects/${projectId}`, state)
  const dock = await until(() => doc.querySelector('.project-view-nav'), 'workflow navigation did not mount')
  assert.ok(doc.querySelector('.doc-card'), 'project opens in the content workspace')
  assert.equal(state.calls.some(call => call.path === endpoint + '/workflows'), false)
  dock.querySelector(`a[href="#${projectWorkflowPath(projectId)}"]`).click()
  const create = await until(() => [...doc.querySelectorAll('a[href]')].find(link =>
    link.getAttribute('href') === `#${projectWorkflowPath(projectId, { create: true })}`), 'missing new action')
  create.click()
  const templates = await until(() => field(doc, 'Workflow templates'), 'installed templates did not load')
  setInput(window, templates, 'builtin-direct')
  await until(() => !button(doc, 'Use template')?.disabled && button(doc, 'Use template'), 'template selectable')
  button(doc, 'Use template').click()
  const targetLang = await until(() => field(doc, 'Target language'), 'target language field missing')
  setInput(window, targetLang, 'zh-CN')
  assert.equal(state.calls.some(call => call.method === 'POST' && call.path.includes('/workflows')), false)
  button(doc, 'Save workflow').click()
  const picker = await until(() => field(doc, 'document · Document'), 'saved workflow did not open')
  assert.equal(state.workflow.revision.definition.steps[0].params.targetLang, 'zh-CN')
  assert.equal(state.workflow.revision.definition.steps[1].bindings.translation.step, 'translate')
  setInput(window, picker, example.id)
  const checkbox = [...doc.querySelectorAll('.workflow-run-form input[type="checkbox"]')].find(input => input.parentNode.textContent.trim() === 'result')
  checkbox.click()
  button(doc, 'Preview run').click()
  const start = await until(() => button(doc, 'Start run'), 'run plan did not render')
  assert.equal(start.disabled, true)
  assert.deepEqual(state.calls.find(call => call.path.endsWith('/plan') && call.method === 'POST').input,
    { revisionId: 'revision.1', targets: ['result'] })
  assert.equal(state.calls.filter(call => call.path.endsWith('/runs') && call.method === 'POST').length, 0)
  doc.querySelector('.workflow-external input').click()
  await until(() => !start.disabled, 'confirmed run did not become actionable')
  start.click()
  await until(() => doc.querySelector('.workflow-run-form [role=alert]') && !button(doc, 'Start run')?.disabled, 'first accept response not checked')
  button(doc, 'Start run').click()
  await until(() => doc.querySelector('.workflow-run-details'), 'run recovery route did not mount')
  const writes = state.calls.filter(call => call.path.endsWith('/runs') && call.method === 'POST').map(call => call.input)
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0], writes[1], 'confirm/retry must reuse the same request identity')
  assert.equal(writes[0].confirmedExternal, true)
  assert.deepEqual(writes[0].inputs, { document: { type: 'document', id: example.id, version: 'current' } })
  const path = projectWorkflowPath(projectId, { runId })
  assert.equal(window.location.hash, '#' + path)
  const reopened = mount(t, path, state)
  const run = await until(() => reopened.doc.querySelector('.workflow-run-details a[href="#/projects/project.demo/tasks/task.1"]'), 'scoped frozen run not restored')
  assert.ok(run)
  assert.equal(button(reopened.doc, 'Resume run'), undefined, 'controls need the resume operation as well as run state')
  button(reopened.doc, 'Cancel run').click()
  await until(() => reopened.doc.querySelector('.workflow-run-details .status-canceled'), 'cancelled status not shown')
  assert.equal(button(reopened.doc, 'Cancel run'), undefined)
  assert.equal(state.calls.filter(call => call.path.endsWith('/runs') && call.method === 'POST').length, 2)
})

test('owner without workflow capability cannot see a fake workflow surface', async t => {
  const state = { calls: [], withoutWorkflow: true }
  const { doc } = mount(t, projectWorkflowPath(projectId, { runId }), state)
  await until(() => doc.querySelector('.doc-card'), 'project documents were not available')
  assert.ok(!doc.querySelector('.project-workflows'))
  assert.ok(!doc.querySelector('.project-view-nav'))
  assert.ok(!state.calls.some(call => call.path.includes('/workflow')))
})
