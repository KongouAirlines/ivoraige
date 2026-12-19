import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { createApp } from '../src/app.mjs'
import { mockOwnerSession, setBrowserLanguages } from './fixtures/browser-owner.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
const operations = {
  '/capabilities': 'capabilities', '/settings/first-run': 'getFirstRun', '/settings/modelconfig': 'getSettings',
  '/settings/translation-entry': 'getTranslationEntry', '/tasks': 'listTasks', '/projects': 'listProjects', '/documents': 'listDocuments',
}

async function until(check, description) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = check()
    if (result) return result
    await delay(10)
  }
  assert.fail(description)
}

// Only the network and native browser APIs are substituted. All windows share
// the real kernel, DSH profile and owner event subscriptions.
function openWindow(app, path, languages) {
  const { window } = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://localhost/' + path, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const calls = []
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class {
    constructor() {
      this.session = app.events.subscribe({}, { owner: true })
      this.listeners = new Map()
      this.session.onNotice(value => this.emit(value.type, value))
      queueMicrotask(() => this.emit('state.ready', this.session.ready))
    }
    addEventListener(type, listener) { this.listeners.set(type, listener) }
    emit(type, data) { this.listeners.get(type)?.({ data: JSON.stringify(data) }) }
    close() { this.session.close() }
  }
  window.fetch = async (url, { method = 'GET', body } = {}) => {
    const { pathname, searchParams } = new URL(url, window.location.origin)
    const path = pathname.replace(/^\/api/, '')
    const input = body ? JSON.parse(body) : Object.fromEntries(searchParams)
    calls.push({ path, method })
    const scoped = path.match(/^\/projects\/([^/]+)(?:\/(documents|tasks))?$/)
    let result
    if (scoped) {
      const operation = scoped[2] === 'documents' ? 'listProjectDocuments' :
        scoped[2] === 'tasks' ? 'listProjectTasks' : 'getProject'
      result = await app.operations.invoke(operation, { ...input, projectId: decodeURIComponent(scoped[1]) })
    } else if (path === '/desktop-preferences' && method === 'GET') {
      result = { preferences: null }
    } else if (path === '/state') {
      const session = app.events.getSession(input.subscriptionId)
      result = session.snapshot()
      session.acknowledge(result.stateRevision)
    } else {
      const operation = path === '/settings/locale' ? (method === 'PATCH' ? 'updateInterfaceLocale' : 'getInterfaceLocale') : operations[path]
      assert.ok(operation, 'unexpected request ' + method + ' ' + path)
      result = await app.operations.invoke(operation, input)
    }
    return { ok: true, status: 200, json: async () => result }
  }
  mockOwnerSession(window, { languages, generation: app.events.generation })
  window.eval(bundle)
  return { window, document: window.document, calls }
}

