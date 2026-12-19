import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Server } from '@modelcontextprotocol/server'
import { startHost } from '../src/app.mjs'
import { Service } from '../dist/dsh.mjs'
import { KernelError } from '../src/errors.mjs'
import { serve } from '../src/http.mjs'
import { attachHost } from '../src/host-client.mjs'
import { setBrowserLanguages } from './fixtures/browser-owner.mjs'

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
async function until(read, message = 'Expected project UI state was not reached') {
  for (let i = 0; i < 300; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail(message)
}

async function fixture(t, { settings = false, mcp = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-web-'))
  let app, server
  let cookie = ''
  let csrfToken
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
  const target = { store: join(root, 'records.sqlite'), registryRoot: join(root, 'registry') }
  app = await startHost({ ...target,
    ...(settings ? { settingsDir: join(root, 'settings') } : {}) })
  server = await serve(app, { port: 0, mcp })
  function mount(hash, { bootstrap = false, savedTask, savedLocation, liveEvents = false, beforeFetch } = {}) {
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
      if (beforeFetch) await beforeFetch(String(path))
      const response = await fetch(new URL(path, server.url), { ...options, headers })
      // A second paired window can rotate CSRF; count admitted writes, not rejected retries.
      if (response.ok && /^\/api\/projects\/[^/]+\/documents$/.test(String(path)) && options.method === 'POST')
        joins.push(JSON.parse(options.body))
      if (response.headers.has('set-cookie')) {
        cookie = response.headers.get('set-cookie').split(';')[0]
        if (mcp) ({ csrfToken } = await response.clone().json())
      }
      return response
    }
    window.eval(bundle)
    return { window, doc: window.document, reads, close() {
      for (const stream of ownedStreams) stream.close()
      windows.delete(window); window.close()
    } }
  }
  return { app, imports, joins, writes, mount, target, url: server.url,
    ownerHeaders: () => ({ Cookie: cookie, Origin: server.url, 'X-Ivoraige-CSRF': csrfToken }) }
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

function mcpSettings(f) {
  const page = f.mount('?view=desktop-settings#/settings/interfaces', { liveEvents: true })
  const toggle = () => page.doc.querySelector('main.standalone-settings [role="switch"]')
  const address = () => page.doc.querySelector('main.standalone-settings input[readonly]')?.value
  const ready = () => page.reads.some(path => path.startsWith('/api/state?')) && toggle()
  return { ...page, toggle, address, ready }
}

test('copying a client configuration uses the actual store, keeps HTTP off and supports manual copying', async t => {
  const f = await fixture(t)
  await pair(f)
  const page = mcpSettings(f)
  let clipboard, copy, alreadyRequested
  Object.defineProperty(page.window.navigator, 'clipboard', { value: { async writeText(value) { clipboard = value } } })
  // Click on the first visible frame, before passive effects necessarily run.
  const observer = new page.window.MutationObserver(() => {
    copy = [...page.doc.querySelectorAll('.mcp-copy button:not(:disabled)')].find(button => button.textContent.includes('stdio'))
    if (!copy) return
    observer.disconnect()
    alreadyRequested = page.reads.includes('/api/entries/mcp/configuration')
    copy.click()
  })
  observer.observe(page.doc.body, { subtree: true, childList: true, attributes: true })
  const toggle = await until(page.ready)
  await until(() => copy && page.reads.includes('/api/entries/mcp/configuration'), 'first click did not request the configuration')
  assert.equal(alreadyRequested, false)
  const config = JSON.parse(await until(() => clipboard, 'configuration was not copied'))
  const { args, command } = config.mcpServers.ivoraige
  assert.equal(command, process.execPath)
  assert.deepEqual(args.slice(-6), ['mcp', '--stdio', '--store', await realpath(f.target.store),
    '--registry-root', f.target.registryRoot])
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(f.writes.includes('/api/entries/mcp'), false)
  page.window.navigator.clipboard.writeText = async () => { throw new Error('denied') }
  await until(() => !copy.disabled)
  copy.click()
  const manual = await until(() => page.doc.querySelector('.mcp-copy textarea[readonly]'))
  assert.deepEqual(JSON.parse(manual.value), config)
  assert.equal(page.address(), undefined)
  page.window.navigator.clipboard.writeText = async value => { clipboard = value }
  toggle.click()
  const copyAddress = await until(() => [...page.doc.querySelectorAll('.mcp-copy button')]
    .find(button => button.textContent.includes('地址')))
  copyAddress.click()
  await until(() => clipboard === f.url + '/mcp')
})

test('paired MCP settings follows tray changes without window focus', async t => {
  const f = await fixture(t)
  await pair(f)
  const page = mcpSettings(f)
  const toggle = await until(page.ready)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(page.address(), undefined)
  const attached = await attachHost(f.target)
  try {
    await attached.client.request('shellMcp', { enabled: true })
    const actual = await (await page.window.fetch('/api/entries')).json()
    assert.equal(actual.mcp.address, f.url + '/mcp', 'the tray action changed the actual endpoint')
    await until(() => page.toggle()?.getAttribute('aria-checked') === 'true' && !page.toggle().disabled &&
      page.address() === f.url + '/mcp', 'the open settings page did not show the tray-enabled address')
    await attached.client.request('shellMcp', { enabled: false })
    await until(() => page.toggle()?.getAttribute('aria-checked') === 'false' && !page.toggle().disabled &&
      page.address() === undefined, 'the open settings page did not clear the tray-disabled address')
    assert.equal(f.writes.includes('/api/entries/mcp'), false)
  } finally { await attached.dispose() }
})

test('paired MCP settings ignores a GET response older than its own toggle', async t => {
  const f = await fixture(t)
  await pair(f)
  const page = mcpSettings(f)
  const toggle = await until(page.ready)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  const oldResponse = Promise.withResolvers()
  const release = Promise.withResolvers()
  const returned = Promise.withResolvers()
  const fetch = page.window.fetch
  let intercept = true
  page.window.fetch = async (url, options) => {
    const response = await fetch(url, options)
    if (url === '/api/entries' && (!options?.method || options.method === 'GET') && intercept) {
      intercept = false
      oldResponse.resolve(response.clone().json())
      await release.promise
      returned.resolve()
    }
    return response
  }
  const painted = () => new Promise(resolve => page.window.requestAnimationFrame(() => page.window.requestAnimationFrame(resolve)))
  let observer
  try {
    page.window.dispatchEvent(new page.window.Event('focus'))
    await until(() => !intercept)
    assert.equal((await oldResponse.promise).mcp.enabled, false)
    assert.equal(toggle.disabled, false)
    toggle.click()
    await until(() => page.toggle()?.getAttribute('aria-checked') === 'true' && !page.toggle().disabled &&
      page.address() === f.url + '/mcp')
    let reverted = false
    observer = new page.window.MutationObserver(records => {
      reverted ||= records.some(record => record.oldValue === 'false' || record.target.getAttribute('aria-checked') === 'false')
    })
    observer.observe(page.toggle(), { attributes: true, attributeFilter: ['aria-checked'], attributeOldValue: true })
    release.resolve()
    await returned.promise
    await painted()
    assert.equal(reverted, false, 'late GET must never turn off the newer POST result')
    assert.equal(page.toggle().getAttribute('aria-checked'), 'true')
    assert.equal(page.address(), f.url + '/mcp')
  } finally { observer?.disconnect(); release.resolve() }
})

test('paired MCP settings recovers from an observed busy state without focus', async t => {
  const f = await fixture(t, { mcp: true })
  await pair(f)
  const toolEntered = Promise.withResolvers()
  const releaseTool = Promise.withResolvers()
  const closeEntered = Promise.withResolvers()
  const releaseClose = Promise.withResolvers()
  const unregister = f.app.mcp.registerTool('held_mcp_settings_test', {
    description: 'Keeps a real MCP request open while the test observes endpoint shutdown.',
    async invoke() { toolEntered.resolve(); await releaseTool.promise; return { complete: true } },
  })
  const client = new Client({ name: 'mcp-settings-test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } })
  const attached = await attachHost(f.target)
  let call, disabling, closeMock
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(f.url + '/mcp'), { requestInit: { headers: f.ownerHeaders() } }))
    call = client.callTool({ name: 'held_mcp_settings_test', arguments: {} }).catch(error => error)
    await Promise.race([toolEntered.promise, call.then(() => assert.fail('the held MCP call did not enter its tool'))])
    const close = Server.prototype.close
    closeMock = t.mock.method(Server.prototype, 'close', async function (...args) {
      closeEntered.resolve()
      await releaseClose.promise
      return close.apply(this, args)
    })
    disabling = attached.client.request('shellMcp', { enabled: false })
    await Promise.race([closeEntered.promise, disabling.then(() => assert.fail('the endpoint closed before the test could observe busy'))])
    const page = mcpSettings(f)
    const toggle = await until(page.ready)
    const actual = await (await page.window.fetch('/api/entries')).json()
    assert.equal(actual.mcp.busy, true)
    assert.equal(toggle.getAttribute('aria-checked'), 'false')
    assert.equal(toggle.disabled, true)
    releaseTool.resolve()
    releaseClose.resolve()
    await disabling
    await until(() => page.toggle() && !page.toggle().disabled, 'the open settings page remained busy after endpoint close')
    assert.equal(page.toggle().getAttribute('aria-checked'), 'false')
    assert.equal(page.address(), undefined)
  } finally {
    releaseTool.resolve()
    releaseClose.resolve()
    await Promise.allSettled([call, disabling])
    closeMock?.mock.restore()
    unregister()
    try { await client.close() } finally { await attached.dispose() }
  }
})

test('reading, editing, review, selective retry and download share one saved translation in the real host', async t => {
  const f = await fixture(t)
  const calls = []
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    preflight() {}
    translate({ basis }) {
      const text = basis.sourceText
      calls.push(text)
      if (text === 'Rain.' && calls.length < 4)
        throw new KernelError('UPSTREAM_FAILURE', 'Echo', { stage: 'model', diagnostic: 'context-echo' })
      return { text: '译文 ' + text, modelId: 'local-test' }
    }
  }
  await f.app.ctx.plugin(Model)
  const { id: projectId } = await f.app.records.createProject('A translation')
  const { document: doc } = await f.app.records.importDocument({ format: 'txt', content: 'Wind.\n\nRain.\n\nSnow.' },
    { projectId, language: 'en' })
  await pair(f)
  const path = '#/projects/' + projectId + '/documents/' + doc.id
  const page = f.mount(path, { liveEvents: true })
  const find = label => [...page.doc.querySelectorAll('button, a')].find(node => node.textContent.trim() === label)
  const press = async label => {
    const button = await until(() => { const el = find(label); return el && !el.disabled && el })
    button.click()
  }
  const second = () => page.doc.querySelector('button[aria-label="第 2 段译文"]')
  await until(() => second()?.textContent.includes('点击填写译文'))
  await press('翻译全文')
  await until(() => find('补译全部失败段'))
  assert.deepEqual(calls, ['Wind.', 'Rain.', 'Rain.', 'Snow.'])
  const first = () => page.doc.querySelector('button[aria-label="第 1 段译文"]')
  first().click()
  const editor = await until(() => page.doc.querySelector('.draft-inline-editor textarea'))
  assert.equal(editor.value, '译文 Wind.')
  Object.getOwnPropertyDescriptor(page.window.HTMLTextAreaElement.prototype, 'value').set.call(editor, '起风了。')
  editor.dispatchEvent(new page.window.Event('input', { bubbles: true }))
  assert.equal(find('导出当前译稿').disabled, true)
  assert.equal(find('补译全部失败段').disabled, true)
  assert.equal(find('补译这一段').disabled, true)
  await press('保存')
  await until(() => first()?.textContent.includes('起风了。'))
  await press('补译全部失败段')
  await until(() => second()?.textContent.includes('译文 Rain.'))
  assert.deepEqual(calls, ['Wind.', 'Rain.', 'Rain.', 'Snow.', 'Rain.'])
  const url = page.window.location.hash
  page.doc.querySelector('[aria-label="审校第 1 段"]').click()
  await until(() => page.doc.querySelector('textarea[aria-label="译文编辑"]')?.value === '起风了。')
  assert.equal(page.window.location.hash, url)
  assert.equal(find('生成全文草稿'), undefined)
  await press('返回全文')
  await until(() => first()?.textContent.includes('起风了。'))
  await press('导出当前译稿')
  await until(() => page.doc.querySelector('.direct-export-links a'))
  await until(() => page.doc.querySelector('.document-output .status-succeeded'))
  assert.doesNotMatch(page.doc.body.textContent, /\[object Object\]/)
  const [file] = f.app.records.listArtifacts(doc.id)
  assert.equal(file.contentMode, 'current-translation')
  assert.match(await readFile(file.path, 'utf8'), /起风了。\s+译文 Rain\.\s+译文 Snow\./)
  assert.equal(calls.length, 5)
  assert.equal(f.writes.filter(url => url.endsWith('/accept')).length, 0)
  page.close()
  const reopened = f.mount(path)
  await until(() => reopened.doc.querySelector('.draft-text')?.textContent.includes('起风了。'))
  assert.equal(calls.length, 5)
  assert.ok(!reopened.reads.some(url => url.includes('direct-translations')))
})

