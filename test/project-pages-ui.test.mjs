import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
async function until(read) {
  for (let i = 0; i < 200; i++) { const value = read(); if (value) return value; await delay(10) }
  assert.fail('Expected offline project UI state was not reached')
}
const project = { id: 'project.a', title: 'Reading', createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z' }
function mount(t, hash, state, saved = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost/' + hash, runScripts: 'outside-only', pretendToBeVisual: true })
  const { window } = dom, doc = window.document
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  for (const [key, value] of Object.entries(saved)) window.localStorage.setItem(key, value)
  window.fetch = async (url, options = {}) => {
    const path = String(url).split('?')[0]
    if (state.projectReads && (options.method ?? 'GET') === 'GET' &&
        [`/api/projects/${project.id}`, `/api/projects/${project.id}/tasks`, `/api/projects/${project.id}/documents`].includes(path))
      state.projectReads.push(path)
    let value = { items: [], nextCursor: null }
    let code = 200
    if (path === '/api/capabilities') value = {
      features: ['projects', 'documents', 'workbench', ...(!state.recordsOnly ? ['tasks'] : [])],
      inputFormats: ['txt'], settingsPages: [],
      operations: [{ id: 'importDocument', available: !state.recordsOnly && !state.importUnavailable }],
    }
    else if (path === '/api/projects' && options.method === 'POST') {
      state.creates.push(JSON.parse(options.body))
      await state.createGate?.promise
      value = { project }
    } else if (path === '/api/projects') {
      if (state.projectListUnavailable) {
        code = 503
        value = { error: { message: 'Project list temporarily unavailable' } }
      } else value.items = [project]
    }
    else if (path === '/api/projects/' + project.id) value = { project }
    else if (path === '/api/documents/import') {
      state.imports.push(JSON.parse(options.body))
      await state.importGate?.promise
      value = { taskId: state.task.id }
    } else if (path === '/api/projects/' + project.id + '/documents' && options.method === 'POST') {
      state.joins.push(JSON.parse(options.body))
      code = 500
      value = { error: { code: 'INTERNAL', message: 'Join failed' } }
    } else if (path === '/api/documents' && state.candidates) {
      state.candidateReads++
      value.items = state.candidates
    } else if (path === '/api/projects/' + project.id + '/tasks/' + state.task.id) {
      state.detailReads = (state.detailReads ?? 0) + 1
      if (state.recordsOnly) {
        code = 503
        value = { error: { message: 'Task runtime is not available' } }
      } else {
        value = state.foreign ? { error: { message: 'Task not found' } } : { task: state.task }
        if (state.foreign) code = 404
      }
    } else if (path === '/api/tasks/' + state.task.id) value = { task: state.task }
    else if (path.endsWith('/tasks')) value.items = state.foreign ? [] : [state.task]
    else if (path.endsWith('/documents')) value.items = state.documents ?? []
    return { ok: code === 200, status: code, json: async () => {
      if (path === '/api/projects' && options.method === 'POST') state.createReplied = true
      if (path === '/api/documents/import') state.importReplied = true
      return value
    } }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  return { window, doc }
}
const initial = () => ({ creates: [], imports: [], task: { id: 'import.one', kind: 'import', label: 'notes.txt',
  state: 'queued', projectId: project.id } })

test('offline project UI creates through the operation and imports once with explicit project context', async t => {
  const state = initial()
  const { window, doc } = mount(t, '#/projects', state)
  const title = await until(() => doc.querySelector('#project-title'))
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(title, 'Reading')
  title.dispatchEvent(new window.Event('input', { bubbles: true }))
  await until(() => !doc.querySelector('.project-create button').disabled)
  doc.querySelector('.project-create').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  const input = await until(() => doc.querySelector('.project-detail input[type=file]'))
  assert.equal(doc.querySelector('nav[aria-label="主导航"] a[href="#/tasks"]'), null)
  assert.equal(doc.querySelector('a.task-indicator[href="#/tasks"]'), null)
  assert.deepEqual(state.creates, [{ title: 'Reading' }])
  assert.equal(doc.querySelector('.project-detail h1').textContent, project.title)
  Object.defineProperty(input, 'files', { value: [new window.File(['Notes.'], 'notes.txt')] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => doc.querySelector('.task-detail .task-card'))
  assert.equal(window.location.hash, '#/projects/project.a/tasks/import.one')
  assert.equal(state.imports.length, 1)
  assert.equal(state.imports[0].projectId, project.id)
  assert.equal(state.imports[0].background, true)
  assert.equal(doc.querySelectorAll('.project-detail .task-card').length, 1)
  assert.equal(doc.querySelector('a[href^="#/workbench/"]'), null)
  await until(() => window.localStorage.getItem('ivoraige.focused-task.test-domain.location'))
  const saved = Object.fromEntries(Object.keys(window.localStorage).map(key => [key, window.localStorage.getItem(key)]))
  window.close()
  const reopened = mount(t, '', state, saved)
  await until(() => reopened.doc.querySelector('.task-detail .task-card'))
  assert.equal(reopened.window.location.hash, '#/projects/project.a/tasks/import.one')
  assert.equal(state.imports.length, 1)
  reopened.window.close()
  state.task = { ...state.task, state: 'succeeded', result: { document: { id: 'actual-document' } } }
  const finished = mount(t, '#/projects/project.a/tasks/import.one', state)
  await until(() => finished.doc.querySelector('.task-detail a[href="#/workbench/actual-document"]'))
  assert.equal(state.imports.length, 1)
})

test('a project list read failure stops the loading message and offers read-only retry', async t => {
  const state = { ...initial(), projectListUnavailable: true }
  const { doc } = mount(t, '#/projects', state)
  const alert = await until(() => doc.querySelector('.projects-page [role=alert]'))
  assert.match(alert.textContent, /Project list temporarily unavailable/)
  assert.doesNotMatch(doc.querySelector('.projects-page').textContent, /正在读取项目/)
  state.projectListUnavailable = false
  alert.querySelector('button').click()
  await until(() => doc.querySelector('.project-list a[href="#/projects/project.a"]'))
  assert.deepEqual(state.creates, [])
})

test('project pages keep the shared rail and opening a task does not reread project collections', async t => {
  const state = { ...initial(), projectReads: [], detailReads: 0 }
  const { window, doc } = mount(t, '#/projects', state)
  const list = await until(() => doc.querySelector('.project-list a[href="#/projects/project.a"]'))
  const rail = doc.querySelector('.sidebar nav[aria-label="主导航"]')
  assert.ok(rail)
  assert.equal(doc.querySelector('.projects-page .page-head'), null)
  assert.equal(rail.querySelector('a[href="#/projects"]').getAttribute('aria-current'), 'page')
  list.click()
  const task = await until(() => doc.querySelector('[aria-label="项目任务"] a[href="#/projects/project.a/tasks/import.one"]'))
  assert.equal(doc.querySelector('.sidebar nav[aria-label="主导航"]'), rail)
  const files = doc.querySelector('[aria-label="项目文档"]')
  assert.ok(files.querySelector('input[type=file]'))
  assert.ok(files.querySelector('.project-document-join'))
  assert.equal(state.projectReads.length, 3)

  task.click()
  await until(() => doc.querySelector('.task-detail .task-card'))
  assert.equal(window.location.hash, '#/projects/project.a/tasks/import.one')
  assert.equal(doc.activeElement, doc.querySelector('.task-detail h3'))
  assert.equal(state.detailReads, 1)
  assert.equal(state.projectReads.length, 3, 'selecting a task only reads that task')
  assert.equal(doc.querySelectorAll('.project-detail .task-card').length, 1)
  const back = doc.querySelector('.task-detail a[href="#/projects/project.a"]')
  assert.ok(back)
  back.click()
  await until(() => !doc.querySelector('.task-detail') && doc.querySelector('[aria-label="项目任务"] .task-card'))
  assert.equal(doc.activeElement, doc.querySelector('[aria-label="项目任务"] h2'))
  assert.equal(state.projectReads.length, 3)
})

test('projects without Tasks keep scoped task bookmarks readable without unavailable controls', async t => {
  const state = { ...initial(), recordsOnly: true }
  const { doc } = mount(t, '#/projects/project.a/tasks/import.one', state)
  const detail = await until(() => doc.querySelector('.task-detail .task-card'))
  assert.match(detail.textContent, /notes\.txt/)
  assert.equal(detail.querySelector('button'), null)
  assert.equal(doc.querySelector('.project-detail input[type=file]'), null)
  assert.match(doc.querySelector('.project-detail').textContent, /导入不可用/)
  assert.equal(state.detailReads ?? 0, 0)
})

test('absence of the import operation does not hide task status in a Tasks-capable project', async t => {
  const state = { ...initial(), importUnavailable: true }
  const { doc } = mount(t, '#/projects/project.a/tasks/import.one', state)
  const detail = await until(() => doc.querySelector('.task-detail .task-card'))
  assert.equal(detail.querySelector('button')?.textContent, '取消')
  assert.equal(doc.querySelector('.project-detail input[type=file]'), null)
  assert.equal(state.detailReads, 1)
})

test('offline project UI reports a foreign task and shows no document or import resume for failure', async t => {
  const state = { ...initial(), foreign: true }
  const foreign = mount(t, '#/projects/project.a/tasks/import.one', state)
  await until(() => foreign.doc.querySelector('.task-detail [role=alert]'))
  assert.equal(foreign.doc.querySelector('.task-detail .task-card'), null)
  foreign.window.close()
  state.foreign = false
  state.task = { ...state.task, state: 'failed', docId: 'uncommitted', error: { stage: 'import', message: 'Failed parsing' } }
  const failed = mount(t, '#/projects/project.a/tasks/import.one', state)
  await until(() => failed.doc.querySelector('.task-detail .task-card'))
  assert.equal(failed.doc.querySelector('a[href^="#/workbench/"]'), null)
  assert.equal([...failed.doc.querySelectorAll('.task-detail button')].some(button => button.textContent === '恢复'), false)
  assert.equal(state.imports.length, 0)
})

test('retry after joining fails refreshes candidates without posting the newly selected document', async t => {
  const state = { ...initial(), joins: [], candidateReads: 0,
    candidates: [{ id: 'doc.first', title: 'First' }, { id: 'doc.second', title: 'Second' }] }
  const { window, doc } = mount(t, '#/projects/project.a', state)
  const form = await until(() => doc.querySelector('.project-document-join'))
  const select = form.querySelector('select')
  const submit = form.querySelector('button[type=submit]')
  await until(() => select.options.length === 3 && !select.disabled)
  const choose = id => {
    select.value = id
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  choose('doc.first')
  await until(() => !submit.disabled)
  submit.click()
  const retry = await until(() => form.querySelector('[role=alert] button'))
  await until(() => state.candidateReads >= 2 && !select.disabled)
  choose('doc.second')
  await until(() => !submit.disabled)
  const reads = state.candidateReads
  retry.click()
  await until(() => state.candidateReads > reads && !select.disabled)
  assert.deepEqual(state.joins, [{ docId: 'doc.first' }])
})

function holdResponse() {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, release }
}
const navigateTo = (window, path) =>
  window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: path }))

