import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import { mockOwnerSession, setBrowserLanguages } from './fixtures/browser-owner.mjs'
import { createSettingsRuntime } from '../dist/settings-runtime-test.mjs'
import { settingsNavigationItems } from '../web/settings-navigation.mjs'
import { modelPresets } from '../src/model-presets.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')

const capabilities = {
  features: ['settings', 'workbench', 'documents', 'tasks', 'projects'],
  settingsPages: [{ id: 'models', label: '模型', order: 10 }],
  plugins: [{ id: 'babeldoc', label: 'BabelDOC', category: 'PDF', installed: false, enabled: false,
    readiness: 'unavailable', installable: false, installMethods: [] }],
  inputFormats: ['txt', 'md'], components: {},
}
const modelSettings = { selected: null, savedModels: [], routes: {}, credentials: {},
  revisions: { routes: 1, selected: 1 } }

function fixture({ desktopPreferences = null, hash = '#/projects/fixture-project/documents/doc/review', modelReadFails = 0, previewReadFails = 0, deferModelSave = false,
  deferWrite, trialReply, updateStatus,
  settingsPages = capabilities.settingsPages, initialSettings = modelSettings, operations, features = capabilities.features,
  translationPreference, ordinarySession, entryPreviewGrant, completeTranslation = false, languages = ['zh-CN'] } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: `http://localhost/${hash}`, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  const calls = []
  const streams = [], snapshots = []
  let failures = modelReadFails
  let previewFailures = previewReadFails
  let mcpEnabled = false
  let settings = structuredClone(initialSettings)
  let entry = { mode: 'remember', fixed: null, last: null, ...translationPreference }
  let releaseSave
  window.structuredClone = structuredClone
  window.AbortController = AbortController
  window.AbortSignal = AbortSignal
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.confirm = () => true
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  window.EventSource = class {
    constructor(url) { this.url = url; this.listeners = new Map(); streams.push(this) }
    addEventListener(type, callback) { this.listeners.set(type, callback) }
    emit(type, data) { this.listeners.get(type)?.({ data: JSON.stringify(data) }) }
    close() { this.closed = true }
  }
  window.fetch = async (url, options = {}) => {
    const path = String(url).replace(/^\/api/, '')
    calls.push({ path, method: options.method ?? 'GET', body: options.body })
    if (options.method && options.method !== 'GET') await deferWrite?.(path)
    if (path === '/operations/trialTranslation' && trialReply) return trialReply(options)
    if (path.startsWith('/state?')) return new Promise(resolve => snapshots.push(value =>
      resolve({ ok: true, status: 200, json: async () => value })))
    if (path === '/settings/modelconfig' && failures-- > 0) {
      return { ok: false, status: 503, json: async () => ({ error: { message: 'temporary read failure' } }) }
    }
    if (path === '/settings/modelconfig' && options.method === 'PATCH' && deferModelSave) {
      await new Promise(resolve => { releaseSave = resolve })
    }
    let data
    if (path === '/capabilities') data = { ...capabilities, features, settingsPages, operations }
    else if (path === '/settings/runtime') data = { settings: { revision: 1, translationTimeout: {
      overrideMs: 23456, effectiveMs: 23456, builtInMs: 120000, maximumMs: 2147483647,
    } } }
    else if (path === '/settings/locale') data = { preference: null }
    else if (path === '/desktop-updates') data = updateStatus ?? { available: false }
    else if (path === '/desktop-preferences') {
      if (options.method === 'POST') Object.assign(desktopPreferences, JSON.parse(options.body))
      data = { preferences: desktopPreferences }
    }
    else if (path === '/entries' || path === '/entries/mcp') {
      if (options.method === 'POST') mcpEnabled = JSON.parse(options.body).enabled
      data = { mcp: { available: true, enabled: mcpEnabled, busy: false,
        address: mcpEnabled ? 'http://localhost/mcp' : null } }
    }
    else if (path === '/tasks' || path.startsWith('/tasks?')) data = { items: [], nextCursor: null }
    else if (path === '/settings/modelconfig') {
      if (options.method === 'PATCH') {
        const body = JSON.parse(options.body)
        const connectionId = body.newConnection ? 'ivoraige-connection-fixture' : body.provider
        settings = { ...settings,
          createdConnectionId: body.newConnection ? connectionId : undefined,
          routes: { ...settings.routes, [connectionId]: { apiKeyEnv: body.credentialRef, api: body.api, baseURL: body.baseURL } },
          connections: body.newConnection
            ? [{ id: connectionId, provider: body.provider, explicit: true }] : settings.connections,
          savedModels: [{ provider: connectionId, model: body.model, timeoutMs: body.timeoutMs }],
        }
      }
      data = { settings }
    }
    else if (path === '/settings/modelconfig/impact') {
      const target = JSON.parse(options.body)
      const matches = (provider, model) => provider === target.connectionId && (!target.model || target.model === model)
      const formal = settings.selected && matches(settings.selected.provider, settings.selected.model)
      const candidate = target.candidateBaseURL ? new URL(target.candidateBaseURL).origin : null
      const before = settings.routes[target.connectionId]?.baseURL ??
        settings.presets?.find(item => item.defaults.provider === target.connectionId)?.models[0]?.baseURL
      const destination = before && candidate && new URL(before).origin !== candidate
        ? { requiresConfirmation: true, origins: [candidate] } : null
      data = { impact: { connectionId: target.connectionId, destination, models: settings.savedModels.filter(row => matches(row.provider, row.model)).map(row => row.model),
        formalModel: formal ? settings.selected.model : null, taskCount: 1, resumableCount: 1,
        tasks: [{ id: 'task.sample', model: 'alpha', state: 'paused' }],
        taskReferencesAvailable: true, blockers: formal ? ['formal-default'] : [], revisions: settings.revisions } }
    }
    else if (path === '/settings/modelconfig/connection' && options.method === 'PATCH') {
      const { connectionId, baseURL } = JSON.parse(options.body)
      settings.routes[connectionId].baseURL = baseURL
      data = { settings }
    }
    else if (path === '/ordinary/preview' && options.method === 'POST') data = { text: '预览译文' }
    else if (path.startsWith('/ordinary/preview?') && options.method !== 'POST') {
      if (previewFailures-- > 0) return { ok: false, status: 503,
        json: async () => ({ error: { message: 'temporary preview read failure' } }) }
      const q = new URL(path, 'http://localhost').searchParams
      data = { preview: { connectionId: q.get('connectionId'), model: q.get('model'),
        destination: 'http://127.0.0.1:8042/v1', revision: String(settings.revisions.selected) } }
    }
    else if (path === '/settings/translation-entry') {
      if (options.method === 'PATCH') entry = { ...entry, ...JSON.parse(options.body) }
      data = { preference: entry }
    }
    else if (completeTranslation && path === '/documents/import') data = { document: { id: 'doc' } }
    else if (completeTranslation && path === '/documents/doc/translate') data = { taskId: 'task.translation' }
    else if (completeTranslation && path === '/tasks/task.translation') data = { task: {
      id: 'task.translation', kind: 'translate', state: 'succeeded', result: { document: { id: 'doc' } },
    } }
    else if (path === '/documents/doc') data = { document: {
      id: 'doc', projectId: 'fixture-project', title: 'Test document', language: 'en', format: 'txt', unitCount: 1,
      availableOutputs: ['md'],
    } }
    else if (path.startsWith('/documents/doc/units')) data = { items: [{
      id: 'unit-1', order: 0, kind: 'paragraph', translatable: true, sourceText: 'Source text',
    }], nextCursor: null }
    else if (path.startsWith('/units/unit-1/revisions')) data = { items: [], nextCursor: null }
    else if (path === '/units/unit-1' && options.method === 'PATCH') data = {
      revision: { id: 'rev-1', text: JSON.parse(options.body).text },
    }
    else if (path.startsWith('/units/unit-1')) data = {
      unit: { id: 'unit-1', order: 0, kind: 'paragraph', translatable: true, sourceText: 'Source text' },
      draft: null, accepted: null,
    }
    else if (path.startsWith('/documents/doc/artifacts') || path.startsWith('/documents/doc/snapshots')) {
      data = { items: [], nextCursor: null }
    } else if (path.startsWith('/documents?')) data = { items: [], nextCursor: null }
    else if (options.method && options.method !== 'GET') data = {}
    else throw new Error(`Unexpected request ${path}`)
    return { ok: true, status: 200, json: async () => data }
  }
  mockOwnerSession(window, { languages })
  if (ordinarySession) window.sessionStorage.setItem('ivoraige.u01.test-domain', JSON.stringify(ordinarySession))
  if (entryPreviewGrant) window.localStorage.setItem('ivoraige.entry-preview.test-domain', JSON.stringify(entryPreviewGrant))
  window.eval(bundle)
  return { window, calls, streams, snapshots, releaseSave: () => releaseSave?.(), close: () => window.close() }
}

async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    const value = check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(message)
}
function click(window, node) {
  assert.ok(node, 'expected clickable element')
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}
function key(window, value, modifier = 'ctrlKey') {
  const event = new window.KeyboardEvent('keydown', { key: value, [modifier]: true, bubbles: true, cancelable: true })
  window.dispatchEvent(event)
  return event
}
function setInput(window, node, value) {
  const prototype = node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
  setter.call(node, value)
  node.dispatchEvent(new window.Event('input', { bubbles: true }))
}
function mayUnload(window) {
  return window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }))
}
function writes(calls) { return calls.filter(call => call.method !== 'GET') }

test('settings overlay preserves Workbench draft and suspends its shortcuts', async () => {
  const app = fixture()
  const { window, calls } = app
  try {
    const editor = await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench editor did not load')
    assert.equal(mayUnload(window), true)
    setInput(window, editor, 'Unsaved translation')
    await until(() => window.document.body.textContent.includes('尚未保存'), 'draft was not marked dirty')
    click(window, window.document.querySelector('a[title="设置"]'))
    await until(() => window.document.querySelector('dialog[open] .settings-navigation button'), 'settings did not open')
    assert.equal(window.document.querySelector('textarea[aria-label="译文编辑"]'), editor)
    assert.equal(editor.value, 'Unsaved translation')
    assert.equal(mayUnload(window), false, 'Opening settings must not hide an unsaved workbench draft')
    for (const modifier of ['ctrlKey', 'metaKey']) {
      assert.equal(key(window, 'Enter', modifier).defaultPrevented, false)
      assert.equal(key(window, 'r', modifier).defaultPrevented, false)
    }
    assert.deepEqual(writes(calls), [])
    click(window, window.document.querySelector('button[aria-label="关闭设置"]'))
    await until(() => !window.document.querySelector('dialog[open]'), 'settings did not close')
    assert.equal(key(window, 'Enter').defaultPrevented, true)
    await until(() => writes(calls).some(call => call.path === '/units/unit-1' && call.method === 'PATCH'), 'save shortcut did not resume')
    await until(() => window.document.body.textContent.includes('草稿已保存'), 'save did not finish')
    await until(() => mayUnload(window), 'the saved draft still blocks closing')
    assert.equal(key(window, 'r').defaultPrevented, true)
    await until(() => writes(calls).some(call => call.path === '/documents/doc/translate'), 'Workbench shortcut did not resume')
  } finally { app.close() }
})

