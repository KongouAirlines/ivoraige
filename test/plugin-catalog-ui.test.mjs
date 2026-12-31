import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import catalog from '../src/bundles/catalog.generated.json' with { type: 'json' }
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
      window.addEventListener('hashchange', () => {
        window.fixture.path = window.location.hash.slice(1)
        render(window.fixture.api || api)
      })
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
  download: { bytes: 615_244_764, sources: ['Python.org', 'PyPI', 'Hugging Face'],
    termsUrl: 'https://example.org/license', modelsUrl: 'https://example.org/models' } }
const directory = catalog.map(({ id, label, description, category, bundled }) => ({
  id, label, description, category, bundled,
  ...(bundled ? { installed: true, enabled: true, readiness: 'ready' }
    : { installed: false, enabled: false, readiness: 'unavailable', actions: ['install'],
      installMethods: id === 'mineru' ? ['local', 'catalog'] : ['local'] }),
}))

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
  const calls = [], guards = []
  window.fixture = { path, capabilities: { plugins }, onGuardChange: state => guards.push({ ...state }) }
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
  const names = () => [...element.querySelectorAll('li a')].map(a => a.textContent)
  const change = (selector, value) => {
    const control = element.querySelector(selector)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value').set.call(control, value)
    control.dispatchEvent(new window.Event(control.type === 'search' ? 'input' : 'change', { bubbles: true }))
  }
  return { element, button, calls, guards, names, change }
}

test('catalog shows actual availability and pending changes without querying any installer', async t => {
  const third = { id: 'more/example', label: 'Adapter', category: 'Formats', description: 'Another descriptor',
    installed: true, enabled: true, readiness: 'configured', pendingRestart: true, pending: { action: 'disable' } }
  const { element, calls } = await page(t, { plugins: [babeldoc, third] })
  assert.deepEqual([...element.querySelectorAll('li a')].map(a => a.getAttribute('href')), [
    '#/plugins/babeldoc', '#/plugins/more%2Fexample',
  ])
  const [first, second] = element.querySelectorAll('li')
  assert.equal(first.querySelector('.plugin-status').textContent, '未启用')
  assert.equal(second.querySelector('.plugin-status').textContent, '重启后停用')
  assert.doesNotMatch(element.textContent, /不可用|已配置，尚未验证/)
  assert.deepEqual(calls, [])
})

test('local catalog combines bilingual search, real categories and availability, and remembers a return from details', async t => {
  const { element, names, change, button, calls } = await page(t, { plugins: directory })
  assert.deepEqual([...element.querySelectorAll('[aria-label="插件分类"] option')].map(o => o.textContent),
    ['全部分类', 'PDF', '文本'])
  assert.deepEqual([...element.querySelectorAll('.plugin-status')].map(node => node.textContent),
    ['仅本地安装', '可下载', '随 ivoraige 提供'])
  assert.doesNotMatch(element.textContent, /不可用|未启用/)
  change('[aria-label="插件状态"]', 'available')
  await until(() => names().length === 2)
  change('[aria-label="插件分类"]', 'pdf')
  change('input', ' ＯＣＲ  tables ')
  await until(() => names().length === 1)
  assert.deepEqual(names(), ['MinerU'])
  element.querySelector('li a').click()
  const back = await until(() => element.querySelector('a[href="#/plugins"]'))
  assert.equal(element.querySelector('.plugin-technical').open, false)
  back.click()
  await until(() => element.querySelector('li a'))
  assert.deepEqual(names(), ['MinerU'])
  assert.equal(element.ownerDocument.activeElement, element.querySelector('li a'))
  assert.equal(element.querySelector('input').value, ' ＯＣＲ  tables ')
  assert.deepEqual([...element.querySelectorAll('select')].map(select => select.value), ['pdf', 'available'])
  change('[aria-label="插件分类"]', 'text')
  await until(() => element.textContent.includes('没有匹配的插件'))
  button('清空筛选').click()
  await until(() => names().length === directory.length)
  assert.equal(element.ownerDocument.activeElement, element.querySelector('input'))
  change('[aria-label="插件状态"]', 'installed')
  await until(() => names().length === 1)
  assert.deepEqual(names(), ['Markdown'])
  assert.deepEqual(calls, [])
})

test('English UI finds Chinese purposes and aliases, custom labels, keywords and categories without an online lookup', async t => {
  const extra = { id: 'custom', label: 'Dictionary', labels: { zh: '词典' }, category: 'Reference',
    keywords: ['glossary'], installed: true, enabled: true, readiness: 'ready' }
  const { element, names, change, calls } = await page(t, { plugins: [...directory, extra], lang: 'en' })
  for (const [query, name] of [['PDF 排版', 'BabelDOC'], ['表格 识别', 'MinerU'], ['导出 .md', 'Markdown'],
    ['词典 GLOSSARY', 'Dictionary']]) {
    change('input', query)
    await until(() => names().length === 1 && names()[0] === name)
  }
  change('[aria-label="Plugin category"]', 'reference')
  change('input', '')
  await until(() => element.querySelector('input').value === '')
  assert.deepEqual(names(), ['Dictionary'])
  assert.deepEqual(calls, [])
})