test('a late create response does not leave the page the user moved to', async t => {
  const state = { ...initial(), createGate: holdResponse() }
  const { window, doc } = mount(t, '#/projects', state)
  const title = await until(() => doc.querySelector('#project-title'))
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(title, 'Reading')
  title.dispatchEvent(new window.Event('input', { bubbles: true }))
  await until(() => !doc.querySelector('.project-create button').disabled)
  doc.querySelector('.project-create').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => state.creates.length === 1)

  navigateTo(window, '/documents')
  await until(() => window.location.hash === '#/documents' && !doc.querySelector('.project-create'))
  state.createGate.release()
  await until(() => state.createReplied)
  assert.deepEqual(state.creates, [{ title: 'Reading' }])
  assert.equal(window.location.hash, '#/documents')
})

test('a delayed project import keeps running without navigating after leaving and returning', async t => {
  const state = { ...initial(), importGate: holdResponse() }
  const { window, doc } = mount(t, '#/projects/project.a', state)
  let readFile
  window.FileReader = class extends window.FileReader {
    readAsDataURL(file) { readFile = () => super.readAsDataURL(file) }
  }
  const input = await until(() => doc.querySelector('.project-detail input[type=file]'))
  Object.defineProperty(input, 'files', { value: [new window.File(['Notes.'], 'notes.txt')] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => readFile)
  assert.equal(state.imports.length, 0)
  navigateTo(window, '/documents')
  await until(() => !doc.querySelector('.project-detail'))
  navigateTo(window, '/projects/project.a')
  await until(() => doc.querySelector('.project-detail input[type=file]'))
  assert.equal(window.location.hash, '#/projects/project.a')

  readFile()
  await until(() => state.imports.length === 1)
  state.importGate.release()
  await until(() => state.importReplied)
  assert.equal(state.imports[0].projectId, project.id)
  assert.equal(window.location.hash, '#/projects/project.a')
  assert.equal(doc.querySelector('.task-detail'), null)
})