test('nested settings Back cancellation preserves history and Forward returns to detail', async () => {
  const app = fixture()
  const { window } = app
  try {
    await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench did not load')
    window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: '/models' }))
    await until(() => window.location.hash === '#/models', 'models route did not open')
    const add = await until(() => [...window.document.querySelectorAll('dialog button')].find(button => button.textContent === '添加模型'), 'model list did not load')
    click(window, add)
    await until(() => window.location.hash.includes('new=1'), 'model detail route did not open')
    const provider = await until(() => window.document.querySelector('dialog input[placeholder="例如 deepseek"]'), 'model form did not mount')
    setInput(window, provider, 'pending-provider')
    setInput(window, window.document.querySelector('dialog input[placeholder="服务实际支持的模型 ID"]'), 'pending-model')
    await until(() => [...window.document.querySelectorAll('dialog button')].some(button => button.textContent === '仅保存' && !button.disabled), 'dirty model form did not commit')
    const detailHash = window.location.hash
    const historyLength = window.history.length
    window.history.back()
    const cancel = await until(() => [...window.document.querySelectorAll('.settings-confirm button')].find(button => button.textContent === '继续编辑'), 'dirty navigation did not prompt')
    const prompt = window.document.querySelector('#settings-confirm-message')
    const discardButton = window.document.querySelector('.settings-confirm button:last-child')
    await until(() => window.document.activeElement === cancel, 'confirmation did not receive focus')
    discardButton.focus()
    assert.ok(window.document.activeElement === discardButton, 'changing a translated prompt moved keyboard focus')
    assert.equal(prompt.textContent, '设置修改尚未保存。放弃修改并离开吗？')
    setBrowserLanguages(window, ['en-US'])
    window.dispatchEvent(new window.Event('languagechange'))
    await until(() => cancel.textContent === 'Keep editing', 'open prompt did not follow browser language')
    assert.equal(prompt.textContent, 'Discard unsaved settings and leave?')
    assert.equal(window.document.querySelector('#settings-confirm-title').textContent, 'Unsaved changes')
    assert.ok(window.document.activeElement === discardButton, 'changing a translated prompt moved keyboard focus')
    click(window, cancel)
    await until(() => window.location.hash === detailHash && !window.document.querySelector('.settings-confirm'), 'canceled Back did not restore detail')
    assert.equal(window.history.length, historyLength)
    assert.equal(provider.value, 'pending-provider')
    assert.deepEqual(writes(app.calls), [])
    setBrowserLanguages(window, ['zh-CN'])
    window.dispatchEvent(new window.Event('languagechange'))
    window.history.back()
    const discard = await until(() => [...window.document.querySelectorAll('.settings-confirm button')].find(button => button.textContent === '放弃修改'), 'second Back did not prompt')
    click(window, discard)
    await until(() => window.location.hash === '#/models' && !window.document.querySelector('.settings-confirm'), 'approved Back did not reach model list')
    window.history.forward()
    await until(() => window.location.hash === detailHash, 'Forward did not return to detail')
    assert.equal(window.history.length, historyLength)
  } finally { app.close() }
})

test('PDF component detail uses the same overlay history and returns to projects', async () => {
  const app = fixture()
  const { window } = app
  try {
    await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench did not load')
    click(window, window.document.querySelector('a[href="#/projects"]'))
    await until(() => window.location.hash === '#/projects', 'project link did not navigate')
    click(window, window.document.querySelector('a[title="设置"]'))
    await until(() => window.location.hash === '#/settings/appearance', 'settings did not open from projects')
    const dialog = window.document.querySelector('dialog[open].full-page-settings')
    assert.ok(dialog)
    assert.equal(dialog.querySelector('.eyebrow'), null)
    const items = [...dialog.querySelectorAll('.settings-category-navigation button')]
    assert.deepEqual(items.map(item => item.textContent), ['外观与界面', '接口'])
    assert.equal(items[0].getAttribute('aria-current'), 'page')
    assert.equal(window.document.querySelector('.workspace-nav a[href="#/plugins/pdf"]'), null)
    const link = await until(() => dialog.querySelector('.settings-resource-links a[href="#/plugins"]'), 'Plugin catalog link did not register')
    click(window, link)
    await until(() => window.location.hash === '#/plugins' && window.document.querySelector('.plugin-catalog'), 'Plugin catalog did not open')
    assert.equal(window.document.querySelector('dialog[open]'), null)
    click(window, window.document.querySelector('.plugin-catalog a[href="#/plugins/babeldoc"]'))
    await until(() => window.location.hash === '#/plugins/babeldoc' && window.document.querySelector('.plugin-catalog[aria-label="BabelDOC"]'), 'PDF detail did not open')
    assert.equal(window.document.querySelector('.settings-navigation'), null)
    window.history.back()
    await until(() => window.location.hash === '#/plugins', 'Back did not reach catalog')
    window.history.back()
    await until(() => window.location.hash === '#/settings/appearance', 'Back did not recover settings')
    window.history.back()
    await until(() => window.location.hash === '#/projects' && !window.document.querySelector('dialog[open]'), 'Back did not return to projects')
    assert.ok(window.document.querySelector('.projects-page'))
  } finally { app.close() }
})

test('settings categories show only available preferences and keep unknown contribution order', () => {
  const future = Array.from({ length: 12 }, (_, order) => ({ id: `future-${order}`, label: `Future ${order}`, order }))
  const pages = Object.freeze([...future, capabilities.settingsPages[0],
    { id: 'data', label: 'Data' }, { id: 'runtime', label: '全局运行' }])
  const items = settingsNavigationItems(pages, { appearance: true })
  assert.deepEqual(items.slice(0, 3).map(item => [item.id, item.label]),
    [['appearance', '外观与界面'], ['runtime', '连接与运行'], ['data', '数据与存储']])
  assert.deepEqual(items.slice(3), future)
  assert.deepEqual(settingsNavigationItems([]), [])
})

// Exercise future contributions through the real window and DSH runtime without
// adding them to the application's installed component catalog.
const windowBuild = await build({
  stdin: { contents: `export { default as React } from 'react';
    export { createRoot } from 'react-dom/client';
    export { SettingsWindow } from './settings-window.jsx';
    export { workbenchLocale } from './locale.mjs'`,
    resolveDir: fileURLToPath(new URL('../web/', import.meta.url)) },
  bundle: true, write: false, outfile: 'settings-window-test.js',
  format: 'iife', globalName: 'SettingsWindowTest', platform: 'browser', target: 'es2022', plugins: [pinnedClientPlugin],
})
const windowBundle = windowBuild.outputFiles.find(file => file.path.endsWith('.js')).text

test('standalone settings mount without a workspace or HTML modal and use guarded links', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  let modalCalls = 0
  window.HTMLDialogElement.prototype.showModal = () => { modalCalls += 1 }
  setBrowserLanguages(window, ['zh-CN'])
  window.eval(windowBundle)
  const { React, createRoot, SettingsWindow } = window.SettingsWindowTest
  const Runtime = () => React.createElement('p', null, '运行参数')
  const runtime = createSettingsRuntime({ runtime: Runtime })
  await runtime.sync([{ id: 'runtime', label: '全局运行', order: 10 }])
  const navigations = []
  const answers = []
  let update
  function Harness() {
    const [path, setPath] = React.useState('/settings')
    const [confirmation, setConfirmation] = React.useState(null)
    update = setConfirmation
    return React.createElement(SettingsWindow, {
      runtime, path, standalone: true, appearance: React.createElement('p', null, '外观偏好'),
      navigate: route => { navigations.push(route); setPath(route) },
      capabilities: {}, resourceLinks: [{ href: '/services', label: '本机服务' }],
      confirmation, answerConfirmation: choice => { answers.push(choice); setConfirmation(null) },
    })
  }
  const root = createRoot(window.document.getElementById('root'))
  try {
    root.render(React.createElement(Harness))
    const element = await until(() => window.document.querySelector('main.standalone-settings'), 'standalone shell did not mount')
    await until(() => element.textContent.includes('外观偏好'), 'default appearance did not mount')
    assert.deepEqual(navigations, ['/settings/appearance'])
    assert.equal(modalCalls, 0)
    assert.equal(window.document.querySelector('dialog'), null)
    assert.equal(element.querySelector('[aria-label="关闭设置"]'), null)
    assert.equal(window.document.documentElement.style.overflow, '')
    click(window, [...element.querySelectorAll('.settings-category-navigation button')]
      .find(button => button.textContent === '连接与运行'))
    await until(() => element.textContent.includes('运行参数'), 'real runtime contribution did not mount')
    update('放弃设置修改？')
    const prompt = await until(() => element.querySelector('[role="alertdialog"]'), 'confirmation did not mount')
    assert.ok(element.querySelector('.settings-main').hasAttribute('inert'))
    prompt.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await until(() => !element.querySelector('[role="alertdialog"]'), 'Esc did not cancel closing')
    assert.deepEqual(answers, [false])
    click(window, element.querySelector('.settings-resource-links a[href="#/services"]'))
    await until(() => navigations.at(-1) === '/services', 'resource link did not use the navigation adapter')
  } finally {
    root.unmount()
    await runtime.dispose()
    window.close()
  }
})