test('one background retry spans pages after closing the browser and never loops on another rejection', async t => {
  const f = await fixture(t)
  const calls = [], rejected = new Set(['First.', 'Last.'])
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    translate({ basis: { sourceText } }) {
      calls.push(sourceText)
      if (rejected.has(sourceText))
        throw new KernelError('UPSTREAM_FAILURE', 'Echo', { stage: 'model', diagnostic: 'context-echo' })
      return { text: '译文 ' + sourceText, modelId: 'local-test' }
    }
  }
  await f.app.ctx.plugin(Model)
  const { id: projectId } = await f.app.records.createProject('Retries')
  const lines = ['First.', ...Array.from({ length: 49 }, (_, i) => 'Other paragraph ' + i), 'Last.']
  const { document: doc } = await f.app.records.importDocument({ format: 'txt', content: lines.join('\n\n') },
    { projectId, language: 'en' })
  const params = { docId: doc.id, mode: 'careful', targetLang: 'zh-CN', fillMissing: true }
  const { taskId } = await f.app.operations.invoke('translate', params)
  await f.app.tasks.wait(taskId)
  const offset = calls.length
  await pair(f)
  const route = '#/projects/' + projectId + '/documents/' + doc.id
  const initial = f.mount(route, { liveEvents: true })
  let page = initial.doc
  const button = label => [...page.querySelectorAll('button:not(:disabled)')].find(el =>
    el.getAttribute('aria-label') === label || el.textContent.trim() === label)
  const press = async label => (await until(() => button(label))).click()
  const draft = () => f.app.records.getCurrentTranslation(doc.id, { targetLang: params.targetLang })
  await press('下一页')
  await press('补译第 51 段')
  await until(() => draft().retryGroups.length === 2 && button('补译全部失败段'))
  assert.deepEqual(calls.slice(offset), ['Last.', 'Last.'])
  assert.equal(draft().items[0].taskId, taskId)
  rejected.delete('Last.')
  const writes = () => f.writes.filter(url => url.endsWith('/translate')).length
  const offsetWrites = writes()
  f.app.tasks.scheduling = true
  await press('补译全部失败段')
  await until(() => page.body.textContent.includes('可以关闭此页'))
  assert.doesNotMatch(page.body.textContent, /请保持此页打开/)
  const batch = f.app.records.listTasks({ docId: doc.id }).at(-1)
  assert.equal(batch.state, 'queued')
  assert.equal(batch.progress.total, 2)
  initial.close()
  f.app.tasks.scheduling = false
  f.app.tasks.schedule()
  assert.equal((await f.app.tasks.wait(batch.id)).state, 'succeeded')
  assert.equal(writes(), offsetWrites + 1)
  page = f.mount(route, { liveEvents: true }).doc
  await press('下一页')
  await until(() => page.querySelector('[aria-label="第 51 段译文"]')?.textContent.includes('译文 Last.'))
  assert.deepEqual(calls.slice(offset + 2), ['First.', 'First.', 'Last.'])
  assert.equal(draft().coverage.failed, 1)
  rejected.clear()
  await press('补译全部失败段')
  await until(() => draft().coverage.failed === 0 && !page.querySelector('.direct-coverage-failed'))
  assert.deepEqual(calls.slice(offset + 5), ['First.'])
})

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