test('attention includes active, prepared and failed changes but excludes disabled and uninstalled plugins', async t => {
  const { names, change, calls } = await page(t, { plugins: [babeldoc, mineru,
    { ...downloadable, id: 'installing', label: 'Installing', taskId: 'task' },
    { ...babeldoc, id: 'pending', label: 'Pending', pendingRestart: true },
    { ...babeldoc, id: 'failed', label: 'Failed', lastError: { code: 'INVALID_ARGUMENT' } },
    { ...babeldoc, id: 'runtime', label: 'Broken', enabled: true, unavailableCode: 'runtime' },
  ] })
  change('[aria-label="插件状态"]', 'attention')
  await until(() => names().length === 4)
  assert.deepEqual(names(), ['Installing', 'Pending', 'Failed', 'Broken'])
  assert.deepEqual(calls, [])
})

test('MinerU explains missing requirements in the selected language without inventing an install action', async t => {
  const { element, calls } = await page(t, { path: '/plugins/mineru?from=project', lang: 'en' })
  assert.match(element.textContent, /compatible local runtime and models/)
  assert.equal(element.querySelector('input, button'), null)
  assert.deepEqual(calls, [])
})

test('leaving drops only the file selection, while an upload is protected until the host responds', async t => {
  const upload = Promise.withResolvers()
  const plugin = { ...babeldoc, installed: false, actions: ['install'], installMethods: ['local'] }
  const { element, button, calls, guards } = await page(t, { path: '/plugins/babeldoc', plugins: [plugin],
    respond: route => route === '/plugins/change' ? upload.promise
      : { task: { taskId: 'upload', pluginId: plugin.id, action: 'install', state: 'completed' } } })
  const window = element.ownerDocument.defaultView
  function choose() {
    const input = element.querySelector('input[type=file]')
    Object.defineProperty(input, 'files', { value: [new window.File(['local'], 'plugin.tar')] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    return until(() => button('从本地包安装'))
  }
  await choose()
  assert.deepEqual(guards.at(-1), { dirty: false, busy: false })
  element.querySelector('a[href="#/plugins"]').click()
  const reopen = await until(() => element.querySelector('li a'))
  reopen.click()
  await until(() => button('选择 TAR 插件包'))
  assert.doesNotMatch(element.textContent, /plugin\.tar/)
  assert.deepEqual(calls, [])
  const install = await choose()
  install.click()
  await until(() => guards.at(-1)?.busy)
  assert.ok(button('取消'))
  assert.equal(button('从本地包安装'), undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].confirm, undefined)
  upload.resolve({ taskId: 'upload' })
  await until(() => element.textContent.includes('重启后生效'))
  assert.deepEqual(guards.at(-1), { dirty: false, busy: false })
  assert.ok(!guards.some(state => state.dirty))
})

test('upstream download discloses sources and terms before one explicit install', async t => {
  const { element, button, calls } = await page(t, { path: '/plugins/mineru', plugins: [downloadable],
    respond: route => route === '/plugins/change' ? { taskId: 'install' }
      : { task: { taskId: 'install', pluginId: 'mineru', action: 'install', state: 'completed' } } })
  const agree = button('同意并下载')
  const description = element.ownerDocument.getElementById(agree.getAttribute('aria-describedby'))
  assert.match(description.textContent, /Python.org.*PyPI.*Hugging Face.*615\.24 MB.*本机解析/)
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
  assert.match(element.textContent, /still need internet access.*Python.org.*PyPI.*Hugging Face.*615\.24 MB.*parses documents locally/)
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

test('a missing Windows runtime offers the Microsoft download and lets the user retry on the same page', async t => {
  const url = 'https://aka.ms/vc14/vc_redist.x64.exe'
  const plugin = { ...downloadable, id: 'example', label: 'Example' }
  for (const desktop of [false, true]) {
    let attempts = 0
    const { element, button } = await page(t, { path: '/plugins/example', plugins: [plugin],
      desktop, lang: desktop ? 'en' : 'zh-CN', respond: route => {
        if (route === '/plugins/change') return { taskId: String(++attempts) }
        return { task: { taskId: String(attempts), action: 'install', pluginId: plugin.id,
          ...(attempts === 1 ? { state: 'failed', errorCode: 'WINDOWS_VC_RUNTIME_REQUIRED' } : { state: 'completed' }) } }
      } })
    const install = desktop ? 'Agree and download' : '同意并下载'
    assert.doesNotMatch(element.textContent, /Microsoft Visual C\+\+/)
    button(install).click()
    const alert = await until(() => element.querySelector('[role=alert]'))
    assert.equal(alert.textContent, desktop
      ? 'Install or repair the Microsoft Visual C++ Redistributable (x64), then try again. Windows may ask for administrator approval.'
      : '请先安装或修复 Microsoft Visual C++ 运行库 (x64)，然后重试。Windows 可能要求管理员确认。')
    if (desktop) {
      assert.equal(element.querySelector('a[href^="https:"]'), null)
      button('Copy Microsoft x64 runtime download link').click()
      const fallback = await until(() => element.querySelector('input[readonly]'))
      assert.equal(fallback.value, url)
    } else {
      assert.equal(element.querySelector('a[href="' + url + '"]').textContent, '从微软官网下载 x64 运行库')
    }
    assert.equal(attempts, 1)
    button(install).click()
    await until(() => element.textContent.includes(desktop ? 'Installation pending restart' : '重启后生效'))
    assert.equal(attempts, 2)
    assert.equal(element.querySelector('[role=alert]'), null)
  }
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

test('an installed update asks before downloading and describes same-engine adapter updates accurately', async t => {
  const plugin = { ...downloadable, installed: true, enabled: true, readiness: 'ready',
    version: '4.5.8', availableVersion: '4.5.8', actions: ['install', 'restore'], previousVersion: '4.5.8' }
  const { element, button, calls } = await page(t, { lang: 'en', path: '/plugins/mineru', plugins: [plugin],
    respond: route => route === '/plugins/change' ? { taskId: 'update' }
      : { task: { taskId: 'update', pluginId: 'mineru', action: 'install', state: 'completed' } } })
  assert.match(element.textContent, /adapter update is available for engine 4\.5\.8/i)
  assert.doesNotMatch(element.textContent, /4\.5\.8\s*[→-]\s*4\.5\.8|Python\.org/)
  assert.equal(button('Agree and download'), undefined)
  assert.equal(button('Reinstall plugin'), undefined)
  button('Update plugin').click()
  await until(() => button('Agree and download'))
  assert.match(element.textContent, /Older PDF documents may need the plugin version/)
  assert.match(element.textContent, /Python\.org.*PyPI.*Hugging Face/)
  assert.deepEqual(calls, [])
  button('Cancel').click()
  await until(() => button('Update plugin'))
  assert.equal(button('Agree and download'), undefined)
  button('Update plugin').click()
  await until(() => button('Agree and download'))
  button('Agree and download').click()
  await until(() => element.textContent.includes('Installation pending restart'))
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['/plugins/change',
    { id: 'mineru', action: 'install', confirm: true }])
})

test('a previous version is restored only after confirmation without download consent', async t => {
  const plugin = { ...downloadable, installed: true, enabled: true, readiness: 'ready',
    version: '4.5.8', previousVersion: '4.0.10', actions: ['install', 'restore'] }
  const { element, button, calls } = await page(t, { lang: 'en', path: '/plugins/mineru', plugins: [plugin],
    respond: route => route === '/plugins/change' ? { taskId: 'restore' }
      : { task: { taskId: 'restore', pluginId: 'mineru', action: 'restore', state: 'completed' } } })
  button('Use previous version').click()
  await until(() => button('Confirm previous version'))
  assert.match(element.textContent, /previous engine version 4\.0\.10.*Restart/)
  assert.equal(button('Agree and download'), undefined)
  assert.deepEqual(calls, [])
  button('Cancel').click()
  await until(() => button('Use previous version'))
  button('Use previous version').click()
  await until(() => button('Confirm previous version'))
  button('Confirm previous version').click()
  await until(() => element.textContent.includes('Previous version on restart'))
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['/plugins/change', { id: 'mineru', action: 'restore' }])
})

test('catalog and restore choice distinguish a previous adapter with the same engine version', async t => {
  const plugin = { ...downloadable, installed: true, enabled: true, readiness: 'ready',
    version: '4.5.8', availableVersion: '4.5.8', previousVersion: '4.5.8', actions: ['install', 'restore'] }
  const list = await page(t, { lang: 'en', plugins: [plugin] })
  assert.equal(list.element.querySelector('.plugin-status').textContent, 'Adapter update available')
  const detail = await page(t, { lang: 'en', path: '/plugins/mineru', plugins: [plugin] })
  detail.button('Use previous version').click()
  await until(() => detail.button('Confirm previous version'))
  assert.match(detail.element.textContent, /previous adapter for engine 4\.5\.8/)
  assert.doesNotMatch(detail.element.textContent, /4\.5\.8\s*[→-]\s*4\.5\.8/)
  assert.deepEqual(detail.calls, [])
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
  assert.equal(element.querySelector('input[type=file]'), null)
  button('重新安装插件').click()
  const input = await until(() => element.querySelector('input[type=file]'))
  const window = element.ownerDocument.defaultView
  Object.defineProperty(input, 'files', { value: [new window.File(['new'], 'replacement.tar')] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  const clear = await until(() => button('清除所选文件'))
  assert.doesNotMatch(element.textContent, /缺少所需文件/)
  clear.click()
  await until(() => button('取消'))
  button('取消').click()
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
