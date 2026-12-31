import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import { mockOwnerSession, setBrowserLanguages } from './fixtures/browser-owner.mjs'

const { outputFiles } = await build({
  stdin: {
    contents: `import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { PluginCatalog } from './web/plugin-catalog.jsx'
      import { api } from './web/client.mjs'
      import { bootstrapOwnerSession } from './web/host-session.mjs'
      const root = createRoot(document.querySelector('#root'))
      const render = api => root.render(React.createElement(PluginCatalog, { ...window.fixture, api }))
      if (window.fixture.api) render(window.fixture.api)
      else bootstrapOwnerSession().then(() => render(api))`,
    loader: 'jsx', resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true, write: false, plugins: [pinnedClientPlugin], loader: { '.css': 'empty' },
})

const babeldoc = { id: 'babeldoc', label: 'BabelDOC', category: 'pdf',
  installed: true, enabled: false, readiness: 'unavailable', actions: ['enable', 'remove'] }
const mineru = { id: 'mineru', label: 'MinerU', category: 'pdf',
  installed: false, enabled: false, readiness: 'unavailable', unavailableCode: 'external' }
const downloadable = { ...mineru, unavailableCode: null, actions: ['install'], installMethods: ['local', 'catalog'],
  download: { bytes: 1_099_193_111, sources: ['Python.org', 'PyPI', 'Hugging Face'],
    termsUrl: 'https://example.org/license', modelsUrl: 'https://example.org/models' } }

async function until(read) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Plugin page did not reach expected state')
}

async function page(t, { path, plugins = [babeldoc, mineru], lang = 'zh-CN', respond, fetch, desktop = false } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/' + (desktop ? '?view=desktop' : ''), pretendToBeVisual: true, runScripts: 'outside-only',
  })
  t.after(() => window.close())
  const calls = []
  window.fixture = { path, capabilities: { plugins } }
  if (fetch) {
    window.fetch = fetch
    mockOwnerSession(window, { languages: [lang] })
  } else {
    window.fixture.api = async (route, options) => {
      calls.push([route, options?.body])
      return respond?.(route, options)
    }
    setBrowserLanguages(window, [lang])
  }
  window.eval(outputFiles[0].text)
  const element = await until(() => window.document.querySelector('.plugin-catalog'))
  const button = text => [...element.querySelectorAll('button')].find(item => item.textContent === text)
  return { element, button, calls }
}

test('catalog shows actual availability and pending changes without querying any installer', async t => {
  const third = { id: 'more/example', label: 'Adapter', category: 'Formats', description: 'Another descriptor',
    installed: true, enabled: true, readiness: 'configured', pendingRestart: true, pending: { action: 'disable' } }
  const { element, calls } = await page(t, { plugins: [babeldoc, third] })
  assert.deepEqual([...element.querySelectorAll('li a')].map(a => a.getAttribute('href')), [
    '#/plugins/babeldoc', '#/plugins/more%2Fexample',
  ])
  const [first, second] = element.querySelectorAll('li')
  assert.match(first.textContent, /已安装.*未启用.*不可用/)
  assert.match(second.textContent, /重启后停用/)
  assert.match(second.textContent, /已启用.*已配置，尚未验证/)
  assert.deepEqual(calls, [])
})

test('MinerU explains missing requirements in the selected language without inventing an install action', async t => {
  const { element, calls } = await page(t, { path: '/plugins/mineru?from=project', lang: 'en' })
  assert.match(element.textContent, /compatible local runtime and models/)
  assert.equal(element.querySelector('input, button'), null)
  assert.deepEqual(calls, [])
})

test('upstream download discloses sources and terms before one explicit install', async t => {
  const { element, button, calls } = await page(t, { path: '/plugins/mineru', plugins: [downloadable],
    respond: route => route === '/plugins/change' ? { taskId: 'install' }
      : { task: { taskId: 'install', pluginId: 'mineru', action: 'install', state: 'completed' } } })
  const agree = button('同意并下载')
  const description = element.ownerDocument.getElementById(agree.getAttribute('aria-describedby'))
  assert.match(description.textContent, /Python.org.*PyPI.*Hugging Face.*1\.1 GB.*本机解析/)
  assert.doesNotMatch(element.textContent, /此插件需要配套的本地运行环境|未提供此插件的在线下载/)
  assert.equal(element.querySelector('a[href="https://example.org/license"]').textContent, '许可条款')
  assert.equal(element.querySelector('a[href="https://example.org/models"]').textContent, '模型来源')
  assert.equal(button('使用本地适配器').dataset.ui, 'secondary')
  assert.equal(button('下载并安装'), undefined)
  assert.deepEqual(calls, [])
  agree.click()
  await until(() => element.textContent.includes('重启后生效'))
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(([, body]) => body))),
    [['/plugins/change', { id: 'mineru', action: 'install', confirm: true }]])
  assert.equal(button('同意并下载'), undefined)
})

