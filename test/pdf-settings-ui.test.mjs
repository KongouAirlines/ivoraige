import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')

function fixture(t, { desktop = false, published = false, failOnce = false } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: `http://localhost/` + (desktop ? '?view=desktop' : '') + '#/plugins/babeldoc',
    runScripts: 'outside-only', pretendToBeVisual: true,
  })
  t.after(() => window.close())
  const writes = []
  const plugin = { id: 'babeldoc', label: 'BabelDOC', category: 'PDF', installed: false, enabled: false,
    readiness: 'unavailable', actions: ['install'], installMethods: published ? ['local', 'catalog'] : ['local'] }
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  window.EventSource = class { addEventListener() {} close() {} }
  window.fetch = async (url, options = {}) => {
    const path = String(url).replace(/^\/api/, '')
    if (options.method === 'POST') writes.push({ path, ...options })
    let data
    if (path === '/capabilities') data = { features: ['settings', 'documents', 'tasks'],
      settingsPages: [], inputFormats: ['txt', 'md'], outputFormats: ['md', 'json'], plugins: [{ ...plugin }] }
    else if (path.startsWith('/documents') || path.startsWith('/tasks')) data = { items: [], nextCursor: null }
    else if (path === '/plugins/change') data = { taskId: 'install.' + writes.length }
    else if (path.startsWith('/components/tasks/')) {
      const failed = failOnce && path.endsWith('install.1')
      const taskId = path.split('/').at(-1)
      if (!failed) Object.assign(plugin, { pendingRestart: true, pending: { action: 'install', taskId }, actions: [] })
      data = { task: { taskId, pluginId: plugin.id, action: 'install', state: failed ? 'failed' : 'completed',
        restartRequired: !failed, ...(failed && { errorCode: 'INVALID_ARGUMENT', error: 'Private server path' }) } }
    } else throw new Error('Unexpected request ' + path)
    return { ok: true, status: 200, json: async () => data }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  const page = () => window.document.querySelector('.plugin-catalog')
  const button = label => [...(page()?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === label)
  return { window, writes, page, button }
}

async function until(check, message) {
  for (let i = 0; i < 150; i++) {
    const value = check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(message)
}

test('desktop plugin details keep the PDF guide available offline without opening a browser', async t => {
  const { page, button, writes } = fixture(t, { desktop: true })
  const trigger = await until(() => button('查看 PDF 使用说明'), 'guide not available')
  assert.ok(!page().querySelector('a[target="_blank"], input[type="password"]'))
  trigger.click()
  const guide = await until(() => page().querySelector('iframe[title="PDF 使用说明"]'), 'inline guide did not open')
  assert.equal(guide.src, 'http://localhost/pdf-guide.html')
  assert.equal(guide.getAttribute('sandbox'), '')
  trigger.click()
  await until(() => !page().querySelector('iframe'), 'guide did not close')
  assert.equal(writes.length, 0)
})

test('online installation requires advertised support and sends only the requested action', async t => {
  const { button, page, writes } = fixture(t, { published: true })
  const install = await until(() => button('下载并安装'), 'online action missing')
  assert.equal(writes.length, 0)
  install.click()
  await until(() => page().textContent.includes('重启后生效'), 'prepared status missing')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].path, '/plugins/change')
  assert.deepEqual(JSON.parse(writes[0].body), { id: 'babeldoc', action: 'install' })
  assert.ok(!button('下载并安装'))
})

test('trusted local TAR goes through the paired client as bytes and remains selectable after a failed check', async t => {
  const { window, button, page, writes } = fixture(t, { failOnce: true })
  const input = await until(() => page()?.querySelector('input[type=file]'), 'file picker missing')
  assert.ok(!button('下载并安装'))
  assert.match(page().textContent, /来源可信/)
  const file = new window.File(['fixture'], '插件 包.tar')
  Object.defineProperty(input, 'files', { value: [file] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => page().textContent.includes(file.name), 'file name missing')
  assert.equal(writes.length, 0)
  page().querySelector('a[href="#/plugins"]').click()
  const detail = await until(() => page()?.querySelector('a[href="#/plugins/babeldoc"]'), 'selecting a file must not block leaving')
  assert.equal(writes.length, 0)
  detail.click()
  const picker = await until(() => page()?.querySelector('input[type=file]'), 'file picker missing on return')
  assert.ok(!page().textContent.includes(file.name))
  Object.defineProperty(picker, 'files', { value: [file] })
  picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => page().textContent.includes(file.name), 'file was not selected again')
  button('从本地包安装').click()
  await until(() => page().textContent.includes('兼容的插件包'), 'validation failure missing')
  assert.ok(page().textContent.includes(file.name))
  assert.doesNotMatch(page().textContent, /Private server path/)
  button('从本地包安装').click()
  await until(() => page().textContent.includes('重启后生效'), 'retry did not prepare installation')
  assert.match(page().textContent, /未安装/)
  assert.ok(!page().textContent.includes(file.name))
  assert.equal(writes.length, 2)
  for (const { path, headers, body } of writes) {
    assert.equal(path, '/plugins/change')
    assert.equal(headers.get('Content-Type'), 'application/octet-stream')
    assert.deepEqual(JSON.parse(decodeURIComponent(headers.get('X-Ivoraige-Import'))), { id: 'babeldoc', action: 'install' })
    assert.ok(headers.has('X-Ivoraige-CSRF'))
    assert.equal(body, file)
  }
})
