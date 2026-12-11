import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('UI did not reach expected state')
}
test('Chinese PDF selection uploads its declared language and can be selected again in English', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => dom.window.close())
  const { window } = dom, imports = []
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  const project = { id: 'p-test', title: 'PDF project', updatedAt: '2026-12-01T00:00:00Z' }
  window.fetch = async (url, options = {}) => {
    const path = String(url).replace(/^\/api/, '').split('?')[0]
    if (path === '/documents/import') {
      imports.push(JSON.parse(options.body))
      return { ok: false, status: 503, json: async () => ({ error: { message: 'Synthetic server stop after observing upload' } }) }
    }
    const data = path === '/capabilities'
      ? { features: ['documents', 'tasks', 'projects'], settingsPages: [], inputFormats: ['pdf'], components: {} }
      : { items: path === '/projects' ? [project] : [], nextCursor: null }
    return { ok: true, status: 200, json: async () => data }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  await until(() => window.document.querySelector('input[type=file]')?.accept.includes('.pdf'))
  const input = window.document.querySelector('input[type=file]')
  const file = new window.File(['%PDF-synthetic'], 'synthetic.pdf', { type: 'application/pdf' })
  // Model the native picker: choosing the same non-cleared value produces no change event.
  let selected = ''
  Object.defineProperty(input, 'value', { configurable: true, get: () => selected, set: value => { selected = value } })
  function choose(candidate = file) {
    if (selected === candidate.name) return
    selected = candidate.name
    Object.defineProperty(input, 'files', { configurable: true, value: [candidate] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  async function confirmUpload(lang) {
    await until(() => window.document.querySelector('.upload-language select'))
    if (lang) {
      const language = window.document.querySelector('.upload-language select')
      language.value = lang
      language.dispatchEvent(new window.Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    const selectProject = [...window.document.querySelectorAll('.upload-options select')]
      .find(select => select.querySelector('option[value="' + project.id + '"]'))
    assert.equal(window.document.querySelector('.upload-confirm button').disabled, true, 'cannot submit without a project')
    selectProject.value = project.id
    selectProject.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => !window.document.querySelector('.upload-confirm button').disabled)
    window.document.querySelector('.upload-confirm button').click()
  }
  choose()
  await until(() => window.document.querySelector('.upload-language select'))
  assert.deepEqual(imports, [], 'choosing a file must not start import')
  await confirmUpload('zh')
  await until(() => imports.length === 1)
  assert.equal(imports[0].language, 'zh')
  assert.equal(imports[0].projectId, project.id)
  await until(() => window.document.body.textContent.includes('Synthetic server stop'))
  assert.equal(input.value, '', 'failed selection must release native picker value')
  choose()
  await confirmUpload('en')
  await until(() => imports.length === 2)
  assert.equal(imports[1].language, 'en')
  assert.equal(imports[1].title, file.name)
  await until(() => window.document.body.textContent.includes('Synthetic server stop'))
  assert.equal(input.value, '')
  choose()
  await confirmUpload()
  await until(() => imports.length === 3)
  await until(() => input.value === '')
  choose(new window.File([new Uint8Array(8 * 1024 * 1024)], 'oversized.pdf', { type: 'application/pdf' }))
  await confirmUpload()
  await until(() => window.document.body.textContent.includes('超过当前接口的 7 MB'))
  assert.equal(imports.length, 3)
  assert.equal(input.value, '', 'early validation must release native picker value')
})