test('a local adapter still needs consent and sends it in the binary upload metadata', async t => {
  const writes = []
  const { element, button } = await page(t, { lang: 'en', path: '/plugins/mineru', plugins: [downloadable],
    fetch: async (path, options) => {
      if (options.method === 'POST') writes.push({ path, ...options })
      return Response.json(path === '/api/plugins/change' ? { taskId: 'adapter' }
        : { task: { taskId: 'adapter', pluginId: 'mineru', action: 'install', state: 'completed' } })
    } })
  const window = element.ownerDocument.defaultView
  const input = element.querySelector('input[type=file]')
  assert.equal(input.accept, '.tar.gz')
  const file = new window.File(['adapter'], 'local-adapter.tar.gz')
  Object.defineProperty(input, 'files', { value: [file] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until(() => element.textContent.includes(file.name))
  assert.match(element.textContent, /still need internet access.*Python.org.*PyPI.*Hugging Face.*1\.1 GB.*parses documents locally/)
  assert.ok(element.querySelector('a[href="https://example.org/license"]'))
  assert.ok(element.querySelector('a[href="https://example.org/models"]'))
  assert.equal(button('Install from file'), undefined)
  assert.deepEqual(writes, [])
  button('Agree and download').click()
  await until(() => element.textContent.includes('Installation pending restart'))
  assert.equal(writes.length, 1)
  assert.equal(writes[0].path, '/api/plugins/change')
  assert.equal(writes[0].body, file)
  assert.equal(writes[0].headers.get('Content-Type'), 'application/octet-stream')
  assert.deepEqual(JSON.parse(decodeURIComponent(writes[0].headers.get('X-Ivoraige-Import'))),
    { id: 'mineru', action: 'install', confirm: true })
})

test('desktop exposes copyable upstream links without opening external windows or starting installation', async t => {
  const { element, button, calls } = await page(t, { desktop: true, path: '/plugins/mineru', plugins: [downloadable] })
  assert.equal(element.querySelector('a[href^="https:"]'), null)
  const links = []
  Object.defineProperty(element.ownerDocument.defaultView.navigator, 'clipboard', { value: { async writeText(url) {
    if (links.length) throw new Error('Clipboard unavailable')
    links.push(url)
  } } })
  button('复制许可链接').click()
  await until(() => element.textContent.includes('已复制'))
  assert.deepEqual(links, [downloadable.download.termsUrl])
  button('复制模型来源链接').click()
  const fallback = await until(() => element.querySelector('input[readonly]'))
  assert.equal(fallback.value, downloadable.download.modelsUrl)
  assert.deepEqual(calls, [])
})

test('installed downloads keep reinstall secondary and never attach consent to a lifecycle action', async t => {
  const plugin = { ...downloadable, installed: true, enabled: true, readiness: 'ready',
    actions: ['install', 'disable', 'remove'] }
  const { button, calls } = await page(t, { lang: 'en', path: '/plugins/mineru', plugins: [plugin],
    respond: route => route === '/plugins/change' ? { taskId: 'disable' }
      : { task: { taskId: 'disable', action: 'disable', state: 'completed' } } })
  assert.equal(button('Agree and download'), undefined)
  assert.equal(button('Reinstall plugin').dataset.ui, 'quiet')
  button('Reinstall plugin').click()
  await until(() => button('Agree and download'))
  button('Cancel').click()
  const disable = await until(() => button('Disable plugin'))
  assert.deepEqual(calls, [])
  disable.click()
  await until(() => calls.length === 2)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['/plugins/change', { id: 'mineru', action: 'disable' }])
})

test('bundled sources use their declared copy and offer no package operations', async t => {
  const plugin = { id: 'notes', label: 'Markdown', bundled: true, installed: true, enabled: true,
    readiness: 'ready', description: 'Import and export Markdown documents.' }
  const { element, calls } = await page(t, { path: '/plugins/notes', plugins: [plugin] })
  assert.match(element.textContent, /导入和导出 Markdown 文档。.*随 ivoraige 提供/)
  assert.equal(element.querySelector('input, button'), null)
  assert.deepEqual(calls, [])
})

test('reopening with a prepared change shows the still active version and cannot reissue the action', async t => {
  const { element, calls } = await page(t, { lang: 'en', path: '/plugins/babeldoc',
    plugins: [{ ...babeldoc, enabled: true, managed: true, readiness: 'ready', activeSource: 'profile', activeVersion: '0.7.1',
      pendingRestart: true, pending: { action: 'disable', taskId: 'done' } }] })
  assert.match(element.textContent, /Managed plugin/)
  assert.match(element.textContent, /0\.7\.1/)
  assert.match(element.textContent, /Disable on restart/)
  assert.match(element.textContent, /Closing the browser leaves the service running/)
  assert.equal(element.querySelector('code').textContent, '.\\ivoraige-cli.exe host exit --wait')
  assert.ok(element.querySelector('a[href="./host-control-guide.html#检查和安全停止"]'))
  assert.equal(element.querySelector('button, input'), null)
  assert.deepEqual(calls, [])
})

test('an external descriptor can enable a plugin but a prepared change cannot be submitted twice', async t => {
  const plugin = { ...babeldoc, id: 'third-party', label: 'Adapter', actions: ['enable'] }
  const { element, calls, button } = await page(t, { path: '/plugins/third-party', plugins: [plugin],
    respond: route => route === '/plugins/change' ? { taskId: 'one' }
      : { task: { taskId: 'one', state: 'completed', action: 'enable', restartRequired: true } } })
  button('启用插件').click()
  await until(() => element.textContent.includes('重启后启用'))
  assert.match(element.textContent, /未启用/)
  assert.equal(element.querySelector('button'), null)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['/plugins/change', { id: plugin.id, action: 'enable' }])
  assert.equal(calls[1][0], '/components/tasks/one')
})

