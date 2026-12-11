import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import { setBrowserLanguages } from './fixtures/browser-owner.mjs'

const { outputFiles } = await build({
  stdin: {
    contents: `import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { PluginCatalog } from './web/plugin-catalog.jsx'
      createRoot(document.querySelector('#root')).render(React.createElement(PluginCatalog, window.fixture))`,
    loader: 'jsx', resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true, write: false, plugins: [pinnedClientPlugin], loader: { '.css': 'empty' },
})

const babeldoc = { id: 'babeldoc', label: 'BabelDOC', category: 'pdf', description: '原生文本 PDF',
  installed: true, enabled: false, readiness: 'unavailable', installable: true, installMethods: ['local'] }
const mineru = { id: 'mineru', label: 'MinerU', category: 'pdf', description: '解析结构与图表',
  installed: true, enabled: true, readiness: 'configured', installable: false, unavailableReason: '缺少模型资源' }

async function setup(t, { path, plugins = [babeldoc, mineru], status = {} } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/', pretendToBeVisual: true, runScripts: 'outside-only',
  })
  t.after(() => window.close())
  const calls = []
  const guards = []
  window.fixture = { path, capabilities: { plugins, features: ['component-installation'] },
    onGuardChange: value => guards.push(value), api: async (route, options) => {
      calls.push([route, options])
      return { installed: { version: 'v0.1.0' }, restartRequired: true,
        repository: 'https://example.com/retired-source', credentialConfigured: true, ...status }
    } }
  setBrowserLanguages(window, ['zh-CN'])
  window.eval(outputFiles[0].text)
  const element = await until(() => window.document.querySelector('.plugin-catalog'))
  return { window, element, calls, guards }
}

async function until(read) {
  for (let i = 0; i < 80; i++) {
    const value = read()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Plugin page did not reach expected state')
}

test('catalog entries come from the host and distinguish installation, enablement and readiness', async t => {
  const third = { id: 'more/example', label: 'Announced adapter', category: 'Formats', description: 'Another descriptor',
    readiness: 'unavailable' }
  const { element, calls } = await setup(t, { plugins: [babeldoc, mineru, third] })
  assert.deepEqual([...element.querySelectorAll('li a')].map(a => [a.getAttribute('href'), a.textContent]), [
    ['#/plugins/babeldoc', 'BabelDOC'], ['#/plugins/mineru', 'MinerU'], ['#/plugins/more%2Fexample', 'Announced adapter'],
  ])
  const values = [...element.querySelectorAll('li')].map(li => [...li.querySelectorAll('dd')].map(dd => dd.textContent))
  assert.deepEqual(values, [
    ['已安装', '未启用', '不可用'], ['已安装', '已启用', '已配置，尚未验证'], ['未知', '未知', '不可用'],
  ])
  assert.deepEqual(calls, [])
})

test('MinerU detail reports the real blocker and offers no unimplemented installation or lifecycle', async t => {
  const { element, calls } = await setup(t, { path: '/plugins/mineru?from=project' })
  assert.equal(element.querySelector('h2').textContent, 'MinerU')
  assert.match(element.textContent, /缺少模型资源/)
  assert.match(element.textContent, /没有此插件的在线安装入口/)
  assert.equal(element.querySelector('input, button'), null)
  assert.deepEqual(calls, [])
})

test('BabelDOC detail keeps explicit local recovery but never displays temporary source or token', async t => {
  const { element, calls } = await setup(t, { path: '/plugins/babeldoc' })
  await until(() => element.textContent.includes('v0.1.0'))
  assert.match(element.textContent, /手动重启服务/)
  assert.match(element.textContent, /从本地包安装/)
  assert.doesNotMatch(element.textContent, /retired-source|发布源地址|访问令牌|检查可用版本/)
  assert.equal(element.querySelector('input[type=password], input[readonly]'), null)
  assert.deepEqual(calls, [['/components', undefined]])
})

test('unsaved local manifest path participates in the shared leave guard without fetching or installing', async t => {
  const { window, element, calls, guards } = await setup(t, { path: '/plugins/babeldoc' })
  const input = element.querySelector('input[placeholder="填写运行服务的电脑上的完整路径"]')
  assert.ok(input)
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, '/srv/packages/components-manifest.json')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await until(() => guards.at(-1)?.dirty)
  assert.equal(guards.at(-1).busy, false)
  assert.deepEqual(calls, [['/components', undefined]])
})