test('ordinary translation does not wait for a terminology scan', async t => {
  const f = await fixture(t)
  const held = Promise.withResolvers()
  let calls = 0
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    translate() { calls++; return { text: '译文。' } }
  }
  await f.app.ctx.plugin(Model)
  const { id: projectId } = await f.app.records.createProject('Terms on demand')
  const { document: { id: docId } } = await f.app.records.importDocument(
    { format: 'txt', content: 'Wind.\n\nRain.\n\nClouds.' }, { projectId, language: 'en' })
  await pair(f)
  const page = f.mount('#/projects/' + projectId + '/documents/' + docId, {
    beforeFetch: url => url.endsWith('/inspectDocumentTerms') ? held.promise : undefined,
  })
  const start = () => [...page.doc.querySelectorAll('button')].find(button => button.textContent.trim() === '翻译全文' && !button.disabled)
  try {
    await until(start)
    const scans = () => f.writes.filter(url => url.endsWith('/inspectDocumentTerms')).length
    assert.equal(scans(), 0)
    page.doc.querySelector('.term-tools button').click()
    await until(() => scans() === 1)
    ;(await until(start)).click()
    await until(() => calls > 0)
    assert.ok(f.writes.some(url => url.endsWith('/translate')))
  } finally {
    held.resolve()
  }
  // Drain both UI paths before the fixture closes the browser.
  await until(() => [...page.doc.querySelectorAll('.draft-text')]
    .filter(el => el.textContent === '译文。').length === 3)
  await until(() => page.doc.querySelector('.document-terms .term-tools button')
    ?.textContent.includes(' · '))
})