test('two workbench windows adopt the committed locale and retain the open editor across a switch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-web-locale-'))
  const config = { store: join(dir, 'store.sqlite'), settingsDir: join(dir, 'settings') }
  let app = await createApp(config)
  const windows = []
  const open = (path, languages) => { const page = openWindow(app, path, languages); windows.push(page); return page }
  const closeWindows = () => { for (const page of windows.splice(0)) page.window.close() }
  t.after(async () => { closeWindows(); await app.dispose(); await rm(dir, { recursive: true, force: true }) })

  const original = await app.operations.invoke('getTranslationEntry', {})
  const { project } = await app.operations.invoke('createProject', { title: '研究 Notes · 日本語' })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'Original text.' }, { language: 'en', projectId: project.id })
  const pending = await app.records.createTranslationTask(document.id, { mode: 'fast', targetLang: 'ja' })
  const main = open('#/translate', ['ja-JP', 'en-US'])
  const settings = open('?view=desktop-settings#/settings/general', ['zh-CN'])
  const chooser = page => page.document.querySelector('.settings-preference-page select:not([disabled]):has(option[value="zh"])')
  await until(() => chooser(settings) && main.document.querySelector('#ordinary-source:not([disabled])'), 'settings and editor load')
  assert.equal(main.document.documentElement.lang, 'en')
  assert.equal(settings.document.documentElement.lang, 'zh-CN')
  const editor = main.document.querySelector('#ordinary-source')
  const languages = () => [...main.document.querySelectorAll('.ordinary-language-pair select')].map(select => select.value)
  const pair = languages()
  Object.getOwnPropertyDescriptor(main.window.HTMLTextAreaElement.prototype, 'value').set.call(editor, '未保存 Δ draft')
  editor.dispatchEvent(new main.window.Event('input', { bubbles: true }))
  const choose = async (page, value) => {
    const select = await until(() => chooser(page), 'settings window ready to accept the next selection')
    select.value = value
    select.dispatchEvent(new page.window.Event('change', { bubbles: true }))
  }
  const firstLocaleWrite = Promise.withResolvers()
  const fetchSettings = settings.window.fetch
  settings.window.fetch = async (url, options) => {
    if (url === '/api/settings/locale' && options?.method === 'PATCH') await firstLocaleWrite.promise
    return fetchSettings(url, options)
  }
  const mayUnload = () => settings.window.dispatchEvent(new settings.window.Event('beforeunload', { cancelable: true }))
  const navigate = () => settings.window.dispatchEvent(new settings.window.CustomEvent('ivoraige:navigate', { detail: '/settings/appearance' }))
  try {
    await choose(settings, 'zh')
    await until(() => settings.document.querySelector('.settings-preference-page select:disabled'), 'locale write did not start')
    assert.equal(mayUnload(), false, 'the pending locale must block browser close')
    navigate()
    await new Promise(setImmediate)
    assert.equal(settings.window.location.hash, '#/settings/general')
    assert.equal(settings.document.querySelector('.settings-confirm'), null)
  } finally { firstLocaleWrite.resolve() }
  await until(() => main.document.documentElement.lang === 'zh-CN', 'owner event reaches the main window')
  await until(() => chooser(settings) && mayUnload(), 'completed locale write still blocks closing')
  navigate()
  await until(() => settings.window.location.hash === '#/settings/appearance', 'completed locale write still blocks navigation')
  settings.window.dispatchEvent(new settings.window.CustomEvent('ivoraige:navigate', { detail: '/settings/general' }))
  settings.window.fetch = fetchSettings
  assert.ok(main.document.querySelector('.workspace-nav [aria-label="项目"]'))

  const leavePrompts = []
  let discard = false
  main.window.confirm = message => { leavePrompts.push(message); return discard }
  const html = main.document.documentElement
  const nativeLang = Object.getOwnPropertyDescriptor(main.window.HTMLElement.prototype, 'lang')
  const projectsLink = () => main.document.querySelector('.workspace-nav a[href="#/projects"]')
  // Click as soon as the English layout commits, before passive effects run.
  Object.defineProperty(html, 'lang', {
    configurable: true,
    get() { return nativeLang.get.call(this) },
    set(value) {
      nativeLang.set.call(this, value)
      if (value !== 'en') return
      delete this.lang
      projectsLink()?.click()
    },
  })
  await choose(settings, 'en')
  await until(() => settings.document.title === 'ivoraige Settings' && main.document.documentElement.lang === 'en', 'English in both windows')
  assert.deepEqual(leavePrompts, ['Discard unsaved text and leave?'])
  assert.equal(main.window.location.hash, '#/translate')
  assert.ok(main.document.querySelector('.workspace-nav [aria-label="Projects"]'))
  assert.equal(main.document.querySelector('#ordinary-source'), editor)
  assert.equal(editor.value, '未保存 Δ draft')
  assert.deepEqual(languages(), pair)
  assert.deepEqual([editor.lang, main.document.querySelector('#ordinary-result').lang], pair)
  assert.deepEqual(await app.operations.invoke('getTranslationEntry', {}), original)
  assert.equal(app.records.getTask(pending.id).state, pending.state)
  assert.equal(app.records.getTask(pending.id).stats.llmCalls, 0)
  assert.deepEqual([...main.calls, ...settings.calls].filter(call => call.method !== 'GET'),
    [{ path: '/settings/locale', method: 'PATCH' }, { path: '/settings/locale', method: 'PATCH' }])

  const destination = projectsLink()
  assert.ok(destination, 'workspace destination is linked')
  discard = true
  destination.click()
  await until(() => main.window.location.hash === '#/projects', 'confirmed navigation leaves the editor')
  assert.deepEqual(leavePrompts, Array(2).fill('Discard unsaved text and leave?'))
  await until(() => main.document.querySelector('.project-list a')?.textContent.includes(project.title), 'user project title preserved')
  assert.equal(main.document.querySelector('label[for="project-title"]').textContent, 'New project name')
  main.window.location.hash = '#/projects/' + project.id
  await until(() => main.document.querySelector('.doc-grid a')?.textContent.includes(document.title), 'project document loads')
  assert.equal(main.document.querySelector('.project-section h2').textContent, 'Documents')
  assert.ok(main.document.querySelector('.doc-grid a').href.endsWith('#/projects/' + project.id + '/documents/' + document.id))
  closeWindows()
  await app.dispose()
  app = await createApp(config)
  const reopened = open('?view=desktop-settings#/settings/general', ['zh-Hans-CN'])
  await until(() => chooser(reopened)?.value === 'en', 'preference survives owner restart')
  assert.equal(reopened.document.documentElement.lang, 'en')
  await app.ctx.settings.mutate('locale', [{ op: 'set', path: ['preference'], value: 'ja-JP' }])
  await until(() => chooser(reopened)?.value === 'ja-JP', 'unknown stored language remains visible')
  assert.equal(reopened.document.documentElement.lang, 'zh-CN')
  await choose(reopened, '')
  await until(() => chooser(reopened)?.value === '', 'system mode restored')
  assert.equal((await app.operations.invoke('getInterfaceLocale', {})).preference, null)
  setBrowserLanguages(reopened.window, ['ja-JP', 'en-GB'])
  reopened.window.dispatchEvent(new reopened.window.Event('languagechange'))
  await until(() => reopened.document.documentElement.lang === 'en', 'system mode follows live browser language changes')
  assert.equal((await app.operations.invoke('getInterfaceLocale', {})).preference, null)

  const fetch = reopened.window.fetch
  reopened.window.fetch = (url, options) => url === '/api/settings/locale' && options?.method === 'PATCH'
    ? Promise.resolve({ ok: false, status: 503, json: async () => ({ error: { message: 'Save failed' } }) })
    : fetch(url, options)
  await choose(reopened, 'zh')
  await until(() => reopened.document.querySelector('[role="alert"]')?.textContent.includes('Could not load or save'), 'failed write has a recovery action')
  assert.equal(chooser(reopened).value, '')
  assert.equal(reopened.document.documentElement.lang, 'en')
  assert.equal((await app.operations.invoke('getInterfaceLocale', {})).preference, null)
  reopened.window.fetch = fetch
  reopened.document.querySelector('[role="alert"] button').click()
  await until(() => !reopened.document.querySelector('[role="alert"]'), 'retry reads committed preference')
  await assert.rejects(app.operations.invoke('updateInterfaceLocale', { preference: 'xx' }), { code: 'INVALID_ARGUMENT' })
})
