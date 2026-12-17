import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')

async function until(read) {
  for (let i = 0; i < 200; i++) {
    const result = read()
    if (result) return result
    await delay(10)
  }
  assert.fail('Ordinary translation UI did not reach expected state')
}

for (const withDirect of [false, true]) test(`manual text saves and restores without a model (direct capability: ${withDirect})`, async t => {
  const { window } = new JSDOM(html, { url: 'http://localhost/#/translate', runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.TextEncoder = TextEncoder
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  const writes = [], document = { id: 'doc.1', title: 'Manual source', format: 'txt' },
    unit = { id: 'unit.1', sourceText: 'Manual source', translatable: true }, revision = { id: 'rev.1', text: '手写译文。', origin: 'human' }
  let draft = null, accepted = null
  const saveGate = Promise.withResolvers()
  t.after(() => saveGate.resolve())
  window.fetch = async (value, options = {}) => {
    const path = value.split('?')[0], method = options.method ?? 'GET'
    const data = options.body ? JSON.parse(options.body) : undefined
    if (method !== 'GET') writes.push([method, path, data])
    let payload = { items: [], nextCursor: null }
    if (path === '/api/capabilities') payload = { features: ['documents', 'tasks'], inputFormats: ['txt'],
      operations: ['importDocument', 'getSettings', ...(withDirect ? ['listDirectTranslationUnits'] : [])].map(id => ({ id, available: true })), settingsPages: [] }
    else if (path === '/api/settings/modelconfig') payload = { settings: { selected: null, previewDefault: null } }
    else if (path === '/api/documents/import') payload = { document }
    else if (path === '/api/documents/doc.1') payload = { document }
    else if (path === '/api/documents/doc.1/units') payload.items = [unit]
    else if (path === '/api/units/unit.1') {
      if (method === 'PATCH') { await saveGate.promise; draft = revision; payload = { revision } }
      else payload = { unit, draft, accepted }
    }
    else if (path === '/api/revisions/rev.1/accept') {
      accepted = revision; draft = null
      payload = { accepted }
    }
    return { ok: true, status: 200, json: async () => payload }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  const page = await until(() => window.document.querySelector('.ordinary-translation'))
  await until(() => window.document.querySelector('nav a[href="#/translate"]'))
  assert.equal(window.document.querySelector('nav a[href="#/tasks"]'), null)
  for (const [id, value] of [['#ordinary-source', 'Manual source'], ['#ordinary-result', '手写译文。']]) {
    const input = page.querySelector(id)
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    await until(() => input.value === value)
  }
  assert.deepEqual(writes, [])
  const save = await until(() => [...page.querySelectorAll('button')].find(el => el.textContent === '保存文本' && !el.disabled))
  save.click()
  await until(() => writes.some(([method]) => method === 'PATCH'))
  const leave = new window.CustomEvent('beforeunload', { cancelable: true, detail: {} })
  assert.equal(window.dispatchEvent(leave), false)
  assert.equal(leave.detail.busy, true, 'Native close must not offer discard while saving')
  saveGate.resolve()
  await until(() => draft)
  assert.equal(accepted, null)
  assert.deepEqual(writes.map(([method, path]) => [method, path]), [
    ['POST', '/api/documents/import'], ['PATCH', '/api/units/unit.1'],
  ])
  assert.equal(writes[1][2].text, '手写译文。')
  await until(() => window.document.querySelector('#ordinary-result:not(:disabled)')?.value === revision.text)
  const afterSave = new window.CustomEvent('beforeunload', { cancelable: true, detail: {} })
  assert.equal(window.dispatchEvent(afterSave), true)
  window.document.querySelector('nav a[href="#/"]').click()
  await until(() => !window.document.querySelector('#ordinary-result'))
  window.document.querySelector('nav a[href="#/translate"]').click()
  const restored = await until(() => window.document.querySelector('#ordinary-result:not(:disabled)'))
  assert.equal(restored.value, revision.text)
  assert.equal(writes.length, 2, 'restoring the draft must not submit a model job or accept it')
  const accept = await until(() => [...window.document.querySelectorAll('button')].find(el => el.textContent === '接受此草稿' && !el.disabled))
  accept.click()
  await until(() => accepted)
  assert.deepEqual(writes[2].slice(0, 2), ['POST', '/api/revisions/rev.1/accept'])
})

for (const exit of ['link', 'back']) {
  test(`unsaved translation survives canceling workspace exit via ${exit}`, async t => {
    const { window } = new JSDOM(html, { url: 'http://localhost/#/', runScripts: 'outside-only', pretendToBeVisual: true })
    const { document } = window
    t.after(() => window.close())
    window.structuredClone = structuredClone
    window.TextEncoder = TextEncoder
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    window.EventSource = class { addEventListener() {} close() {} }
    window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
    window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
    window.fetch = async url => {
      const path = String(url).split('?')[0]
      const payload = path === '/api/capabilities'
        ? { features: ['documents', 'tasks'], inputFormats: ['txt'], operations: [], settingsPages: [] }
        : { items: [], nextCursor: null }
      return { ok: true, status: 200, json: async () => payload }
    }
    let confirms = 0
    let discard = false
    window.confirm = () => { confirms++; return discard }
    mockOwnerSession(window)
    window.eval(bundle)
    ;(await until(() => document.querySelector('nav a[href="#/translate"]'))).click()
    const node = await until(() => document.querySelector('#ordinary-source:not(:disabled)'))
    const input = async (element, value) => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(element, value)
      element.dispatchEvent(new window.Event('input', { bubbles: true }))
      // A controlled rerender must commit the input before issuing another navigation.
      await delay(30)
      assert.equal(element.value, value)
    }
    await input(node, 'An unsaved sentence.')
    await input(document.querySelector('#ordinary-result'), '一段未保存的译文。')

    if (exit === 'link') {
      document.querySelector('a[href="#/settings"]').click()
      await until(() => document.querySelector('dialog[open]'))
      assert.equal(confirms, 0)
      window.history.back()
      await until(() => window.location.hash === '#/translate' && !document.querySelector('dialog[open]'))
      assert.equal(document.querySelector('#ordinary-source'), node)
    }

    const leave = () => exit === 'link'
      ? document.querySelector('nav a[href="#/"]').click()
      : window.history.back()
    leave()
    await until(() => confirms === 1 && window.location.hash === '#/translate')
    assert.equal(document.querySelector('#ordinary-source').value, 'An unsaved sentence.')
    assert.equal(document.querySelector('#ordinary-result').value, '一段未保存的译文。')

    discard = true
    leave()
    await until(() => confirms === 2 && !document.querySelector('#ordinary-source'))
    ;(await until(() => document.querySelector('nav a[href="#/translate"]'))).click()
    assert.equal((await until(() => document.querySelector('#ordinary-source'))).value, '')
    assert.equal(confirms, 2)
  })
}