test('previous task fills project gaps without translating again and conflicting edits stay in the editor', async t => {
  const f = await fixture(t)
  let calls = 0
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    translate({ basis }) { calls++; return { text: '保存済み ' + basis.sourceText } }
  }
  await f.app.ctx.plugin(Model)
  const { id: projectId } = await f.app.records.createProject('History')
  const { document: { id: docId } } = await f.app.records.importDocument(
    { format: 'txt', content: 'Wind.\n\nRain.' }, { projectId, language: 'en' })
  const targetLang = 'ja'
  const { taskId } = await f.app.tasks.submit(docId, { mode: 'direct', targetLang })
  assert.equal((await f.app.tasks.wait(taskId)).state, 'succeeded')
  const [first, second] = f.app.records.listUnits(docId, { targetLang })
  await f.app.records.writeRevision(first.id, { targetLang, text: '風', baseRevisionId: null })
  await pair(f)
  const path = '#/projects/' + projectId + '/documents/' + docId
  const page = f.mount(path)
  const find = label => [...page.doc.querySelectorAll('button')].find(el => el.textContent.trim() === label)
  const press = async label => (await until(() => { const el = find(label); return el && !el.disabled && el })).click()
  await press('用上次译文填入空白段')
  const button = await until(() => [...page.doc.querySelectorAll('.draft-text')].find(el => el.textContent === '保存済み Rain.'))
  assert.equal(page.doc.querySelector('.draft-text').textContent, '風')
  assert.equal(page.doc.querySelector('a[href*="/review"]').hash, path + '/review?target=ja')
  assert.equal(find('翻译全文'), undefined)
  assert.equal(calls, 2)
  assert.ok(f.writes.some(url => url.endsWith('/operations/applyDirectTranslation')))
  button.click()
  const editor = await until(() => page.doc.querySelector('.draft-inline-editor textarea'))
  Object.getOwnPropertyDescriptor(page.window.HTMLTextAreaElement.prototype, 'value').set.call(editor, '雨。')
  editor.dispatchEvent(new page.window.Event('input', { bubbles: true }))
  const draft = f.app.records.getUnit(second.id, { targetLang }).draft
  await f.app.records.writeRevision(second.id, { targetLang, baseRevisionId: draft.id, text: '大雨。' })
  page.window.dispatchEvent(new page.window.Event('focus'))
  await press('保存')
  const conflict = await until(() => page.doc.querySelector('.draft-conflict-text'))
  assert.equal(conflict.textContent, '大雨。')
  assert.equal(editor.value, '雨。')
  assert.equal(find('保存').disabled, true)
  assert.equal(f.app.records.getUnit(second.id, { targetLang }).draft.text, '大雨。')
  await press('保留我的输入，在新版本上继续编辑')
  await press('保存')
  await until(() => f.app.records.getUnit(second.id, { targetLang }).draft.text === '雨。')
  assert.equal(f.app.records.getUnit(second.id, { targetLang }).accepted, undefined)
  assert.equal(calls, 2)
  assert.equal(f.writes.filter(url => url.endsWith('/translate')).length, 0)
  const review = f.mount(path + '/review?target=ja')
  await until(() => review.doc.querySelector('textarea[aria-label="译文编辑"]')?.value === '風')
  assert.equal(review.doc.querySelector('textarea[aria-label="译文编辑"]').lang, 'ja')
})

