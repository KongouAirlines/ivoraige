import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')

function fixture(hash = '#/plugins/babeldoc', { localFailsOnce = false, catalogFailsSecond = false,
  desktop = false, published = false } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: `http://localhost/${desktop ? '?view=desktop' : ''}${hash}`, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  const calls = []
  let installed = false, restartRequired = false, localRequests = 0, catalogRequests = 0
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  window.EventSource = class { addEventListener() {} close() {} }
  window.fetch = async (url, options = {}) => {
    const path = String(url).replace(/^\/api/, '')
    const method = options.method ?? 'GET'
    const body = options.body && JSON.parse(options.body)
    calls.push({ path, method, body })
    let data
    if (path === '/capabilities') data = { features: ['settings', 'documents', 'tasks', 'component-installation'],
      settingsPages: [], inputFormats: ['txt', 'md'], outputFormats: ['md', 'json'], components: {},
      plugins: [
        { id: 'babeldoc', label: 'BabelDOC', category: 'pdf', installed, enabled: false, readiness: 'unavailable',
          installable: true, installMethods: published ? ['local', 'catalog'] : ['local'] },
        { id: 'mineru', label: 'MinerU', category: 'pdf', installed: false, enabled: false,
          readiness: 'unavailable', installable: false },
      ] }
    else if (path.startsWith('/documents') || path.startsWith('/tasks?') || path === '/tasks') data = { items: [], nextCursor: null }
    else if (path === '/components' && method === 'GET') data = {
      repository: 'https://example.com/retired-source', releaseTag: 'retired-tag', credentialConfigured: true,
      installed: installed ? { id: 'babeldoc', version: 'v0.1.0' } : null, restartRequired, task: null,
    }
    else if (path === '/components/catalog') {
      assert.ok(published, 'a withdrawn catalog must not be queried')
      catalogRequests++
      if (catalogFailsSecond && catalogRequests === 2) return { ok: false, status: 429,
        json: async () => ({ error: { code: 'UPSTREAM_FAILURE', message: 'Please retry later' } }) }
      data = { catalog: { components: [{ id: 'babeldoc', version: 'v0.1.0', platform: 'win32', arch: 'x64', size: 134217728 }] } }
    }
    else if (path === '/components/install') {
      assert.ok(published, 'a withdrawn catalog must not be installed')
      data = { taskId: 'install.1' }
    }
    else if (path === '/components/local') data = { taskId: `local.${++localRequests}` }
    else if (path === '/components/tasks/install.1') {
      installed = true; restartRequired = true
      data = { task: { taskId: 'install.1', state: 'completed', progress: 'Installed' } }
    } else if (path.startsWith('/components/tasks/local.')) {
      const failed = localFailsOnce && path.endsWith('local.1')
      if (!failed) { installed = true; restartRequired = true }
      data = { task: { taskId: path.split('/').at(-1), state: failed ? 'failed' : 'completed',
        progress: failed ? 'Verification failed' : 'Installed', error: failed ? 'Archive checksum mismatch' : null } }
    } else throw new Error(`Unexpected request ${method} ${path}`)
    return { ok: true, status: 200, json: async () => data }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  return { window, calls, close: () => window.close() }
}

async function until(check, message) {
  for (let i = 0; i < 120; i++) {
    const value = check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(message)
}
function click(window, element) {
  assert.ok(element)
  element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}
function setInput(window, element, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(element, value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const page = window => window.document.querySelector('.plugin-catalog')
const button = (window, label) => [...(page(window)?.querySelectorAll('button') ?? [])]
  .find(element => element.textContent.trim() === label)
const manifestInput = window => page(window)?.querySelector('input[placeholder="填写运行服务的电脑上的完整路径"]')

test('desktop BabelDOC details keep the inline guide without exposing a release source or token', async t => {
  const app = fixture('#/plugins/babeldoc', { desktop: true })
  t.after(app.close)
  const { window, calls } = app
  const trigger = await until(() => button(window, '查看 PDF 使用说明'), 'guide not available')
  assert.ok(!page(window).querySelector('a[target="_blank"], input[type="password"], input[readonly]'))
  assert.doesNotMatch(page(window).textContent, /retired-source|retired-tag|访问令牌/)
  click(window, trigger)
  const guide = await until(() => window.document.querySelector('iframe[title="PDF 使用说明"]'), 'inline guide did not open')
  assert.equal(guide.src, 'http://localhost/pdf-guide.html')
  assert.equal(guide.getAttribute('sandbox'), '')
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  click(window, trigger)
  await until(() => trigger.getAttribute('aria-expanded') === 'false', 'guide did not close')
  assert.equal(window.document.querySelector('iframe'), null)
  assert.ok(calls.every(call => call.method === 'GET'))
})

test('a supported public catalog installs through task polling without token controls', async t => {
  const app = fixture('#/plugins/babeldoc', { published: true })
  t.after(app.close)
  const { window, calls } = app
  const catalog = await until(() => button(window, '检查可用版本'), 'catalog action missing')
  assert.equal(page(window).querySelector('input[type="password"]'), null)
  click(window, catalog)
  const install = await until(() => !button(window, '安装 BabelDOC')?.disabled && button(window, '安装 BabelDOC'),
    'catalog did not enable install')
  assert.match(page(window).textContent, /win32\/x64 · 总大小 128\.00 MiB/)
  click(window, install)
  await until(() => page(window)?.textContent.includes('请保存当前工作后手动重启服务'), 'restart notice missing')
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.path, call.body]), [
    ['/components/catalog', {}], ['/components/install', { id: 'babeldoc' }],
  ])
  assert.ok(calls.some(call => call.path === '/components/tasks/install.1'))
})

test('failed public catalog refresh clears the prior install choice and gives retry guidance', async t => {
  const app = fixture('#/plugins/babeldoc', { published: true, catalogFailsSecond: true })
  t.after(app.close)
  const { window, calls } = app
  const catalog = await until(() => button(window, '检查可用版本'), 'catalog action missing')
  click(window, catalog)
  await until(() => !button(window, '安装 BabelDOC')?.disabled, 'first catalog did not load')
  click(window, catalog)
  await until(() => page(window)?.textContent.includes('Please retry later'), 'retry guidance missing')
  assert.equal(button(window, '安装 BabelDOC').disabled, true)
  assert.equal(calls.filter(call => call.path === '/components/install').length, 0)
})

test('home has one Plugins navigation entry, not engine-specific sidebar entries or onboarding', async t => {
  const app = fixture('#/')
  t.after(app.close)
  const { window } = app
  await until(() => window.document.querySelector('nav a[href="#/plugins"]'), 'Plugins entry absent')
  assert.equal(window.document.querySelectorAll('nav [href="#/plugins"]').length, 1)
  assert.equal(window.document.querySelector('nav [href^="#/plugins/"]'), null)
  assert.doesNotMatch(window.document.querySelector('.welcome-page').textContent, /PDF 组件按需安装|安装 PDF/)
})

test('failed local install keeps manifest path for retry and clears it only on success', async t => {
  const app = fixture('#/plugins/babeldoc', { localFailsOnce: true })
  t.after(app.close)
  const { window, calls } = app
  const path = await until(() => manifestInput(window), 'local manifest field missing')
  assert.equal(button(window, '检查可用版本'), undefined)
  setInput(window, path, '/srv/pdf/components-manifest.json')
  click(window, button(window, '从本地包安装'))
  await until(() => page(window)?.textContent.includes('Archive checksum mismatch'), 'failed install was not shown')
  assert.equal(path.value, '/srv/pdf/components-manifest.json')
  await until(() => !button(window, '从本地包安装')?.disabled, 'retry did not become available')
  click(window, button(window, '从本地包安装'))
  await until(() => calls.filter(call => call.path === '/components/local').length === 2, 'retry was not submitted')
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.path, call.body.path]), [
    ['/components/local', '/srv/pdf/components-manifest.json'],
    ['/components/local', '/srv/pdf/components-manifest.json'],
  ])
  await until(() => !path.value, 'successful install did not clear manifest path')
})

for (const oldPath of ['/settings/pdf', '/plugins/pdf']) {
  test(`legacy ${oldPath} bookmark points to the same BabelDOC detail and retains its encoded query`, async t => {
    const app = fixture(`#${oldPath}?from=bookmark%2520a`)
    t.after(app.close)
    const { window, calls } = app
    await until(() => manifestInput(window), 'legacy PDF detail was not mounted')
    await until(() => window.location.hash === '#/plugins/babeldoc?from=bookmark%2520a', 'legacy bookmark was not canonicalized')
    assert.ok(!window.document.querySelector('dialog[open]'))
    await until(() => calls.filter(call => call.path === '/components' && call.method === 'GET').length === 1, 'canonical detail did not read status once')
    assert.ok(calls.every(call => call.method === 'GET'))
  })
}