test('future pages stay clickable and dynamic removal retains the active draft without empty groups', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  setBrowserLanguages(window, ['zh-CN'])
  window.eval(windowBundle)
  const { React, createRoot, SettingsWindow } = window.SettingsWindowTest
  const Page = ({ available }) => React.createElement('input', { 'aria-label': 'contribution draft',
    defaultValue: 'unsaved draft', disabled: !available })
  const runtime = createSettingsRuntime({ models: Page, future: Page, another: Page })
  const future = { id: 'future', label: 'Future contribution', order: 20 }
  const another = { id: 'another', label: 'Another contribution', order: 30 }
  let path = '/settings'
  const navigations = []
  function Harness() {
    const [current, setCurrent] = React.useState(path)
    return React.createElement(SettingsWindow, { runtime, path: current,
      navigate: next => { path = next; navigations.push(next); setCurrent(next) },
      capabilities: {}, close() {}, refreshCapabilities() {}, resourceLinks: [{ href: '/plugins', label: 'Plugins' }] })
  }
  const root = createRoot(window.document.getElementById('root'))
  const categories = () => [...window.document.querySelectorAll('.settings-category-navigation button')].map(node => node.textContent)
  const navButton = label => [...window.document.querySelectorAll('.settings-navigation button')].find(node => node.textContent === label)
  const catalogLink = () => window.document.querySelector('.settings-resource-links a[href="#/plugins"]')
  try {
    await runtime.sync([])
    root.render(React.createElement(Harness))
    await until(catalogLink, 'Plugin catalog link missing')
    assert.equal(path, '/settings')
    assert.deepEqual(categories(), [])
    await runtime.sync([future, another])
    await until(() => navButton('Future contribution')?.getAttribute('aria-current') === 'page', 'first available setting was not selected')
    assert.ok(navButton('Another contribution'))
    assert.equal(path, '/settings/future')
    assert.deepEqual(categories(), ['Future contribution', 'Another contribution'])
    const draft = window.document.querySelector('input[aria-label="contribution draft"]')
    draft.value = 'keep this draft'
    await runtime.sync([])
    await until(() => draft.disabled, 'removed page must disable its retained form')
    assert.match(window.document.querySelector('[role="alert"]').textContent, /已卸载/)
    assert.equal(draft.value, 'keep this draft')
    assert.deepEqual(categories(), [])
    assert.equal(path, '/settings/future')
    assert.deepEqual(navigations, ['/settings/future'])
    assert.match(window.document.querySelector('nav').textContent, /没有可用的设置页面/)
    await runtime.sync([another])
    await until(() => navButton('Another contribution'), 'remaining setting inaccessible')
    click(window, navButton('Another contribution'))
    await until(() => path === '/settings/another' && !window.document.querySelector('[role="alert"]'), 'remaining setting did not open')
    await runtime.sync([])
    await until(() => window.document.querySelector('input[aria-label="contribution draft"]')?.disabled, 'removed setting can still submit')
  } finally {
    root.unmount()
    await runtime.dispose()
    dom.window.close()
  }
})

test('a missing models deep link keeps its query and offers the plugin catalog without creating another settings group', async () => {
  const app = fixture({ hash: '#/settings/models?provider=missing&model=literal%252Fvalue',
    settingsPages: [] })
  try {
    const catalogLink = await until(() => app.window.document.querySelector('.settings-resource-links a[href="#/plugins"]'), 'Plugin catalog navigation missing')
    assert.equal(app.window.location.hash, '#/settings/models?provider=missing&model=literal%252Fvalue')
    assert.match(app.window.document.querySelector('.settings-content').textContent, /设置页面不可用/)
    assert.ok(!app.window.document.querySelector('.settings-category-navigation button[aria-current="page"]'))
    click(app.window, catalogLink)
    await until(() => app.window.location.hash === '#/plugins', 'Plugin catalog not clickable')
    assert.deepEqual(writes(app.calls), [])
  } finally { app.close() }
})

test('a pending model save blocks Back without a discard prompt', async () => {
  const app = fixture({ deferModelSave: true })
  const { window, calls } = app
  try {
    await until(() => window.document.querySelector('.workspace-nav a[href="#/services"]'), 'service launcher missing')
    window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: '/models' }))
    const add = await until(() => [...window.document.querySelectorAll('dialog button')].find(button => button.textContent === '添加模型'), 'model list missing')
    click(window, add)
    const provider = await until(() => window.document.querySelector('dialog input[placeholder="例如 deepseek"]'), 'model form missing')
    setInput(window, provider, 'provider')
    setInput(window, window.document.querySelector('dialog input[placeholder="服务实际支持的模型 ID"]'), 'model')
    const save = await until(() => [...window.document.querySelectorAll('dialog button')].find(button => button.textContent === '仅保存' && !button.disabled), 'save did not enable')
    const detailHash = window.location.hash
    assert.equal(mayUnload(window), false, 'The unsaved setting must block a close')
    click(window, save)
    await until(() => calls.some(call => call.path === '/settings/modelconfig' && call.method === 'PATCH'), 'save request did not start')
    window.history.back()
    await until(() => window.location.hash === detailHash, 'busy Back was not reversed')
    assert.equal(mayUnload(window), false, 'A pending setting save must block a close')
    assert.equal(window.document.querySelector('.settings-confirm'), null)
    assert.equal(calls.filter(call => call.path === '/settings/modelconfig' && call.method === 'PATCH').length, 1)
    app.releaseSave()
    await until(() => window.location.hash.includes('provider=provider'), 'save did not settle before teardown')
    await until(() => mayUnload(window), 'a completed setting save still blocks closing')
  } finally { app.releaseSave(); app.close() }
})

test('malformed direct settings hash falls back without mounting a settings dialog', async () => {
  const app = fixture({ hash: '#/settings/%E0%A4%A' })
  try {
    await until(() => app.window.document.querySelector('.app-shell'), 'app did not render')
    assert.equal(app.window.document.querySelector('dialog'), null)
  } finally { app.close() }
})

test('model load failure exposes a retry that reads successfully', async () => {
  const app = fixture({ hash: '#/settings/models', modelReadFails: 1 })
  const { window, calls } = app
  try {
    const retry = await until(() => [...window.document.querySelectorAll('dialog button')].find(button => button.textContent === '重试'), 'model retry missing')
    assert.match(window.document.querySelector('dialog').textContent, /temporary read failure/)
    click(window, retry)
    await until(() => window.document.querySelector('dialog .settings-heading h2')?.textContent === '已保存的模型', 'model settings did not recover')
    assert.equal(calls.filter(call => call.path === '/settings/modelconfig').length, 2)
  } finally { app.close() }
})

for (const identity of ['new', 'changed']) {
  for (const action of ['仅保存', '保存并用于翻译']) {
    test(`model save retains unsubmitted credential: ${identity}, ${action}`, async () => {
      const app = fixture({ hash: identity === 'new' ? '#/settings/models?new=1' : '#/settings/models?provider=original&model=original' })
      const { window, calls } = app
      const button = text => [...window.document.querySelectorAll('dialog button')].find(node => node.textContent === text)
      try {
        const provider = await until(() => window.document.querySelector('input[placeholder="例如 deepseek"]'), 'model form missing')
        setInput(window, provider, 'target-provider')
        setInput(window, window.document.querySelector('input[placeholder="服务实际支持的模型 ID"]'), 'target-model')
        click(window, button('凭据'))
        const secret = await until(() => window.document.querySelector('input[type="password"]'), 'credential tab missing')
        setInput(window, window.document.querySelector('.credential-form input:not([type="password"])'), 'TEST_KEY_REF')
        setInput(window, secret, 'test-only-unsaved-secret')
        click(window, await until(() => button(action)?.disabled === false && button(action), 'save not enabled'))
        // The route can change while the old form still shows its pending
        // state. A status elsewhere on the page says nothing about this save.
        await until(() => window.location.hash.includes('provider=target-provider') &&
          [...window.document.querySelectorAll('dialog .hint')].some(node => node.textContent.includes('API Key 尚未保存')),
        'saved detail did not preserve the unsubmitted credential warning')
        assert.equal(window.document.querySelector('input[type="password"]').value, 'test-only-unsaved-secret')
        assert.equal(window.document.querySelector('.credential-form input:not([type="password"])').value, 'TEST_KEY_REF')
        assert.match(window.document.body.textContent, /API Key 尚未保存/)
        assert.equal(writes(calls).length, 1)
        assert.equal(writes(calls)[0].method, 'PATCH')
        assert.ok(!writes(calls)[0].body.includes('test-only-unsaved-secret'))
        click(window, window.document.querySelector('button[aria-label="关闭设置"]'))
        click(window, await until(() => button('继续编辑'), 'unsubmitted credential must guard closing'))
        await until(() => !window.document.querySelector('.settings-confirm'), 'close cancel did not settle')
        assert.equal(window.document.querySelector('input[type="password"]').value, 'test-only-unsaved-secret')
        click(window, button('保存凭据'))
        await until(() => window.document.querySelector('input[type="password"]').value === '', 'successful credential save must clear input')
        const credentialWrites = calls.filter(call => call.path === '/settings/credentials' && call.method === 'PUT')
        assert.equal(credentialWrites.length, 1)
        assert.deepEqual(JSON.parse(credentialWrites[0].body), { ref: 'TEST_KEY_REF', value: 'test-only-unsaved-secret' })
      } finally { app.close() }
    })
  }
}

test('rejected shortcut save keeps the workbench translation available to copy', async t => {
  const f = fixture()
  t.after(f.close)
  const { window } = f
  const editor = await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'No editor')
  setInput(window, editor, 'Keep this draft')
  await until(() => !mayUnload(window), 'Missing draft guard')
  const requests = []
  const fetch = window.fetch
  window.fetch = async (url, options) => {
    if (options.method !== 'PATCH') return fetch(url, options)
    requests.push(url)
    return { ok: false, status: 401, json: async () => ({ error: { message: 'Local authorization required' } }) }
  }
  key(window, 'Enter')
  await until(() => window.document.body.textContent.includes('授权已失效'), 'No lost session notice')
  assert.equal(window.document.querySelector('textarea[aria-label="译文编辑"]'), editor)
  assert.equal(editor.value, 'Keep this draft')
  assert.equal(mayUnload(window), false)
  assert.deepEqual(requests, ['/api/units/unit-1'])
})

for (const loss of ['save', 'snapshot', 'replacement stream']) {
  test('runtime draft and close guard survive expired owner during ' + loss, async t => {
    const f = fixture({ hash: '?view=desktop-settings#/settings/runtime',
      settingsPages: [{ id: 'runtime', label: 'Runtime', order: 10 }] })
    t.after(f.close)
    const { window, streams } = f
    const doc = window.document
    const input = await until(() => doc.querySelector('input[type="number"]'), 'Runtime input unavailable')
    setInput(window, input, '34567')
    const save = await until(() => doc.querySelector('button[type="submit"]:not(:disabled)'), 'No save')
    const stream = streams[0]
    const requests = []
    window.fetch = async (path, options) => {
      requests.push([path, options.method])
      return { ok: false, status: 401, json: async () => ({ error: { message: 'Local authorization required' } }) }
    }
    if (loss === 'save') save.click()
    else stream.emit('state.ready', { generation: loss === 'snapshot' ? 'test-generation' : 'replacement',
      subscriptionId: 'fixture', scope: {}, barrierRevision: 0 })
    await until(() => stream.closed && doc.body.textContent.includes('授权已失效'), 'Expired session not reported')
    assert.equal(doc.querySelector('input[type="number"]'), input)
    assert.equal(input.value, '34567')
    assert.equal(mayUnload(window), false)
    save.click()
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.deepEqual(requests, loss === 'save' ? [['/api/settings/runtime', 'PATCH']]
      : loss === 'snapshot' ? [['/api/state?subscriptionId=fixture', 'GET']] : [])
    assert.equal(input.value, '34567')
    assert.equal(mayUnload(window), false)
  })
}