test('reopening a project finds ordinary drafts even without local preferences or a translation task', async t => {
  const f = await fixture(t)
  const { id: projectId } = await f.app.records.createProject('Existing translation')
  const { document: { id: docId } } = await f.app.records.importDocument(
    { format: 'txt', content: 'The light has gone out.' }, { projectId, language: 'en' })
  const [unit] = f.app.records.listUnits(docId, { targetLang: 'zh' })
  for (const [targetLang, text] of [['it', 'La luce si è spenta.'], ['zh', '灯灭了。']]) {
    await f.app.records.writeRevision(unit.id, { targetLang, text, baseRevisionId: null })
  }
  const details = await f.app.operations.invoke('getDocument', { docId })
  assert.deepEqual(details.document.savedTargetLanguages, ['zh', 'it'])
  assert.equal(f.app.records.listDocuments()[0].savedTargetLanguages, undefined)
  await pair(f)
  const { doc, window } = f.mount('#/projects/' + projectId + '/documents/' + docId)
  const text = () => doc.querySelector('button.draft-text')?.textContent
  await until(() => text() === '灯灭了。')
  const picker = doc.querySelector('.direct-document-actions select')
  assert.equal(picker.value, 'zh')
  picker.value = 'it'
  picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => text() === 'La luce si è spenta.')
  assert.equal(f.writes.some(url => url.endsWith('/translate')), false)
})

