import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'
import { createSettingsRuntime } from '../dist/settings-runtime-test.mjs'
import { settingsNavigationGroups } from '../web/settings-navigation.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')

const capabilities = {
  features: ['settings', 'workbench', 'documents', 'tasks'],
  settingsPages: [{ id: 'models', label: '模型', order: 10 }, { id: 'pdf', label: 'PDF', order: 20 }],
  inputFormats: ['txt', 'md'], components: {},
}
const modelSettings = { selected: null, savedModels: [], routes: {}, credentials: {},
  revisions: { routes: 1, selected: 1 } }

function fixture({ hash = '#/workbench/doc', modelReadFails = 0, deferModelSave = false,
  settingsPages = capabilities.settingsPages } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: `http://localhost/${hash}`, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  const calls = []
  const streams = [], snapshots = []
  let failures = modelReadFails
  let settings = structuredClone(modelSettings)
  let releaseSave
  window.structuredClone = structuredClone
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
    if (path.startsWith('/state?')) return new Promise(resolve => snapshots.push(value =>
      resolve({ ok: true, status: 200, json: async () => value })))
    if (path === '/settings/modelconfig' && failures-- > 0) {
      return { ok: false, status: 503, json: async () => ({ error: { message: 'temporary read failure' } }) }
    }
    if (path === '/settings/modelconfig' && options.method === 'PATCH' && deferModelSave) {
      await new Promise(resolve => { releaseSave = resolve })
    }
    let data
    if (path === '/capabilities') data = { ...capabilities, settingsPages }
    else if (path === '/tasks' || path.startsWith('/tasks?')) data = { items: [], nextCursor: null }
    else if (path === '/settings/modelconfig') {
      if (options.method === 'PATCH') {
        const body = JSON.parse(options.body)
        settings = { ...settings,
          routes: { ...settings.routes, [body.provider]: { apiKeyEnv: body.credentialRef } },
          savedModels: [{ provider: body.provider, model: body.model, timeoutMs: body.timeoutMs }],
        }
      }
      data = { settings }
    }
    else if (path === '/documents/doc') data = { document: {
      id: 'doc', title: 'Test document', language: 'en', format: 'txt', unitCount: 1,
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
  mockOwnerSession(window)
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
function writes(calls) { return calls.filter(call => call.method !== 'GET') }

test('settings overlay preserves Workbench draft and suspends its shortcuts', async () => {
  const app = fixture()
  const { window, calls } = app
  try {
    const editor = await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench editor did not load')
    setInput(window, editor, 'Unsaved translation')
    await until(() => window.document.body.textContent.includes('尚未保存'), 'draft was not marked dirty')
    click(window, window.document.querySelector('a[title="设置"]'))
    await until(() => window.document.querySelector('dialog[open] .settings-navigation button'), 'settings did not open')
    assert.equal(window.document.querySelector('textarea[aria-label="译文编辑"]'), editor)
    assert.equal(editor.value, 'Unsaved translation')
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
    assert.equal(key(window, 'r').defaultPrevented, true)
    await until(() => writes(calls).some(call => call.path === '/documents/doc/translate'), 'Workbench shortcut did not resume')
  } finally { app.close() }
})

test('nested settings Back cancellation preserves history and Forward returns to detail', async () => {
  const app = fixture()
  const { window } = app
  try {
    await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench did not load')
    click(window, window.document.querySelector('a[title="设置"]'))
    await until(() => window.location.hash === '#/settings/models', 'models route did not open')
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
    click(window, cancel)
    await until(() => window.location.hash === detailHash && !window.document.querySelector('.settings-confirm'), 'canceled Back did not restore detail')
    assert.equal(window.history.length, historyLength)
    assert.equal(provider.value, 'pending-provider')
    window.history.back()
    const discard = await until(() => [...window.document.querySelectorAll('.settings-confirm button')].find(button => button.textContent === '放弃修改'), 'second Back did not prompt')
    click(window, discard)
    await until(() => window.location.hash === '#/settings/models' && !window.document.querySelector('.settings-confirm'), 'approved Back did not reach model list')
    window.history.forward()
    await until(() => window.location.hash === detailHash, 'Forward did not return to detail')
    assert.equal(window.history.length, historyLength)
  } finally { app.close() }
})

test('ordinary hash links establish the background and close skips settings pages', async () => {
  const app = fixture()
  const { window } = app
  try {
    await until(() => window.document.querySelector('textarea[aria-label="译文编辑"]'), 'Workbench did not load')
    click(window, window.document.querySelector('a[href="#/documents"]'))
    await until(() => window.location.hash === '#/documents', 'ordinary document link did not navigate')
    click(window, window.document.querySelector('a[title="设置"]'))
    await until(() => window.location.hash === '#/settings/models', 'settings did not open from documents')
    const groups = [...window.document.querySelectorAll('.settings-navigation-group')]
    assert.deepEqual(groups.map(group => group.querySelector('h2').textContent), ['连接与运行', '兼容设置'])
    assert.equal(groups[0].querySelector('button').textContent, '模型')
    assert.equal(groups[0].querySelector('button').getAttribute('aria-current'), 'page')
    assert.match(groups[1].textContent, /尚未迁移至插件详情/)
    const pdf = await until(() => [...window.document.querySelectorAll('.settings-navigation button')].find(button => button.textContent === 'PDF'), 'PDF page did not register')
    click(window, pdf)
    await until(() => window.location.hash === '#/settings/pdf', 'nested PDF route did not open')
    assert.equal(window.document.querySelector('.settings-navigation [aria-current="page"]').textContent, 'PDF')
    click(window, window.document.querySelector('button[aria-label="关闭设置"]'))
    await until(() => window.location.hash === '#/documents' && !window.document.querySelector('dialog[open]'), 'close did not return to document history entry')
    assert.ok(window.document.querySelector('.page-head h1')?.textContent.includes('文档'))
  } finally { app.close() }
})

test('settings grouping keeps identities and contribution order without empty or per-plugin groups', () => {
  const future = Array.from({ length: 12 }, (_, order) => ({ id: `future-${order}`, label: `Future ${order}`, order }))
  const pages = Object.freeze([capabilities.settingsPages[1], ...future, capabilities.settingsPages[0]])
  const groups = settingsNavigationGroups(pages)
  assert.deepEqual(groups.map(group => group.label), ['连接与运行', '兼容设置', '其他设置'])
  assert.equal(groups[0].pages[0], pages.at(-1))
  assert.equal(groups[1].pages[0], pages[0])
  assert.deepEqual(groups[2].pages, future)
  assert.deepEqual(settingsNavigationGroups([]), [])
  assert.deepEqual(settingsNavigationGroups(future).map(group => group.label), ['其他设置'])
})

// Exercise future contributions through the real window and DSH runtime without
// adding them to the application's installed component catalog.
const windowBuild = await build({
  stdin: { contents: `export { default as React } from 'react';
    export { createRoot } from 'react-dom/client';
    export { SettingsWindow } from './settings-window.jsx'`,
    resolveDir: fileURLToPath(new URL('../web/', import.meta.url)) },
  bundle: true, write: false, outfile: 'settings-window-test.js',
  format: 'iife', globalName: 'SettingsWindowTest', platform: 'browser', target: 'es2022',
})
const windowBundle = windowBuild.outputFiles.find(file => file.path.endsWith('.js')).text

test('future pages stay clickable and dynamic removal retains the active draft without empty groups', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  window.eval(windowBundle)
  const { React, createRoot, SettingsWindow } = window.SettingsWindowTest
  const Page = ({ available }) => React.createElement('input', { 'aria-label': 'contribution draft',
    defaultValue: 'unsaved draft', disabled: !available })
  const runtime = createSettingsRuntime({ models: Page, pdf: Page, future: Page, another: Page })
  const pdf = { id: 'pdf', label: 'PDF', order: 10 }
  const future = { id: 'future', label: 'Future contribution', order: 20 }
  const another = { id: 'another', label: 'Another contribution', order: 30 }
  let path = '/settings'
  const navigations = []
  function Harness() {
    const [current, setCurrent] = React.useState(path)
    return React.createElement(SettingsWindow, { runtime, path: current,
      navigate: next => { path = next; navigations.push(next); setCurrent(next) },
      capabilities: {}, close() {}, refreshCapabilities() {} })
  }
  const root = createRoot(window.document.getElementById('root'))
  const headings = () => [...window.document.querySelectorAll('.settings-navigation-group h2')].map(node => node.textContent)
  const navButton = label => [...window.document.querySelectorAll('.settings-navigation button')].find(node => node.textContent === label)
  try {
    await runtime.sync([pdf])
    root.render(React.createElement(Harness))
    await until(() => navButton('PDF')?.getAttribute('aria-current') === 'page', 'PDF-only default entry missing')
    assert.equal(path, '/settings/pdf')
    assert.deepEqual(headings(), ['兼容设置'])
    await runtime.sync([pdf, future, another])
    click(window, await until(() => navButton('Future contribution'), 'future contribution missing'))
    await until(() => navButton('Future contribution')?.getAttribute('aria-current') === 'page', 'future page not selected')
    assert.equal(path, '/settings/future')
    assert.deepEqual(headings(), ['兼容设置', '其他设置'])
    const draft = window.document.querySelector('input[aria-label="contribution draft"]')
    draft.value = 'keep this draft'
    await runtime.sync([pdf])
    await until(() => draft.disabled, 'removed page must disable its retained form')
    assert.match(window.document.querySelector('[role="alert"]').textContent, /已卸载/)
    assert.equal(draft.value, 'keep this draft')
    assert.deepEqual(headings(), ['兼容设置'])
    assert.equal(path, '/settings/future')
    assert.deepEqual(navigations, ['/settings/pdf', '/settings/future'])
    click(window, navButton('PDF'))
    await until(() => path === '/settings/pdf' && !window.document.querySelector('[role="alert"]'), 'remaining page inaccessible')
    await runtime.sync([])
    await until(() => headings().length === 0, 'empty compatibility group remained')
    assert.match(window.document.querySelector('nav').textContent, /没有可用的设置页面/)
  } finally {
    root.unmount()
    await runtime.dispose()
    dom.window.close()
  }
})

test('a missing models deep link keeps its query and exposes only the installed PDF group', async () => {
  const app = fixture({ hash: '#/settings/models?provider=missing&model=literal%252Fvalue',
    settingsPages: [capabilities.settingsPages[1]] })
  try {
    await until(() => app.window.document.querySelector('.settings-navigation button'), 'PDF navigation missing')
    assert.equal(app.window.location.hash, '#/settings/models?provider=missing&model=literal%252Fvalue')
    assert.match(app.window.document.querySelector('.settings-content').textContent, /设置页面不可用/)
    assert.deepEqual([...app.window.document.querySelectorAll('.settings-navigation-group h2')].map(node => node.textContent), ['兼容设置'])
    click(app.window, app.window.document.querySelector('.settings-navigation button'))
    await until(() => app.window.location.hash === '#/settings/pdf', 'PDF fallback not clickable')
    assert.deepEqual(writes(app.calls), [])
  } finally { app.close() }
})

test('a pending model save blocks Back without a discard prompt', async () => {
  const app = fixture({ deferModelSave: true })
  const { window, calls } = app
  try {
    click(window, await until(() => window.document.querySelector('a[title="设置"]'), 'settings launcher missing'))
    const add = await until(() => [...window.document.querySelectorAll('dialog button')].find(button => button.textContent === '添加模型'), 'model list missing')
    click(window, add)
    const provider = await until(() => window.document.querySelector('dialog input[placeholder="例如 deepseek"]'), 'model form missing')
    setInput(window, provider, 'provider')
    setInput(window, window.document.querySelector('dialog input[placeholder="服务实际支持的模型 ID"]'), 'model')
    const save = await until(() => [...window.document.querySelectorAll('dialog button')].find(button => button.textContent === '仅保存' && !button.disabled), 'save did not enable')
    const detailHash = window.location.hash
    click(window, save)
    await until(() => calls.some(call => call.path === '/settings/modelconfig' && call.method === 'PATCH'), 'save request did not start')
    window.history.back()
    await until(() => window.location.hash === detailHash, 'busy Back was not reversed')
    assert.equal(window.document.querySelector('.settings-confirm'), null)
    assert.equal(calls.filter(call => call.path === '/settings/modelconfig' && call.method === 'PATCH').length, 1)
    app.releaseSave()
    await until(() => window.location.hash.includes('provider=provider'), 'save did not settle before teardown')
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
        await until(() => window.location.hash.includes('provider=target-provider') && window.document.querySelector('[role="status"]'), 'saved detail missing')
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

test('existing WebUI waits for the ready barrier and drains a final invalidation during snapshot application', async () => {
  const f = fixture()
  try {
    const stream = await until(() => f.streams[0], 'state stream did not mount')
    assert.equal(stream.url, '/api/events/state')
    const ready = { subscriptionId: 'ui-session', generation: 'ui-host', scope: {}, barrierRevision: 0 }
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