test('existing WebUI waits for the ready barrier and drains a final invalidation during snapshot application', async () => {
  const f = fixture()
  try {
    const stream = await until(() => f.streams[0], 'state stream did not mount')
    assert.equal(stream.url, '/api/events/state')
    const ready = { subscriptionId: 'ui-session', generation: 'test-generation', scope: {}, barrierRevision: 0 }
    stream.emit('state.ready', ready)
    await until(() => f.snapshots.length === 1, 'ready did not trigger authoritative read')
    assert.equal(f.window.document.querySelector('.connection.online'), null)
    stream.emit('state.invalidated', { ...ready, type: 'state.invalidated', stateRevision: 2 })
    f.snapshots[0]({ ...ready, stateRevision: 1, state: {} })
    await until(() => f.snapshots.length === 2, 'buffered invalidation did not re-read')
    assert.equal(f.window.document.querySelector('.connection.online'), null)
    f.snapshots[1]({ ...ready, stateRevision: 2, state: {} })
    await until(() => f.window.document.querySelector('.connection.online'), 'quiescent state did not synchronize')
    assert.equal(f.snapshots.length, 2)
  } finally { f.close() }
})


test('model form creates and reuses an independent connection through the existing settings entry', async () => {
  const { window, calls, close } = fixture({ hash: '#/settings/models?new=1' })
  const doc = window.document
  const btn = name => [...doc.querySelectorAll('dialog button')].find(node => node.textContent === name)
  const input = title => [...doc.querySelectorAll('dialog label')].find(node => node.textContent.startsWith(title))?.querySelector('input')
  function choose(value) {
    const select = [...doc.querySelectorAll('dialog select')].find(node => [...node.options].some(option => option.value === value))
    assert.ok(select, 'independent connection chooser')
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  try {
    await until(() => input('模型 ID'), 'new model form did not open')
    choose('new')
    setInput(window, await until(() => input('提供商标识（'), 'independent provider field missing'), 'local-family')
    setInput(window, input('模型 ID'), 'one-model')
    setInput(window, input('上下文窗口'), '8192')
    setInput(window, input('最大 token'), '512')
    click(window, btn('提供商'))
    setInput(window, await until(() => input('API 类型'), 'connection settings missing'), 'openai-completions')
    setInput(window, input('端点 URL'), 'http://127.0.0.1:9090/v1')
    assert.equal(input('凭据引用').value, '')
    setInput(window, input('凭据引用'), 'OTHER_KEY')
    click(window, btn('仅保存'))
    await until(() => new URLSearchParams(window.location.hash.split('?')[1]).get('provider') === 'ivoraige-connection-fixture', 'new model must navigate with the returned identity')
    const mutation = () => calls.filter(call => call.method === 'PATCH' && call.path === '/settings/modelconfig').map(call => JSON.parse(call.body))
    assert.equal(mutation()[0].newConnection, true)
    assert.equal(mutation()[0].select, false)
    assert.equal(mutation()[0].provider, 'local-family')
    click(window, await until(() => btn('← 返回模型列表'), 'saved model detail missing'))
    click(window, await until(() => btn('添加模型'), 'model list missing'))
    await until(() => input('模型 ID'), 'add-model form missing')
    choose('existing:ivoraige-connection-fixture')
    await until(() => [...doc.querySelectorAll('dialog .form-grid p')].some(node => node.textContent.includes('127.0.0.1:9090')), 'chosen connection identity missing')
    setInput(window, input('模型 ID'), 'another-model')
    setInput(window, input('上下文窗口'), '8192')
    setInput(window, input('最大 token'), '512')
    click(window, await until(() => !btn('仅保存')?.disabled && btn('仅保存'), 'shared model was not ready to save'))
    const body = await until(() => mutation()[1], 'shared connection write missing')
    assert.equal(body.provider, 'ivoraige-connection-fixture')
    assert.equal(body.newConnection, undefined)
    assert.equal(body.credentialRef, 'OTHER_KEY')
    assert.equal(body.baseURL, 'http://127.0.0.1:9090/v1')
    await until(() => new URLSearchParams(window.location.hash.split('?')[1]).get('model') === 'another-model' && btn('← 返回模型列表'), 'shared model detail did not open')
  } finally { close() }
})

const independentConnection = 'ivoraige-connection-fixture'
const twoConnections = {
  ...modelSettings,
  routes: {
    [independentConnection]: { baseURL: 'https://one.example/v1?token=not-visible', api: 'openai-completions' },
    custom: { baseURL: 'https://two.example/v1', api: 'openai-completions' },
  },
  connections: [{ id: independentConnection, provider: 'custom', explicit: true }, { id: 'custom', provider: 'custom' }],
  credentials: { [independentConnection]: { exists: true } },
  savedModels: [{ provider: independentConnection, model: 'same/model' }, { provider: 'custom', model: 'different-model' }],
}

test('without trial capability saved services still support normal model actions', async () => {
  const app = fixture({ hash: '#/services', initialSettings: twoConnections,
    operations: [{ id: 'trialTranslation', available: false }] })
  try {
    const { document } = app.window
    await until(() => document.querySelectorAll('.saved-service').length === 2, 'no saved services')
    assert.equal(document.querySelector('.saved-service button[aria-expanded]'), null)
    assert.ok(document.querySelector('.saved-service button:enabled'))
    assert.deepEqual(writes(app.calls), [])
  } finally { app.close() }
})

test('service test shows a public sample first, pins the chosen connection and drops late responses', async () => {
  const replies = []
  const initialSettings = { ...twoConnections, selected: { provider: 'custom', model: 'same/model' },
    savedModels: twoConnections.savedModels.map(item => ({ ...item, model: 'same/model' })) }
  const app = fixture({ hash: '#/services', initialSettings, operations: [{ id: 'trialTranslation', available: true }],
    trialReply: options => new Promise(resolve => replies.push({ signal: options.signal, resolve })) })
  const { window, calls } = app
  const { document } = window
  const buttons = () => [...document.querySelectorAll('.saved-service button[aria-expanded]')]
  const panel = () => document.querySelector('.model-trial')
  const action = () => panel()?.querySelector('button')
  try {
    await until(() => buttons().length === 2, 'missing per-service test buttons')
    assert.match(buttons()[0].getAttribute('aria-label'), /one\.example/)
    assert.doesNotMatch(buttons()[0].getAttribute('aria-label'), /not-visible/)
    click(window, buttons()[0])
    const select = await until(() => panel()?.querySelector('select'), 'missing sample')
    assert.equal(select.getAttribute('aria-label'), '试译方向')
    assert.equal(panel().querySelector('.trial-source[lang="en"]').textContent, 'The sun rises in the east.')
    select.value = 'weather'
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => panel()?.querySelector('.trial-source[lang="zh-CN"]')?.textContent === '今天天气很好。', 'missing full sample')
    assert.deepEqual(writes(calls), [])
    const send = action()
    click(window, send)
    click(window, send)
    await until(() => replies.length, 'sample did not start')
    assert.equal(send.disabled, true)
    assert.equal(replies[0].signal.aborted, false)
    assert.equal(replies.length, 1)
    assert.deepEqual(JSON.parse(writes(calls)[0].body), { sampleId: 'weather', confirmed: true,
      modelRef: { connectionId: independentConnection, model: 'same/model' }, selectedRevision: 1, routesRevision: 1 })
    assert.equal(select.disabled, true)
    click(window, buttons()[1])
    await until(() => replies[0].signal.aborted && buttons()[1].getAttribute('aria-expanded') === 'true', 'old trial still active')
    replies[0].resolve({ ok: true, json: async () => ({ text: 'stale reply' }) })
    click(window, action())
    await until(() => replies.length === 2, 'second service was not called')
    assert.equal(JSON.parse(writes(calls)[1].body).modelRef.connectionId, 'custom')
    replies[1].resolve({ ok: true, json: async () => ({ text: '太阳从东边升起。' }) })
    await until(() => panel()?.querySelector('[lang="zh-CN"].trial-output')?.textContent === '太阳从东边升起。', 'missing output')
    assert.doesNotMatch(document.body.textContent, /stale reply/)
    assert.equal(writes(calls).length, 2)
    assert.ok(writes(calls).every(call => call.path === '/operations/trialTranslation'))
  } finally { app.close() }
})

test('failed trials are explicit, can be stopped, and stale settings require reloading', async () => {
  const replies = []
  const app = fixture({ hash: '#/models', initialSettings: twoConnections, languages: ['en'],
    operations: [{ id: 'trialTranslation', available: true }],
    trialReply: options => new Promise(resolve => replies.push({ signal: options.signal, resolve })) })
  const { window, calls } = app
  const panel = () => window.document.querySelector('.model-trial')
  const action = () => panel()?.querySelector('button')
  try {
    click(window, await until(() => window.document.querySelector('.saved-service button[aria-expanded]'), 'test missing'))
    await until(() => action()?.textContent === 'Send sample', 'not localized')
    click(window, action())
    const stop = await until(() => [...panel().querySelectorAll('button')].find(button => button.textContent === 'Stop waiting'), 'cannot stop')
    click(window, stop)
    await until(() => replies[0]?.signal.aborted && action()?.textContent === 'Send sample', 'not stopped')
    replies[0].resolve({ ok: true, json: async () => ({ text: 'ignore this reply' }) })
    click(window, action())
    await until(() => replies.length === 2, 'not sent after cancel')
    replies[1].resolve({ ok: false, json: async () => ({ error: { code: 'UPSTREAM_FAILURE', message: 'sensitive detail' } }) })
    await until(() => action()?.textContent === 'Retry', 'retry not offered')
    assert.doesNotMatch(panel().textContent, /sensitive detail|ignore this reply/)
    click(window, action())
    await until(() => replies.length === 3, 'explicit retry did not start')
    replies[2].resolve({ ok: false, json: async () => ({ error: { code: 'CONFLICT' } }) })
    await until(() => action()?.textContent === 'Reload settings', 'expected conflict')
    click(window, action())
    await until(() => calls.filter(c => c.path === '/settings/modelconfig').length === 2, 'settings not reloaded')
    assert.equal(writes(calls).length, 3)
  } finally { app.close() }
})