async function dirtyTerm(t, { settings = false } = {}) {
  const f = await fixture(t, { settings })
  const { id: projectId } = await f.app.records.createProject('Term guard fixture')
  const content = ['Mara Vale arrived at dawn.', 'Mara Vale opened the gate.', 'Mara Vale returned at dusk.'].join('\n\n')
  const { document } = await f.app.records.importDocument({ format: 'md', content }, { projectId, language: 'en' })
  await pair(f)
  const hash = '#/projects/' + projectId + '/documents/' + document.id
  const page = f.mount(hash, { liveEvents: true })
  const { window, doc } = page
  const target = () => doc.querySelector('.direct-document-actions select')
  const cancel = () => doc.querySelector('.term-editor button[type="button"]')
  await until(() => doc.querySelector('.connection.online') && target()?.value === 'zh-CN')
  const terms = await until(() => doc.querySelector('.document-terms button[aria-expanded]'))
  terms.click()
  const edit = await until(() => doc.querySelector('.term-evidence > .term-tools button:not(:disabled)'))
  edit.click()
  const input = await until(() => doc.querySelector('.term-editor input'))
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'Unsaved term draft')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  const mayUnload = () => window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }))
  await until(() => target().disabled && !mayUnload())
  return { f, page, hash, input, target, cancel, mayUnload }
}

