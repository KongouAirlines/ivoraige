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

test('ordinary translation is reachable, does not auto-send and saves manual text without a model', async t => {
  const { window } = new JSDOM(html, { url: 'http://localhost/#/translate', runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.TextEncoder = TextEncoder
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  const writes = [], document = { id: 'doc.1', title: 'Manual source', format: 'txt' },
    unit = { id: 'unit.1', sourceText: 'Manual source', translatable: true }, revision = { id: 'rev.1', text: '手写译文。', origin: 'human' }
  let draft = null, accepted = null
  window.fetch = async (value, options = {}) => {
    const path = value.split('?')[0], method = options.method ?? 'GET'
    const data = options.body ? JSON.parse(options.body) : undefined
    if (method !== 'GET') writes.push([method, path, data])
    let payload = { items: [], nextCursor: null }
    if (path === '/api/capabilities') payload = { features: ['documents', 'tasks'], inputFormats: ['txt'],
      operations: ['importDocument', 'getSettings'].map(id => ({ id, available: true })), settingsPages: [] }
    else if (path === '/api/settings/modelconfig') payload = { settings: { selected: null, previewDefault: null } }
    else if (path === '/api/documents/import') payload = { document }
    else if (path === '/api/documents/doc.1') payload = { document }
    else if (path === '/api/documents/doc.1/units') payload.items = [unit]
    else if (path === '/api/units/unit.1') {
      if (method === 'PATCH') { draft = revision; payload = { revision } }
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
  await until(() => draft)
  assert.equal(accepted, null)
  assert.deepEqual(writes.map(([method, path]) => [method, path]), [
    ['POST', '/api/documents/import'], ['PATCH', '/api/units/unit.1'],
  ])
  assert.equal(writes[1][2].text, '手写译文。')
  const accept = await until(() => [...page.querySelectorAll('button')].find(el => el.textContent === '接受此草稿' && !el.disabled))
  accept.click()
  await until(() => accepted)
  assert.deepEqual(writes[2].slice(0, 2), ['POST', '/api/revisions/rev.1/accept'])
})