test('model sidebar and settings alias share one draft and preserve the unsaved workbench behind it', async () => {
  const app = fixture({ initialSettings: twoConnections })
  const { window, calls } = app
  try {
    const editor = await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench did not load')
    const document = window.document
    setInput(window, editor, 'Unsaved translation from this unit')
    await until(() => document.querySelector('.workspace-nav a[href="#/services"]'), 'service sidebar did not register')
    window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: '/models' }))
    await until(() => document.querySelector('dialog[open] .model-settings h2')?.textContent === '已保存的模型', 'manager list did not load')
    assert.equal(window.location.hash, '#/models')
    const model = [...document.querySelectorAll('.model-settings .saved-model')].find(node => node.querySelector('strong')?.textContent === 'same/model')
    click(window, model.querySelector('button'))
    const field = await until(() => document.querySelector('.model-settings input[placeholder="服务实际支持的模型 ID"]'), 'edit form did not load')
    assert.equal(field.value, 'same/model')
    setInput(window, field, 'edited-but-unsaved')
    const detail = window.location.hash
    assert.equal(detail, '#/models?provider=ivoraige-connection-fixture&model=same%2Fmodel')
    window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: detail.replace('/models', '/settings/models') }))
    await until(() => window.location.hash.startsWith('#/settings/models?'), 'alias transition did not finish')
    assert.equal(document.querySelector('.model-settings input[placeholder="服务实际支持的模型 ID"]'), field)
    assert.equal(field.value, 'edited-but-unsaved')
    assert.equal(document.querySelector('.settings-confirm'), null)
    window.history.back()
    await until(() => window.location.hash === detail && document.querySelector('[aria-label="关闭模型管理"]'), 'alias Back did not keep the object')
    assert.equal(field.value, 'edited-but-unsaved')
    click(window, document.querySelector('[aria-label="关闭模型管理"]'))
    const discard = await until(() => [...document.querySelectorAll('.settings-confirm button')].find(button => button.textContent === '放弃修改'), 'closing manager did not protect model draft')
    click(window, discard)
    await until(() => !document.querySelector('dialog[open]') && window.location.hash === '#/projects/fixture-project/documents/doc/review', 'origin not restored')
    assert.equal(document.querySelector('textarea[aria-label="译文编辑"]'), editor)
    assert.equal(editor.value, 'Unsaved translation from this unit')
    assert.deepEqual(writes(calls), [])
    assert.equal(calls.filter(call => call.path === '/settings/modelconfig').length, 1)
  } finally { app.close() }
})

test('connection list uses configured route identities, does not expose query strings or write, and links to the existing edit form', async () => {
  const app = fixture({ hash: '#/settings/models?tab=connections', initialSettings: twoConnections })
  const { window, calls } = app
  try {
    const list = await until(() => window.document.querySelectorAll('.model-settings .saved-model').length === 2 && window.document.querySelector('.model-settings'), 'connections list did not load')
    assert.equal(list.querySelector('h2').textContent, '提供商连接')
    assert.match(list.textContent, /one\.example\/v1/)
    assert.doesNotMatch(list.textContent, /not-visible/)
    assert.match(list.textContent, /凭据已配置/)
    assert.match(list.textContent, /凭据未配置/)
    const open = [...list.querySelectorAll('button')].find(button => button.textContent === 'same/model')
    click(window, open)
    await until(() => window.document.querySelector('.model-settings h2')?.textContent === '编辑 same/model', 'bound model did not open')
    assert.equal(window.location.hash, '#/settings/models?provider=ivoraige-connection-fixture&model=same%2Fmodel')
    assert.deepEqual(writes(calls), [])
  } finally { app.close() }
})

test('model manager does not advertise an entry when only the plugin catalog is available', async () => {
  const app = fixture({ hash: '#/models', settingsPages: [] })
  try {
    const { window, calls } = app
    await until(() => window.document.querySelector('.settings-resource-links a[href="#/plugins"]'), 'Plugin catalog link did not mount')
    assert.equal(window.document.querySelector('.workspace-nav a[href="#/services"]'), null)
    assert.match(window.document.querySelector('dialog[open]').textContent, /设置页面不可用/)
    assert.ok(!calls.some(call => call.path === '/settings/modelconfig'))
  } finally { app.close() }
})


const translationOps = ['importDocument', 'getSettings', 'getTranslationEntry', 'updateTranslationEntry',
  'getOrdinaryPreview', 'ordinaryPreview'].map(id => ({ id, available: true }))
const translationFeatures = [...capabilities.features, 'translation-run-overrides']
const selectedService = { provider: 'custom', model: 'same/model' }
const alternateService = { connectionId: independentConnection, model: 'same/model' }
const translationServiceFixtures = { ...twoConnections, selected: selectedService,
  savedModels: [...twoConnections.savedModels, selectedService] }

for (const view of ['', '?view=desktop-settings']) {
  test(`pending translation preferences block setting exits (${view ? 'desktop' : 'web'})`, async () => {
    const write = Promise.withResolvers()
    const app = fixture({ hash: `${view}#/settings/translation`, operations: translationOps,
      languages: ['en-US'], deferWrite: path => path === '/settings/translation-entry' && write.promise })
    const { window, calls } = app
    const navigate = () => window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: '/settings/appearance' }))
    try {
      const select = await until(() => window.document.querySelector('.translation-entry-preferences select:not([disabled])'),
        'translation preferences did not load')
      select.value = 'ja'
      select.dispatchEvent(new window.Event('change', { bubbles: true }))
      await until(() => select.disabled && writes(calls).length === 1, 'preference write did not start')
      assert.equal(mayUnload(window), false, 'the pending preference must block browser close')
      window.document.querySelector('button[aria-label="Close settings"]')?.click()
      navigate()
      await new Promise(setImmediate)
      assert.equal(window.location.hash, '#/settings/translation')
      assert.equal(window.document.querySelector('.settings-confirm'), null)
      write.resolve()
      await until(() => !select.disabled && mayUnload(window), 'completed preference still blocks closing')
      navigate()
      await until(() => window.location.hash === '#/settings/appearance', 'completed preference still blocks navigation')
    } finally { write.resolve(); app.close() }
  })
}

test('two queued service preference changes guard closing until the last response', async () => {
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const waiting = [first.promise, second.promise]
  const app = fixture({ hash: '#/translate', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures, deferWrite: path => path === '/settings/translation-entry' && waiting.shift() })
  const { window, calls } = app
  const key = ref => JSON.stringify([ref.connectionId ?? ref.provider, ref.model])
  try {
    const service = await until(() => {
      const select = window.document.querySelector('.ordinary-service select:not([disabled])')
      return select?.value === key(selectedService) && select
    }, 'initial service did not load')
    service.value = key(alternateService)
    service.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => service.value === key(alternateService) && writes(calls).length === 1, 'first service write did not start')
    service.value = key(selectedService)
    service.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => service.value === key(selectedService), 'second service selection did not render')
    assert.equal(writes(calls).length, 1, 'the second service write must wait for the first')
    assert.equal(mayUnload(window), false, 'pending service changes must block closing outside settings too')
    first.resolve()
    await until(() => writes(calls).length === 2, 'queued service write did not start')
    assert.equal(mayUnload(window), false, 'the first response must not release the last pending write')
    second.resolve()
    await until(() => mayUnload(window), 'both service writes settled but still block closing')
  } finally { first.resolve(); second.resolve(); app.close() }
})

test('current preview settings route opens the preview category without a separate model chooser', async () => {
  const app = fixture({ hash: '#/settings/translation/preview', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures })
  const { window, calls } = app
  const doc = window.document
  try {
    const dialog = await until(() => doc.querySelector('dialog[open] [aria-label="新文本即时预览"]'), 'preview settings did not open')
    assert.equal(dialog.querySelectorAll('select').length, 0)
    assert.ok(doc.querySelector('button.settings-subcategory[aria-current="page"]'))
    assert.equal(dialog.querySelectorAll('[role="switch"]').length, 1)
    assert.equal(doc.querySelector('dialog[open] .model-settings'), null)
    assert.equal([...doc.querySelectorAll('dialog button')].some(button => button.textContent === '配置预览模型'), false)
    assert.deepEqual(writes(calls), [])
  } finally { app.close() }
})

test('English translation settings localize the preview and fixed-service controls', async () => {
  const app = fixture({ hash: '#/settings/translation', languages: ['en-US'], operations: translationOps,
    features: translationFeatures, initialSettings: translationServiceFixtures,
    translationPreference: { mode: 'fixed', fixed: alternateService } })
  const { window, calls } = app
  const doc = window.document
  try {
    const panel = await until(() => {
      const node = doc.querySelector('.translation-service-preference')
      return node?.querySelectorAll('select').length === 2 && node
    }, 'fixed-service settings did not open')
    assert.equal(doc.documentElement.lang, 'en')
    assert.deepEqual([...panel.querySelectorAll('label')].map(label => label.textContent),
      ['When opening text translation', 'Fixed service'])
    const preview = [...doc.querySelectorAll('.settings-category-navigation button')].find(button => button.textContent === 'Preview')
    click(window, preview)
    const section = await until(() => doc.querySelector('[aria-label="Live preview for new text"]')?.textContent.includes('Charges may apply')
      && doc.querySelector('[aria-label="Live preview for new text"]'), 'English preview did not describe its destination')
    assert.match(section.textContent, /Only for new text/)
    assert.match(section.textContent, /same\/model/)
    assert.deepEqual(writes(calls), [])
  } finally { app.close() }
})

test('fixed entry service saves exact connection, preserves current editor then uses the fixed service on re-entry', async () => {
  const app = fixture({ hash: '#/translate', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures })
  const { window, calls } = app
  const doc = window.document
  const choose = (select, value) => {
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  const key = ref => JSON.stringify([ref.connectionId ?? ref.provider, ref.model])
  try {
    const source = await until(() => doc.querySelector('#ordinary-source'), 'ordinary source was not mounted')
    const result = doc.querySelector('#ordinary-result')
    setInput(window, source, 'Unsaved source')
    setInput(window, result, '未保存的译文')
    const service = await until(() => doc.querySelector('.ordinary-service select')?.value === key(selectedService) &&
      doc.querySelector('.ordinary-service select'), 'default service was not selected')
    click(window, doc.querySelector('.ordinary-translation a[href="#/settings/translation/preview"]'))
    await until(() => doc.querySelector('dialog[open] [aria-label="当前文本即时预览"]')?.textContent.includes('same/model'),
      'preview did not read the active translation model')
    const textSettings = [...doc.querySelectorAll('.settings-category-navigation button')]
      .find(button => button.textContent === '文本翻译')
    click(window, textSettings)
    const prefs = await until(() => doc.querySelector('dialog[open] .translation-service-preference'), 'entry preferences not mounted')
    const preference = await until(() => {
      const select = prefs.querySelector('select')
      return !select.disabled && select
    }, 'service preference selector did not load')
    assert.equal(preference.value, 'remember')
    assert.equal(prefs.querySelectorAll('select').length, 1)
    choose(preference, 'fixed')
    const fixed = await until(() => [...prefs.querySelectorAll('select')][1] || null, 'fixed service row not revealed')
    await until(() => !fixed.disabled, 'fixed service row is waiting on save')
    choose(fixed, key(alternateService))
    await until(() => writes(calls).length === 2, 'fixed service was not saved')
    assert.equal(service.value, key(selectedService))
    assert.deepEqual(writes(calls).map(call => [call.method, call.path, JSON.parse(call.body)]), [
      ['PATCH', '/settings/translation-entry', { mode: 'fixed' }],
      ['PATCH', '/settings/translation-entry', { fixed: alternateService }],
    ])
    click(window, doc.querySelector('button[aria-label="关闭设置"]'))
    await until(() => window.location.hash === '#/translate' && !doc.querySelector('dialog[open]'), 'did not return to ordinary page')
    assert.equal(doc.querySelector('#ordinary-source'), source)
    assert.equal(doc.querySelector('#ordinary-result'), result)
    assert.equal(source.value, 'Unsaved source')
    assert.equal(result.value, '未保存的译文')
    window.location.hash = '#/'
    await until(() => !doc.querySelector('.ordinary-translation'), 'ordinary page did not unmount')
    window.location.hash = '#/translate'
    await until(() => doc.querySelector('.ordinary-service select')?.value === key(alternateService),
      'fixed selection did not take effect on re-entry')
  } finally { app.close() }
})

test('default translation languages save as a pair without mutating an open editor', async () => {
  const app = fixture({ hash: '#/translate', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures,
    translationPreference: { languages: { source: 'ja', target: 'en' } } })
  const { window, calls } = app
  const doc = window.document
  const editorPair = () => [...doc.querySelectorAll('.ordinary-language-pair select')].map(select => select.value)
  const serializedPair = () => editorPair().join()
  const pref = label => [...doc.querySelectorAll('.translation-entry-preferences label')]
    .find(node => node.textContent === label)?.control
  try {
    await until(() => serializedPair() === 'ja,en', 'editor did not use the entered default languages')
    const input = doc.querySelector('#ordinary-source')
    setInput(window, input, '未保存的原文')
    click(window, doc.querySelector('.sidebar a[href="#/settings"]'))
    const category = await until(() => [...doc.querySelectorAll('.settings-category-navigation button')]
      .find(node => node.textContent === '文本翻译'), 'text translation settings category missing')
    click(window, category)
    const from = await until(() => pref('默认原文语言'), 'language settings did not mount')
    const to = pref('默认目标语言')
    assert.equal(from.closest('.setting-row').querySelectorAll('select').length, 1)
    assert.deepEqual([from.value, to.value], ['ja', 'en'])
    from.value = 'en'
    from.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => to.value === 'ja', 'selecting the counterpart did not reverse the pair')
    assert.deepEqual(writes(calls).map(call => [call.path, JSON.parse(call.body)]),
      [['/settings/translation-entry', { languages: { source: 'en', target: 'ja' } }]])
    click(window, doc.querySelector('button[aria-label="关闭设置"]'))
    await until(() => !doc.querySelector('dialog[open]'), 'did not return to current text')
    assert.equal(input.value, '未保存的原文')
    assert.deepEqual(editorPair(), ['ja', 'en'])
    window.location.hash = '#/'
    await until(() => !doc.querySelector('.ordinary-translation'), 'ordinary page did not unmount')
    window.location.hash = '#/translate'
    await until(() => serializedPair() === 'en,ja', 'new visit did not use the saved default')
    assert.equal(writes(calls).length, 1)
  } finally { app.close() }
})

