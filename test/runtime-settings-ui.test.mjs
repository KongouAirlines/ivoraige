import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { build } from 'esbuild'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import { setBrowserLanguages } from './fixtures/browser-owner.mjs'

const render = await build({
  stdin: { contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { RuntimeSettings } from './web/runtime-settings.jsx'
    const root = createRoot(document.getElementById('root'))
    const props = { api: window.settingsApi, onGuardChange: window.setGuard,
      ErrorBox: ({ message }) => <p role="alert">{message}</p> }
    window.renderSettings = (refreshKey = 0) => root.render(<RuntimeSettings {...props} refreshKey={refreshKey}/>)
    window.unmountSettings = () => root.unmount()
  `, resolveDir: import.meta.dirname + '/..', loader: 'jsx' },
  format: 'iife', bundle: true, write: false, plugins: [pinnedClientPlugin],
  define: { 'process.env.NODE_ENV': '"production"' },
})

async function until(condition) {
  for (let index = 0; index < 50; index++) {
    if (condition()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('runtime settings failed to settle')
}

const view = (overrideMs, revision) => ({ revision, translationTimeout: {
  overrideMs, effectiveMs: overrideMs ?? 120000, source: overrideMs === null ? 'built-in' : 'global',
  builtInMs: 120000, maximumMs: 2147483647,
} })

test('global runtime UI keeps conflicting draft, explicitly saves it, and restores built-in defaults', async t => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/#/settings/runtime', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  t.after(() => { window.unmountSettings?.(); window.close() })
  let settings = view(null, 1)
  let guard
  const submissions = []
  window.setGuard = value => { guard = value }
  window.settingsApi = async (path, options) => {
    assert.equal(path, '/settings/runtime')
    if (options?.method === 'PATCH') {
      const { timeoutMs, revision } = options.body
      submissions.push({ timeoutMs, revision })
      assert.equal(revision, settings.revision)
      settings = view(timeoutMs, revision + 1)
    }
    return { settings }
  }
  setBrowserLanguages(window, ['zh-CN'])
  window.eval(render.outputFiles[0].text)
  window.renderSettings()
  const doc = window.document
  await until(() => doc.querySelector('input'))
  const field = doc.querySelector('input')
  const button = label => [...doc.querySelectorAll('button')].find(item => item.textContent === label)
  const enter = value => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const timeoutLabel = value => new Intl.NumberFormat('zh-CN').format(value) + ' ms'
  assert.ok(doc.body.textContent.includes(timeoutLabel(120000)))
  assert.equal(button('保存').disabled, true)
  enter('2147483648')
  await until(() => guard?.dirty)
  assert.equal(button('保存').disabled, true)
  enter('4500')
  await until(() => !button('保存')?.disabled)
  assert.deepEqual(submissions, [])
  settings = view(3000, 2)
  window.renderSettings(1)
  await until(() => doc.body.textContent.includes('需重新读取'))
  assert.equal(field.value, '4500')
  assert.equal(button('保存').disabled, true)
  button('恢复内置默认').click()
  await until(() => field.value !== '4500')
  assert.equal(field.value, '')
  assert.equal(guard.dirty, true)
  assert.match(doc.body.textContent, /需重新读取/)
  assert.equal(button('保存').disabled, true)
  assert.deepEqual(submissions, [])
  button('重新读取并舍弃草稿').click()
  await until(() => field.value === '3000' && !guard?.dirty)
  enter('4500')
  await until(() => !button('保存')?.disabled)
  button('保存').click()
  await until(() => doc.body.textContent.includes(timeoutLabel(4500)) && !guard?.dirty)
  assert.deepEqual(submissions, [{ timeoutMs: 4500, revision: 2 }])
  button('恢复内置默认').click()
  await until(() => field.value === '' && guard?.dirty)
  assert.equal(submissions.length, 1)
  button('保存').click()
  await until(() => doc.body.textContent.includes(timeoutLabel(120000)) && !guard?.dirty)
  assert.deepEqual(submissions, [{ timeoutMs: 4500, revision: 2 }, { timeoutMs: null, revision: 3 }])
})