test('a live settings save preserves a dirty term editor through the workbench preference refresh', async t => {
  const { f, page, input, target, cancel, mayUnload } = await dirtyTerm(t, { settings: true })
  const release = Promise.withResolvers()
  const path = '/api/settings/translation-entry'
  const fetch = page.window.fetch
  let refreshStarted = false
  let refreshedTarget
  page.window.fetch = async (url, options) => {
    if (url !== path || options?.method && options.method !== 'GET') return fetch(url, options)
    refreshStarted = true
    await release.promise
    const response = await fetch(url, options)
    const json = response.json.bind(response)
    response.json = async () => {
      const result = await json()
      refreshedTarget = result.preference?.languages.target
      return result
    }
    return response
  }
  const settings = f.mount('?view=desktop-settings#/settings/translation')
  const settingsTarget = () => [...settings.doc.querySelectorAll('.translation-entry-preferences select')].at(-1)
  const select = (window, picker, value) => {
    picker.value = value
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  const checkDraft = () => {
    assert.equal(page.doc.querySelector('.term-editor input'), input, 'preference refresh must preserve the same dirty editor')
    assert.equal(input.value, 'Unsaved term draft')
    assert.equal(target().value, 'zh-CN')
    assert.equal(target().disabled, true)
    assert.equal(mayUnload(), false)
  }
  try {
    await until(() => settingsTarget()?.value === 'zh-CN' && !settingsTarget().disabled)
    select(settings.window, settingsTarget(), 'ja')
    await until(() => settingsTarget().value === 'ja' && !settingsTarget().disabled && refreshStarted)
    assert.equal((await f.app.operations.invoke('getTranslationEntry', {})).preference.languages.target, 'ja')
    checkDraft()
  } finally { release.resolve() }
  await until(() => refreshedTarget === 'ja')
  await new Promise(setImmediate)
  checkDraft()
  cancel().click()
  await until(() => target().value === 'ja' && !target().disabled && mayUnload())

  select(page.window, target(), 'de')
  await until(() => target().value === 'de')
  select(settings.window, settingsTarget(), 'fr')
  await until(() => refreshedTarget === 'fr')
  await new Promise(setImmediate)
  assert.equal(target().value, 'de', 'another default change must preserve the explicit document language')
  assert.equal(f.writes.includes('/api/operations/confirmDocumentTerm'), false)
})

test('a dirty term editor guards explicit target changes, navigation and unload', async t => {
  const { f, page, hash, input, target, cancel, mayUnload } = await dirtyTerm(t)
  const { window, doc } = page
  assert.equal(target().disabled, true)
  const confirmations = []
  window.confirm = message => { confirmations.push(message); return false }
  const link = await until(() => doc.querySelector('.workspace-nav a[href="#/projects"]'))
  link.click()
  await until(() => confirmations.length === 1)
  assert.equal(window.location.hash, hash)
  assert.equal(doc.querySelector('.term-editor input'), input)
  assert.equal(target().value, 'zh-CN')
  assert.equal(mayUnload(), false)
  cancel().click()
  await until(() => !target().disabled && mayUnload())
  target().value = 'ja'
  target().dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => target().value === 'ja' && doc.querySelector('.document-terms'))
  assert.equal(doc.querySelector('.term-editor input'), null)
  assert.equal(f.writes.includes('/api/operations/confirmDocumentTerm'), false)
})