test('a resumed text keeps its languages until the user starts a new text', async () => {
  const app = fixture({ hash: '#/translate', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures,
    translationPreference: { languages: { source: 'ja', target: 'ko' } },
    ordinarySession: { docId: 'doc', sourceLang: 'en', targetLang: 'zh-CN' } })
  const { window, calls } = app
  const doc = window.document
  const editorPair = () => [...doc.querySelectorAll('.ordinary-language-pair select')].map(select => select.value)
  try {
    await until(() => doc.querySelector('#ordinary-source')?.value === 'Source text', 'saved text did not load')
    await until(() => calls.some(({ path }) => path === '/settings/translation-entry'), 'did not read the owner setting')
    assert.deepEqual(editorPair(), ['en', 'zh-CN'])
    const fresh = [...doc.querySelectorAll('.ordinary-translation button')].find(button => button.textContent === '新建文本')
    click(window, fresh)
    await until(() => editorPair().join() === 'ja,ko', 'new text did not use default languages')
    assert.equal(doc.querySelector('#ordinary-source').value, '')
    assert.deepEqual(writes(calls), [])
  } finally { app.close() }
})

test('independent Settings can update language defaults without model override capability', async () => {
  const app = fixture({ hash: '?view=desktop-settings#/settings/translation', operations: translationOps,
    translationPreference: { languages: { source: 'en', target: 'zh-CN' } } })
  const { window, calls } = app
  const doc = window.document
  try {
    const to = await until(() => [...doc.querySelectorAll('.translation-entry-preferences label')]
      .find(node => node.textContent === '默认目标语言')?.control, 'standalone default language did not render')
    await until(() => !to.disabled, 'default language was not loaded')
    assert.equal(doc.querySelector('.translation-service-preference'), null)
    to.value = 'de'
    to.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => writes(calls).length === 1, 'standalone change did not persist')
    assert.deepEqual(JSON.parse(writes(calls)[0].body), { languages: { source: 'en', target: 'de' } })
  } finally { app.close() }
})

test('independent desktop Settings may arm preview for a fresh text without opening an editor', async () => {
  const app = fixture({ hash: '?view=desktop-settings#/settings/translation',
    operations: translationOps, features: translationFeatures, initialSettings: translationServiceFixtures,
    translationPreference: { mode: 'fixed', fixed: alternateService } })
  const { window, calls } = app
  try {
    const panel = await until(() => window.document.querySelector('.standalone-settings .translation-service-preference'), 'standalone translation preferences did not load')
    const fixed = await until(() => {
      const select = [...panel.querySelectorAll('select')][1]
      return select && !select.disabled && select
    }, 'fixed preference was not loaded')
    assert.equal(panel.querySelectorAll('select')[0].value, 'fixed')
    assert.equal(fixed.value, JSON.stringify([alternateService.connectionId, alternateService.model]))
    assert.equal(window.document.querySelector('.ordinary-translation'), null)
    const previewLink = [...window.document.querySelectorAll('.settings-category-navigation button')]
      .find(node => node.textContent === '预览')
    click(window, previewLink)
    const preview = await until(() => {
      const button = window.document.querySelector('.standalone-settings [role="switch"]')
      return button && !button.disabled && button
    }, 'standalone default preview switch is unavailable')
    assert.equal(preview.getAttribute('aria-checked'), 'false')
    click(window, preview)
    await until(() => preview.getAttribute('aria-checked') === 'true', 'could not enable for a fresh text')
    assert.deepEqual(writes(calls), [])
  } finally { app.close() }
})

test('main left Settings arms the exact service for new text but does not send while in settings', async () => {
  const app = fixture({ hash: '#/', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures,
    translationPreference: { mode: 'fixed', fixed: alternateService, languages: { source: 'ja', target: 'en' } } })
  const { window, calls } = app
  const doc = window.document
  const postPreview = () => writes(calls).filter(call => call.path === '/ordinary/preview')
  try {
    click(window, await until(() => doc.querySelector('.sidebar a[href="#/settings"]'), 'left Settings entry missing'))
    const item = await until(() => [...doc.querySelectorAll('.settings-category-navigation button')]
      .find(node => node.textContent === '预览'), 'preview settings navigation missing')
    click(window, item)
    const control = await until(() => {
      const button = doc.querySelector('[aria-label="新文本即时预览"] [role="switch"]')
      return button && !button.disabled && button
    }, 'preview settings switch not available')
    const query = calls.find(call => call.path.startsWith('/ordinary/preview?'))
    assert.equal(new URL(query.path, 'http://localhost').searchParams.get('connectionId'), alternateService.connectionId)
    assert.match(doc.querySelector('[aria-label="新文本即时预览"]').textContent, /http:\/\/127\.0\.0\.1:8042/)
    click(window, control)
    await until(() => control.getAttribute('aria-checked') === 'true', 'preview should be enabled')
    assert.deepEqual(postPreview(), [])
    click(window, doc.querySelector('button[aria-label="关闭设置"]'))
    await until(() => !doc.querySelector('dialog[open]'), 'could not return to home')
    click(window, doc.querySelector('.workspace-nav a[href="#/translate"]'))
    const source = await until(() => doc.querySelector('#ordinary-source'), 'new editor missing')
    assert.deepEqual(postPreview(), [])
    setInput(window, source, 'Only after explicit consent')
    const call = await until(() => postPreview()[0], 'did not preview in the matching fresh text')
    assert.deepEqual(JSON.parse(call.body), { revision: '1', confirmed: true, sourceText: 'Only after explicit consent',
      sourceLang: 'ja', targetLang: 'en', modelRef: alternateService })
    const [sourceLang] = doc.querySelectorAll('.ordinary-language-pair select')
    sourceLang.value = 'ko'
    sourceLang.dispatchEvent(new window.Event('change', { bubbles: true }))
    setInput(window, source, 'Different language')
    await new Promise(resolve => setTimeout(resolve, 725))
    assert.equal(postPreview().length, 1)
  } finally { app.close() }
})

test('accepting one fresh preview pauses that text without revoking the next text', async () => {
  const languages = { source: 'ja', target: 'en' }
  const policy = JSON.stringify([alternateService.connectionId, alternateService.model,
    'http://127.0.0.1:8042/v1', '1', languages.source, languages.target])
  const app = fixture({ hash: '#/translate', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures, languages: ['en'],
    translationPreference: { mode: 'fixed', fixed: alternateService, languages },
    entryPreviewGrant: { generation: 'test-generation', id: 'existing', policy } })
  const { window, calls } = app
  const doc = window.document
  const posts = () => writes(calls).filter(call => call.path === '/ordinary/preview')
  const nav = path => doc.querySelector(`.workspace-nav a[href="#${path}"]`)
  const leave = async () => {
    click(window, nav('/'))
    await until(() => !doc.querySelector('#ordinary-source'), 'editor did not close')
  }
  const open = async () => {
    click(window, nav('/translate'))
    return until(() => doc.querySelector('#ordinary-source:not([disabled])'), 'fresh editor did not open')
  }
  const type = (editor, text) => setInput(window, editor, text)
  const accept = async () => click(window, await until(() => [...doc.querySelectorAll('.ordinary-preview button')]
    .find(button => button.textContent === 'Accept preview'), 'preview was not rendered'))
  try {
    const first = await until(() => doc.querySelector('#ordinary-source:not([disabled])'), 'editor did not open')
    type(first, 'First draft')
    await accept()
    assert.equal(doc.querySelector('#ordinary-result').value, '预览译文')
    type(first, 'More first draft')
    await new Promise(resolve => setTimeout(resolve, 725))
    assert.deepEqual(posts().map(call => JSON.parse(call.body).sourceText), ['First draft'])

    await leave()
    const second = await open()
    type(second, 'Second draft')
    await accept()
    assert.deepEqual(posts().map(call => JSON.parse(call.body).sourceText), ['First draft', 'Second draft'])
    assert.equal(doc.querySelector('#ordinary-result').value, '预览译文')

    click(window, doc.querySelector('.sidebar a[href="#/settings"]'))
    click(window, await until(() => [...doc.querySelectorAll('.settings-category-navigation button')]
      .find(button => button.textContent === 'Preview'), 'preview settings missing'))
    const control = await until(() => doc.querySelector('[aria-label="Live preview for this text"] [role="switch"]'),
      'editor preview switch missing')
    assert.equal(control.getAttribute('aria-checked'), 'true', 'session consent remains on while this text is paused')
    click(window, control)
    await until(() => control.getAttribute('aria-checked') === 'false', 'session permission was not revoked')
    click(window, doc.querySelector('button[aria-label="Close settings"]'))
    await until(() => !doc.querySelector('dialog[open]'), 'settings did not close')
    await leave()
    type(await open(), 'Third draft after revocation')
    await new Promise(resolve => setTimeout(resolve, 725))
    assert.equal(posts().length, 2)
  } finally { app.close() }
})

