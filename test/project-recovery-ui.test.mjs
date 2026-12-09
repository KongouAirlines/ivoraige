import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { startHost } from '../src/app.mjs'
import { serve } from '../src/http.mjs'
import { setBrowserLanguages } from './fixtures/browser-owner.mjs'

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
async function until(read) {
  for (let i = 0; i < 300; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail('Expected project UI state was not reached')
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-web-'))
  let app, server
  let cookie = ''
  const imports = []
  const joins = []
  const writes = []
  const windows = new Set()
  const streams = new Set()
  t.after(async () => {
    for (const stream of streams) stream.close()
    for (const window of windows) window.close()
    await server?.close()
    await app?.dispose()
    await rm(root, { recursive: true, force: true })
  })
  app = await startHost({ store: join(root, 'records.sqlite'), registryRoot: join(root, 'registry') })
  server = await serve(app, { port: 0 })
  function mount(hash, { bootstrap = false, savedTask, savedLocation, liveEvents = false } = {}) {
    const fragment = bootstrap ? '#owner=' + app.host.browserBootstrap().credential : hash
    const dom = new JSDOM(html, { url: server.url + '/' + fragment,
      runScripts: 'outside-only', pretendToBeVisual: true })
    const { window } = dom
    setBrowserLanguages(window, ['zh-CN'])
    windows.add(window)
    window.structuredClone = structuredClone
    window.Headers = globalThis.Headers
    // The browser fixture forwards fetch to Node; use Node's matching signal classes.
    window.AbortController = globalThis.AbortController
    window.AbortSignal = globalThis.AbortSignal
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    const ownedStreams = new Set()
    const reads = []
    // JSDOM has no EventSource. Exercise the real HTTP stream with a bounded SSE reader.
    window.EventSource = class {
      constructor(path) {
        this.listeners = new Map()
        this.controller = new AbortController()
        streams.add(this); ownedStreams.add(this)
        if (liveEvents) void this.read(path)
      }
      addEventListener(type, listener) { this.listeners.set(type, listener) }
      async read(path) {
        try {
          const response = await fetch(new URL(path, server.url), {
            headers: { Cookie: cookie }, signal: this.controller.signal,
          })
          assert.equal(response.status, 200)
          const decoder = new TextDecoder()
          let pending = ''
          for await (const chunk of response.body) {
            pending += decoder.decode(chunk, { stream: true }).replaceAll('\r\n', '\n')
            let end
            while ((end = pending.indexOf('\n\n')) !== -1) {
              const frame = pending.slice(0, end).split('\n')
              pending = pending.slice(end + 2)
              const type = frame.find(line => line.startsWith('event:'))?.slice(6).trim()
              const data = frame.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
              if (type && data) this.listeners.get(type)?.({ data })
            }
          }
        } catch (error) { if (!this.controller.signal.aborted) this.onerror?.(error) }
      }
      close() { this.controller.abort(); streams.delete(this); ownedStreams.delete(this) }
    }
    const key = 'ivoraige.focused-task.' + app.dataDomainRef
    if (savedTask) window.localStorage.setItem(key, savedTask)
    if (savedLocation) window.localStorage.setItem(key + '.location', savedLocation)
    window.fetch = async (path, options = {}) => {
      if (!options.method || options.method === 'GET') reads.push(String(path))
      const headers = new Headers(options.headers)
      if (cookie) headers.set('Cookie', cookie)
      if (options.method && options.method !== 'GET') headers.set('Origin', server.url)
      if (String(path) === '/api/documents/import') imports.push(JSON.parse(options.body))
      if (options.method && options.method !== 'GET') writes.push(String(path))
      const response = await fetch(new URL(path, server.url), { ...options, headers })
      // A second paired window can rotate CSRF; count admitted writes, not rejected retries.
      if (response.ok && /^\/api\/projects\/[^/]+\/documents$/.test(String(path)) && options.method === 'POST')
        joins.push(JSON.parse(options.body))
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
      return response
    }
    window.eval(bundle)
    return { window, doc: window.document, reads, close() {
      for (const stream of ownedStreams) stream.close()
      windows.delete(window); window.close()
    } }
  }
  return { app, imports, joins, writes, mount }
}

test('real owner WebUI creates a project, recovers one queued import after close, and opens its actual document', async t => {
  const f = await fixture(t)
  f.app.tasks.scheduling = true // Hold the real queue; no mocked task or document payloads.
  const first = f.mount('', { bootstrap: true })
  const projectLink = await until(() => first.doc.querySelector('a[href="#/projects"]'))
  projectLink.click()
  const title = await until(() => first.doc.querySelector('#project-title'))
  const setter = Object.getOwnPropertyDescriptor(first.window.HTMLInputElement.prototype, 'value').set
  setter.call(title, 'Web project')
  title.dispatchEvent(new first.window.Event('input', { bubbles: true }))
  await until(() => !first.doc.querySelector('.project-create button').disabled)
  first.doc.querySelector('.project-create').dispatchEvent(new first.window.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => first.doc.querySelector('.project-detail h1')?.textContent === 'Web project')
  const projectId = first.window.location.hash.split('/')[2]
  const input = first.doc.querySelector('input[type=file]')
  Object.defineProperty(input, 'files', { value: [new first.window.File(['A durable project input.'], 'project.txt')] })
  input.dispatchEvent(new first.window.Event('change', { bubbles: true }))
  const reference = await until(() => first.doc.querySelector('.task-detail .task-reference code'))
  const taskId = reference.textContent
  const taskHash = first.window.location.hash
  assert.equal(taskHash, `#/projects/${projectId}/tasks/${taskId}`)
  assert.equal(f.imports.length, 1)
  assert.equal(f.imports[0].projectId, projectId)
  assert.equal(f.imports[0].background, true)
  assert.equal(first.doc.querySelector('a[href*="/documents/"]'), null)
  await until(() => first.window.localStorage.getItem('ivoraige.focused-task.' + f.app.dataDomainRef) === taskId)
  first.close()

  // A clean browser storage area recovers entirely from the URL and owner records.
  const reopened = f.mount(taskHash)
  await until(() => reopened.doc.querySelector('.task-detail .task-card'))
  assert.equal(reopened.doc.querySelector('.task-reference code').textContent, taskId)
  assert.equal(f.imports.length, 1)
  reopened.close()
  // The existing focused-task hint also retains project context at a fresh owner URL.
  const hinted = f.mount('', { savedTask: taskId, savedLocation: taskHash.slice(1) })
  await until(() => hinted.doc.querySelector('.task-detail .task-card'))
  assert.equal(hinted.window.location.hash, taskHash)
  hinted.close()

  f.app.tasks.scheduling = false
  f.app.tasks.schedule()
  const task = await f.app.tasks.wait(taskId)
  assert.equal(task.state, 'succeeded')
  const docId = task.result.document.id
  const finished = f.mount(taskHash)
  const open = await until(() => finished.doc.querySelector(`.task-detail a[href="#/projects/${projectId}/documents/${docId}"]`))
  open.click()
  await until(() => finished.window.location.hash === `#/projects/${projectId}/documents/${docId}`)
  await until(() => finished.doc.querySelector('.direct-document-identity')?.textContent.includes('project.txt'))
  finished.doc.querySelector('.project-document-links a:last-child').click()
  await until(() => finished.doc.body.textContent.includes('A durable project input.'))
  assert.equal(f.imports.length, 1)
  assert.equal(f.app.records.listDocuments().length, 1)
  assert.equal(f.app.records.listTasks().filter(row => row.id === taskId).length, 1)
})

test('project deep links reject foreign tasks while legacy task bookmarks and failed imports stay truthful', async t => {
  const f = await fixture(t)
  f.app.tasks.scheduling = true
  const { project: a } = await f.app.operations.invoke('createProject', { title: 'A' })
  const { project: b } = await f.app.operations.invoke('createProject', { title: 'B' })
  const input = { format: 'txt', language: 'en', contentBase64: Buffer.from('Still queued.').toString('base64'), background: true }
  const { taskId } = await f.app.operations.invoke('importDocument', { ...input, projectId: a.id })
  const { taskId: legacyId } = await f.app.operations.invoke('importDocument', input)
  const initial = f.mount('', { bootstrap: true })
  await until(() => initial.doc.querySelector('a[href="#/projects"]'))
  initial.close()
  const foreign = f.mount(`#/projects/${b.id}/tasks/${taskId}`)
  await until(() => foreign.doc.querySelector('.task-detail [role=alert]'))
  assert.equal(foreign.doc.querySelector('.task-detail .task-card'), null)
  assert.equal(foreign.doc.querySelector('[aria-label="项目任务"] .task-card'), null)
  assert.equal(foreign.doc.querySelector('[aria-label="项目文档"] .doc-card'), null)
  foreign.close()
  await f.app.records.updateTask(taskId, task => ({ ...task, state: 'failed',
    error: { stage: 'import', message: 'Controlled failure before document commit' } }))
  const failed = f.mount(`#/projects/${a.id}/tasks/${taskId}`)
  await until(() => failed.doc.querySelector('.task-detail .task-card')?.textContent.includes('Controlled failure'))
  assert.equal(failed.doc.querySelector('a[href*="/documents/"]'), null)
  assert.equal([...failed.doc.querySelectorAll('.task-detail button')].some(button => button.textContent === '恢复'), false)
  failed.close()
  const legacy = f.mount('#/tasks')
  await until(() => legacy.doc.querySelector(`a[href="#/tasks/${legacyId}"]`))
  assert.equal(legacy.window.location.hash, '#/tasks')
  assert.equal(f.app.records.getTask(legacyId).projectId, undefined)
  assert.equal(f.imports.length, 0)
})

const textInput = (text, extra = {}) => ({ format: 'txt', language: 'en',
  contentBase64: Buffer.from(text).toString('base64'), ...extra })

async function pair(f) {
  const initial = f.mount('', { bootstrap: true })
  await until(() => initial.doc.querySelector('a[href="#/projects"]'))
  initial.close()
}

test('real project documents keep ownership and data while retired routes serve no workbench', async t => {
  const f = await fixture(t)
  const invoke = (name, input) => f.app.operations.invoke(name, input)
  const { project: a } = await invoke('createProject', { title: 'Owner project' })
  const { project: b } = await invoke('createProject', { title: 'Other project' })
  const ownInput = textInput('A scoped document.', { title: 'Scoped document', projectId: a.id })
  const { taskId } = await invoke('importDocument', ownInput)
  const imported = await f.app.tasks.wait(taskId)
  assert.equal(imported.state, 'succeeded', imported.error?.message)
  const own = imported.result.document
  const { document: independent } = await invoke('importDocument', textInput('Unassigned data.', { title: 'Unassigned' }))
  await pair(f)
  const project = f.mount(`#/projects/${a.id}`)
  const href = `#/projects/${a.id}/documents/${own.id}`
  await until(() => project.doc.querySelector(`.doc-card[href="${href}"]`))
  assert.equal(project.doc.querySelector('.project-document-join'), null)
  assert.doesNotMatch(project.doc.body.textContent, /Unassigned/)
  const wrong = f.mount(`#/projects/${b.id}/documents/${own.id}/review`)
  await until(() => wrong.doc.querySelector('[role="alert"]')?.textContent.includes('没有该文档'))
  assert.doesNotMatch(wrong.doc.body.textContent, /A scoped document/)
  for (const route of ['#/documents', '#/workbench/' + independent.id]) {
    const retired = f.mount(route)
    await until(() => retired.doc.querySelector('.welcome-page'))
    assert.equal(retired.doc.querySelector('.workbench, .doc-card'), null)
    retired.close()
  }
  assert.ok(f.app.records.getDocument(independent.id))
  assert.equal(f.app.records.getDocument(own.id).projectId, a.id)
  assert.equal(f.joins.length, 0)
  assert.equal(f.imports.length, 0)
})