test('document term review uses the owning project, previews only changed machine drafts and locates them across pages', async t => {
  const f = await fixture(t)
  const calls = []
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    supportsTerms = true
    async translate({ basis }) {
      calls.push(basis)
      const name = basis.effectiveTerms?.[0]?.target ?? (basis.sourceText.endsWith('dusk.') ? '玛拉·韦尔' : '玛拉·维尔')
      return { text: basis.sourceText.startsWith('Mara Vale') ? name + '站在码头。' : '潮位正常。', modelId: 'local-test' }
    }
  }
  await f.app.ctx.plugin(Model)
  const { id: projectId } = await f.app.records.createProject('Harbor')
  const content = ['# Sunrise', 'Mara Vale arrived at dawn.', 'Mara Vale opened the gate.',
    ...Array.from({ length: 46 }, (_, i) => 'Record ' + i + ' is in the log.'),
    '# Sunset', 'Mara Vale returned at dusk.'].join('\n\n')
  const { document: doc } = await f.app.records.importDocument({ format: 'md', content }, { projectId, language: 'en' })
  const options = { docId: doc.id, targetLang: 'zh-CN', mode: 'careful', documentContext: true, fillMissing: true }
  const initial = await f.app.operations.invoke('translate', options)
  assert.equal((await f.app.tasks.wait(initial.taskId)).state, 'succeeded')
  const rows = () => f.app.records.getCurrentTranslation(doc.id, { targetLang: 'zh-CN' }).items
  const manual = rows()[2]
  await f.app.records.writeRevision(manual.unit.id, { targetLang: 'zh-CN', text: '玛拉·维尔打开门。',
    baseRevisionId: manual.decision.revisionId })
  calls.length = 0
  await pair(f)
  const { doc: page, window } = f.mount('#/projects/' + projectId + '/documents/' + doc.id, { liveEvents: true })
  const find = label => [...page.querySelectorAll('.document-terms button:not(:disabled)')].find(
    el => el.textContent.trim() === label)
  const click = async label => (await until(() => find(label))).click()
  const terms = await until(() => page.querySelector('.document-terms button[aria-expanded]'))
  terms.click()
  await until(() => page.querySelector('.term-variants')?.textContent.includes('玛拉·韦尔'))
  await click('指定译名')
  const input = await until(() => page.querySelector('.term-editor input'))
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, '玛拉·维尔')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await click('确认并启用')
  await until(() => find('只重译受影响的 2 段'))
  const preview = page.querySelector('.term-refresh').textContent
  assert.match(preview, /第 2, 51 段/)
  assert.match(preview, /可能产生费用/)
  assert.match(preview, /第 3 段/)
  assert.equal(calls.length, 0)
  await click('只重译受影响的 2 段')
  await until(() => calls.length === 2 && !find('只重译受影响的 2 段') && find('定位第 51 段'))
  await click('定位第 51 段')
  await until(() => page.querySelector('[aria-label="第 51 段译文"]')?.textContent.includes('玛拉·维尔站在码头。'))
  assert.equal(calls[1].effectiveContext.before, 'Sunset')
  assert.equal(calls[1].effectiveContext.earlier, null)
  assert.equal(rows()[2].text, '玛拉·维尔打开门。')
  await click('查看首个保留段落')
  await until(() => page.querySelector('[aria-label="第 3 段译文"]')?.textContent.includes('玛拉·维尔打开门。'))
  assert.equal(calls.length, 2)
})