test('after Translate the editor Settings can revoke new-text preview before New text', async () => {
  const languages = { source: 'ja', target: 'en' }
  const policy = JSON.stringify([alternateService.connectionId, alternateService.model,
    'http://127.0.0.1:8042/v1', '1', languages.source, languages.target])
  const app = fixture({ hash: '#/translate', operations: [...translationOps, { id: 'translate', available: true }],
    features: translationFeatures, initialSettings: translationServiceFixtures, languages: ['en'],
    translationPreference: { mode: 'fixed', fixed: alternateService, languages },
    entryPreviewGrant: { generation: 'test-generation', id: 'existing', policy }, completeTranslation: true })
  const { window, calls } = app
  const doc = window.document
  const posts = () => writes(calls).filter(call => call.path === '/ordinary/preview')
  const btn = name => [...doc.querySelectorAll('.ordinary-translation button')]
    .find(button => button.textContent === name && !button.disabled)
  try {
    const source = await until(() => doc.querySelector('#ordinary-source:not([disabled])'), 'editor did not open')
    setInput(window, source, 'First draft before Translate')
    await until(() => posts()[0], 'first preview did not send')
    click(window, await until(() => btn('Translate'), 'Translate is not available'))
    await until(() => btn('New text') && writes(calls).some(call => call.path === '/documents/doc/translate'),
      'the translated text did not become a saved session')

    click(window, doc.querySelector('.ordinary-service a[href="#/settings/translation/preview"]'))
    const control = await until(() => doc.querySelector('[aria-label="Live preview for this text"] [role="switch"]'),
      'editor preview settings did not open')
    assert.equal(control.getAttribute('aria-checked'), 'true', 'permission survives Translate even though this text is paused')
    assert.equal(control.disabled, false)
    assert.match(doc.querySelector('[aria-label="Live preview for this text"]').textContent, /Permission still applies to matching new texts/)
    click(window, control)
    await until(() => control.getAttribute('aria-checked') === 'false', 'permission was not revoked')
    assert.equal(window.localStorage.getItem('ivoraige.entry-preview.test-domain'), null)
    click(window, doc.querySelector('button[aria-label="Close settings"]'))
    await until(() => !doc.querySelector('dialog[open]'), 'settings did not close')
    click(window, btn('New text'))
    const fresh = await until(() => {
      const input = doc.querySelector('#ordinary-source:not([disabled])')
      return input?.value === '' && input
    }, 'New text did not clear the previous session')
    setInput(window, fresh, 'Do not send after turning it off')
    await new Promise(resolve => setTimeout(resolve, 725))
    assert.deepEqual(posts().map(call => JSON.parse(call.body).sourceText), ['First draft before Translate'])
  } finally { app.close() }
})

test('armed default preview does not send restored text, and previous-owner consent does not arm new text', async () => {
  const language = { source: 'ja', target: 'en' }
  const template = { hash: '#/translate', operations: translationOps, features: translationFeatures,
    initialSettings: translationServiceFixtures,
    translationPreference: { mode: 'fixed', fixed: alternateService, languages: language },
  }
  const policy = JSON.stringify([alternateService.connectionId, alternateService.model,
    'http://127.0.0.1:8042/v1', '1', language.source, language.target])
  const restored = fixture({ ...template,
    ordinarySession: { docId: 'doc', sourceLang: language.source, targetLang: language.target },
    entryPreviewGrant: { generation: 'test-generation', id: 'existing', policy } })
  const restarted = fixture({ ...template,
    entryPreviewGrant: { generation: 'previous-generation', id: 'previous', policy } })
  try {
    await until(() => restored.window.document.querySelector('#ordinary-source')?.value === 'Source text',
      'source did not restore')
    const input = await until(() => restarted.window.document.querySelector('#ordinary-source'), 'new text did not mount')
    setInput(restarted.window, input, 'Fresh text')
    await new Promise(resolve => setTimeout(resolve, 725))
    for (const { calls } of [restored, restarted]) {
      assert.ok(calls.some(call => call.path.startsWith('/ordinary/preview?')))
      assert.equal(writes(calls).filter(call => call.path === '/ordinary/preview').length, 0)
    }
    const doc = restored.window.document
    click(restored.window, [...doc.querySelectorAll('.ordinary-translation button')]
      .find(button => button.textContent === '新建文本'))
    const freshInput = await until(() => doc.querySelector('#ordinary-source')?.value === '' &&
      doc.querySelector('#ordinary-source'), 'new text did not clear the restored text')
    setInput(restored.window, freshInput, 'New text after restore')
    const call = await until(() => writes(restored.calls).find(call => call.path === '/ordinary/preview'),
      'pre-armed preview did not resume for an explicitly new text')
    assert.deepEqual(JSON.parse(call.body), { revision: '1', confirmed: true, sourceText: 'New text after restore',
      sourceLang: 'ja', targetLang: 'en', modelRef: alternateService })
  } finally { restored.close(); restarted.close() }
})

test('a temporary preview metadata error keeps an existing grant visible and revocable', async () => {
  const languages = { source: 'ja', target: 'en' }
  const policy = JSON.stringify([alternateService.connectionId, alternateService.model,
    'http://127.0.0.1:8042/v1', '1', languages.source, languages.target])
  const app = fixture({ hash: '#/settings/translation/preview', operations: translationOps,
    features: translationFeatures, initialSettings: translationServiceFixtures, languages: ['en'],
    translationPreference: { mode: 'fixed', fixed: alternateService, languages }, previewReadFails: 1,
    entryPreviewGrant: { generation: 'test-generation', id: 'existing', policy } })
  const { window, calls } = app
  const doc = window.document
  try {
    await until(() => doc.body.textContent.includes('temporary preview read failure'), 'preview read did not fail')
    const section = doc.querySelector('[aria-label="Live preview for new text"]')
    const control = section.querySelector('[role="switch"]')
    assert.match(section.textContent, /cannot verify/i)
    assert.equal(control.getAttribute('aria-checked'), 'true')
    assert.equal(control.disabled, false)
    click(window, control)
    await until(() => control.getAttribute('aria-checked') === 'false', 'preview grant was not revoked')
    assert.equal(control.disabled, true, 'cannot grant consent without live route details')
    click(window, doc.querySelector('button[aria-label="Close settings"]'))
    await until(() => !doc.querySelector('dialog[open]'), 'could not return to home')
    click(window, doc.querySelector('.workspace-nav a[href="#/translate"]'))
    const input = await until(() => doc.querySelector('#ordinary-source'), 'new editor is missing')
    setInput(window, input, 'No preview after revocation')
    await new Promise(resolve => setTimeout(resolve, 725))
    assert.equal(writes(calls).filter(call => call.path === '/ordinary/preview').length, 0)
  } finally { app.close() }
})