test('removal needs confirmation and an activation error survives reopening', async t => {
  const { element, button, calls } = await page(t, { path: '/plugins/babeldoc',
    plugins: [{ ...babeldoc, actions: ['install', ...babeldoc.actions], installMethods: ['local'],
      lastError: { action: 'enable', code: 'COMPONENT_MISSING' } }],
    respond: route => route === '/plugins/change' ? { taskId: 'two' }
      : { task: { taskId: 'two', state: 'completed', action: 'remove' } } })
  assert.match(element.textContent, /缺少所需文件/)
  const input = element.querySelector('input[type=file]')
  const window = element.ownerDocument.defaultView
  Object.defineProperty(input, 'files', { value: [new window.File(['new'], 'replacement.tar')] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  const clear = await until(() => button('清除所选文件'))
  assert.doesNotMatch(element.textContent, /缺少所需文件/)
  clear.click()
  await until(() => button('移除插件'))
  button('移除插件').click()
  await until(() => button('确认移除'))
  button('取消').click()
  await until(() => button('移除插件'))
  assert.equal(calls.length, 0)
  button('移除插件').click()
  const confirm = await until(() => button('确认移除'))
  confirm.click()
  await until(() => element.textContent.includes('重启后移除'))
  assert.equal(calls[0][1].action, 'remove')
})

test('reopening during preparation observes progress, retries a lost read and cancels only the original task', async t => {
  let reads = 0, canceled = false
  const { element, button, calls } = await page(t, { path: '/plugins/babeldoc',
    plugins: [{ ...babeldoc, taskId: 'active' }], respond: (route, options) => {
      if (options?.method === 'POST') canceled = true
      if (!reads++) throw new Error('lost response')
      return { task: { taskId: 'active', pluginId: 'babeldoc', state: canceled ? 'killed' : 'running',
        phase: 'unpacking', bytes: 1, totalBytes: 4 } }
    } })
  const retry = await until(() => button('重试'))
  retry.click()
  await until(() => element.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') === '25')
  assert.match(element.textContent, /解压/)
  button('取消任务').click()
  await until(() => element.textContent.includes('已取消'))
  assert.deepEqual(calls.filter(([, body]) => body).map(([route]) => route), ['/components/tasks/active/cancel'])
})