test('shared connection edit puts impact before mutation, and a formal reference blocks removal', async () => {
  const app = fixture({ hash: '#/settings/models?tab=connections',
    initialSettings: { ...modelSettings, selected: { provider: 'local', model: 'alpha' },
      routes: { local: { baseURL: 'http://127.0.0.1:9000/v1', api: 'openai-completions' } },
      connections: [{ id: 'local', provider: 'local', explicit: false }],
      savedModels: [{ provider: 'local', model: 'alpha' }, { provider: 'local', model: 'beta' }] } })
  const { window, calls } = app
  const btn = label => [...window.document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
  const panel = () => window.document.querySelector('[aria-label="连接引用影响"]')
  try {
    click(window, await until(() => btn('核对移除连接'), 'connection was not loaded'))
    await until(panel, 'connection effect did not render')
    assert.match(panel().textContent, /alpha.*beta/)
    assert.match(panel().textContent, /task.sample/)
    assert.equal(btn('确认移除').disabled, true)
    assert.equal(writes(calls).some(call => call.path.endsWith('/remove')), false)
    click(window, btn('取消确认'))
    click(window, btn('编辑连接'))
    const endpoint = await until(() => [...window.document.querySelectorAll('label')]
      .find(label => label.textContent.includes('端点 URL'))?.querySelector('input'), 'connection editor was not opened')
    setInput(window, endpoint, 'http://127.0.0.1:8000/v1')
    click(window, await until(() => !btn('核对并保存连接')?.disabled && btn('核对并保存连接'), 'edit was not ready'))
    await until(() => btn('确认影响并保存连接'), 'change effect did not render')
    assert.equal(writes(calls).some(call => call.path.endsWith('/connection')), false)
    click(window, btn('确认影响并保存连接'))
    await until(() => writes(calls).find(call => call.path.endsWith('/connection')), 'connection save did not run')
    const edit = writes(calls).find(call => call.path.endsWith('/connection'))
    assert.deepEqual(JSON.parse(edit.body), { connectionId: 'local', routesRevision: 1, selectedRevision: 1,
      baseURL: 'http://127.0.0.1:8000/v1', allowCredentialDestinationChange: true })
    assert.equal(writes(calls).some(call => call.path.includes('/translate')), false)
  } finally { app.close() }
})


test('discarding a reviewed draft also discards its pending connection confirmation', async () => {
  const app = fixture({ hash: '#/settings/models?new=1', initialSettings: twoConnections })
  const { window, calls } = app
  const btn = label => [...window.document.querySelectorAll('dialog button')].find(item => item.textContent.trim() === label)
  const field = label => [...window.document.querySelectorAll('.model-settings label')]
    .find(node => node.firstChild?.textContent?.trim().startsWith(label))
  const choose = (select, value) => {
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  try {
    const picker = await until(() => field('连接')?.querySelector('select'), 'connection picker missing')
    choose(picker, 'existing:custom')
    const model = await until(() => field('模型 ID')?.querySelector('input'), 'model input missing')
    setInput(window, model, 'reviewed-model')
    click(window, btn('提供商'))
    const url = await until(() => field('端点 URL')?.querySelector('input'), 'endpoint input missing')
    setInput(window, url, 'http://127.0.0.1:8765/v1')
    click(window, await until(() => !btn('仅保存')?.disabled && btn('仅保存'), 'save not enabled'))
    await until(() => btn('确认影响并保存'), 'impact panel was not shown')
    click(window, [...window.document.querySelectorAll('.model-settings .tabs button')].find(item => item.textContent === '模型'))
    choose(await until(() => field('连接')?.querySelector('select'), 'connection picker did not return'), 'existing:' + independentConnection)
    click(window, await until(() => btn('放弃修改'), 'draft discard was not requested'))
    await until(() => field('模型 ID')?.querySelector('input').value === '', 'new connection draft was not selected')
    assert.equal(btn('确认影响并保存'), undefined)
    assert.equal(writes(calls).some(call => call.method === 'PATCH'), false)
  } finally { app.close() }
})

test('OpenAI model creation shows inherited capacities and supported efforts before saving', async () => {
  const app = fixture({ hash: '#/settings/models?new=1', initialSettings: { ...modelSettings, presets: modelPresets } })
  const { window, calls } = app
  const doc = window.document
  const field = label => [...doc.querySelectorAll('label')].find(item => item.textContent.startsWith(label))?.querySelector('input')
  try {
    const picker = await until(() => doc.querySelector('.preset-picker option[value="openai"]')?.parentElement, 'provider presets loaded')
    picker.value = 'openai'
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => field('模型 ID')?.value === 'gpt-6.2-sol', 'new OpenAI preset selected')
    assert.ok(doc.querySelector('#model-suggestions option[value="gpt-6.2-astra"]'))
    setInput(window, field('模型 ID'), 'gpt-6.2-astra')
    assert.equal(field('上下文窗口').value, '')
    assert.match(field('上下文窗口').placeholder, /272000/)
    assert.match(field('最大 token').placeholder, /128000/)
    click(window, [...doc.querySelectorAll('.model-settings .tabs button')].find(item => item.textContent === '提供商'))
    const levels = await until(() => doc.querySelector('#catalog-reasoning-levels'), 'reasoning levels for the selected model')
    assert.deepEqual([...levels.options].map(item => item.value), ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(writes(calls).length, 0)
  } finally { app.close() }
})

test('model creation recognizes first catalog route override and shows credential destination before saving', async () => {
  const app = fixture({ hash: '#/settings/models?new=1',
    initialSettings: { ...modelSettings, presets: [{ id: 'deepseek', label: 'DeepSeek',
      defaults: { provider: 'deepseek', model: 'catalog-test', timeoutMs: 120_000 },
      models: [{ id: 'catalog-test', name: 'Catalog Test', baseURL: 'https://catalog.example/v1' }] }] } })
  const { window, calls } = app
  const btn = label => [...window.document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
  const panel = () => window.document.querySelector('[aria-label="连接引用影响"]')
  try {
    const preset = await until(() => [...window.document.querySelectorAll('select')]
      .find(select => [...select.options].some(option => option.value === 'deepseek')), 'preset was not loaded')
    preset.value = 'deepseek'
    preset.dispatchEvent(new window.Event('change', { bubbles: true }))
    click(window, await until(() => btn('提供商'), 'provider tab is missing'))
    const endpoint = await until(() => [...window.document.querySelectorAll('label')]
      .find(label => label.textContent.includes('端点 URL'))?.querySelector('input'), 'endpoint field is missing')
    setInput(window, endpoint, 'https://override.example/v1?secret=never-shown')
    click(window, await until(() => !btn('仅保存')?.disabled && btn('仅保存'), 'save did not become ready'))
    await until(panel, 'first catalog redirect impact was not shown')
    assert.match(panel().textContent, /https:\/\/override\.example/)
    assert.doesNotMatch(panel().textContent, /never-shown/)
    assert.equal(writes(calls).some(call => call.method === 'PATCH'), false)
    click(window, btn('确认影响并保存'))
    const saved = await until(() => writes(calls).find(call => call.method === 'PATCH'), 'confirmed save did not run')
    assert.equal(JSON.parse(saved.body).allowCredentialDestinationChange, true)
    await until(() => window.location.hash.includes('provider=deepseek&model=catalog-test'), 'confirmed save did not settle')
  } finally { app.close() }
})


test('service sidebar opens a full workspace page, not the settings dialog', async () => {
  const app = fixture({ initialSettings: twoConnections })
  const { window, calls } = app
  try {
    const entry = await until(() => window.document.querySelector('.sidebar a[href="#/services"]'), 'service entry missing')
    assert.equal(entry.getAttribute('aria-label'), '服务')
    click(window, entry)
    const surface = await until(() => window.document.querySelector('.content-scroll main.service-page'), 'service surface missing')
    assert.equal(window.location.hash, '#/services')
    assert.equal(window.document.querySelector('dialog[open]'), null)
    assert.equal(entry.getAttribute('aria-current'), 'page')
    const connections = await until(() => [...surface.querySelectorAll('nav button')]
      .find(button => button.textContent === '提供商连接'), 'connection tab missing')
    click(window, connections)
    await until(() => window.location.hash === '#/services?tab=connections', 'connection tab did not stay in services')
    assert.deepEqual(writes(calls), [])
  } finally { app.close() }
})


test('installed update settings let users download again without triggering installation', async () => {
  const write = Promise.withResolvers()
  const updateStatus = { available: true, phase: 'ready', scope: 'user', version: '0.1.1', remind: true }
  const app = fixture({ hash: '#/settings/interfaces', updateStatus, deferWrite: () => write.promise })
  const { window, calls } = app
  try {
    const section = await until(() => window.document.querySelector('section[aria-label="应用更新"]'), 'update settings')
    const [install, retry] = section.querySelectorAll('.update-notice button')
    assert.match(install.textContent, /现在更新.*0\.1\.1/)
    assert.equal(retry.textContent, '重新下载更新')
    assert.equal(window.document.body.textContent.split('重新下载更新').length, 2)
    click(window, retry)
    await until(() => retry.disabled && install.disabled && writes(calls).length, 'pending download')
    write.resolve()
    await until(() => !retry.disabled && !install.disabled, 'download finished')
    assert.deepEqual(writes(calls).map(call => [call.path, JSON.parse(call.body)]),
      [['/desktop-updates', { action: 'download' }]])
  } finally { write.resolve(); app.close() }
})

test('interface settings reports the actual loopback MCP status and only changes it on an explicit action', async () => {
  const write = Promise.withResolvers()
  const app = fixture({ hash: '#/settings/interfaces', deferWrite: path => path === '/entries/mcp' && write.promise })
  const { window, calls } = app
  const navigate = () => window.dispatchEvent(new window.CustomEvent('ivoraige:navigate', { detail: '/settings/appearance' }))
  try {
    const page = await until(() => window.document.querySelector('section[aria-label="本机接口"]'), 'interface settings did not mount')
    const button = await until(() => page.querySelector('[role="switch"]'), 'MCP control not available')
    assert.equal(button.labels[0].textContent, 'MCP HTTP 接口')
    assert.equal(button.getAttribute('aria-checked'), 'false')
    assert.deepEqual(writes(calls), [])
    click(window, button)
    await until(() => button.disabled && writes(calls).length === 1, 'MCP write did not start')
    assert.equal(mayUnload(window), false, 'the pending MCP switch must block browser close')
    navigate()
    await new Promise(setImmediate)
    assert.equal(window.location.hash, '#/settings/interfaces')
    assert.equal(window.document.querySelector('.settings-confirm'), null)
    write.resolve()
    await until(() => page.querySelector('input[readonly]')?.value === 'http://localhost/mcp', 'enabled address did not render')
    assert.equal(button.getAttribute('aria-checked'), 'true')
    assert.deepEqual(writes(calls).map(call => [call.path, JSON.parse(call.body)]), [['/entries/mcp', { enabled: true }]])
    await until(() => mayUnload(window), 'completed MCP write still blocks closing')
    navigate()
    await until(() => window.location.hash === '#/settings/appearance', 'completed MCP write still blocks navigation')
  } finally { write.resolve(); app.close() }
})

test('locale negotiation, missing messages and legacy plugin labels have readable fallbacks', async t => {
  const { window } = new JSDOM('<html></html>', { runScripts: 'outside-only' })
  t.after(() => window.close())
  window.eval(windowBundle)
  const { workbenchLocale } = window.SettingsWindowTest
  const chinese = workbenchLocale(null, ['ja-JP', 'zh-Hans-CN'])
  const english = workbenchLocale('unregistered', ['ja-JP'])
  assert.equal(chinese.lang, 'zh-CN')
  assert.equal(english.lang, 'en')
  assert.equal(chinese.t('Retry'), '重试')
  assert.equal(chinese.t('Open attachment {n}', { n: 2 }), 'Open attachment 2')
  assert.equal(chinese.t('toString'), 'toString')
  assert.equal(chinese.errorMessage({ code: 'CONFLICT', message: 'revision 2' }), '修改冲突 — revision 2')
  assert.equal(english.errorMessage({ code: 'PLUGIN_ERROR', message: 'Custom diagnostic' }), 'Custom diagnostic')
  const pages = [{ id: 'notes', label: 'Notes plugin', labels: { en: 'Study notes', zh: '笔记' } },
    { id: 'legacy', label: 'My plugin' }, { id: 'missing', label: 'Read me', labels: { en: 'Read me', zh: '' } }]
  const labels = locale => settingsNavigationItems(pages, {}, locale.t, locale.label).map(row => row.label)
  assert.deepEqual(labels(chinese), ['笔记', 'My plugin', 'Read me'])
  assert.deepEqual(labels(english), ['Study notes', 'My plugin', 'Read me'])
  assert.equal(chinese.label({ 'zh-CN': '简中名称', zh: '通用名称' }, 'Notes'), '简中名称')
})

test('workbench selects one startup view and refreshes available tray actions on focus', async () => {
  const desktopPreferences = { desktop: true, web: true, startup: 'desktop', autoHost: true, login: false,
    hide: false, minimize: false, desktopOnly: false, startMinimized: false }
  const app = fixture({ hash: '#/settings/general', desktopPreferences,
    settingsPages: [{ id: 'general', label: '常规', order: 1 }, ...capabilities.settingsPages] })
  const { window, calls } = app
  try {
    const page = await until(() => window.document.querySelector('.settings-preference-page'), 'general settings')
    const select = await until(() => page.querySelector('select[data-preference="startup"]:not(:disabled)'), 'startup views')
    assert.deepEqual([...select.options].map(item => item.value), ['desktop', 'web', 'tray'])
    assert.equal(select.value, 'desktop')
    assert.doesNotMatch(page.textContent, /随托盘启动后台/)
    select.value = 'tray'
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => page.textContent.includes('随托盘启动后台') && !select.disabled, 'host preference')
    assert.deepEqual(writes(calls).map(call => JSON.parse(call.body)), [{ startup: 'tray' }])
    const autoHost = page.querySelector('[data-preference="autoHost"]')
    assert.equal(autoHost.getAttribute('aria-checked'), 'true')
    click(window, autoHost)
    await until(() => autoHost.getAttribute('aria-checked') === 'false' && !select.disabled, 'host setting did not save')
    assert.deepEqual(JSON.parse(writes(calls)[1].body), { autoHost: false })
    Object.assign(desktopPreferences, { desktop: false, startup: 'web' })
    window.dispatchEvent(new window.Event('focus'))
    await until(() => select.value === 'web', 'external preference changed')
    assert.doesNotMatch(page.textContent, /隐藏到托盘|随托盘启动后台/)
    assert.equal(writes(calls).length, 2)
  } finally { app.close() }
})
