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

test('two PDF sources use the preferred parser or the explicit choice, and large files use the binary transport', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => dom.window.close())
  const { window } = dom, imports = []
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  window.fetch = async (url, options) => {
    const path = String(url).replace(/^\/api/, '').split('?')[0]
    if (path === '/documents/import') {
      imports.push(options)
      return { ok: false, status: 503, json: async () => ({ error: { message: 'Observed' } }) }
    }
    const data = path === '/capabilities' ? {
      features: ['documents', 'tasks', 'projects'], settingsPages: [], inputFormats: ['pdf', 'txt'],
      resourceLimits: { binaryImportBytes: 9 * 1024 * 1024 },
      plugins: [
        { id: 'other', category: 'PDF', label: 'Other', enabled: true, readiness: 'unavailable' },
        { id: 'babeldoc', category: 'PDF', label: 'BabelDOC', enabled: true, readiness: 'ready' },
        { id: 'mineru', category: 'PDF', label: 'MinerU', enabled: true, readiness: 'unchecked', preferredForImport: true,
          parseModes: [{ id: 'basic', label: 'Basic · Tables and formulas' }, { id: 'flash', label: 'Flash · Quick parsing' }] },
      ],
    } : { items: path === '/projects' ? [{ id: 'project-a', title: 'Archive', updatedAt: '2026-12-01T00:00:00Z' }] : [] }
    return { ok: true, status: 200, json: async () => data }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  const find = selector => window.document.querySelector(selector)
  await until(() => find('input[type=file]'))
  const choose = async (file, pick, mode) => {
    const input = find('input[type=file]')
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => find('.upload-pending-file')?.textContent === file.name)
    const source = find('.upload-parser select')
    if (file.name.endsWith('.pdf')) {
      assert.equal(source.options.length, 2)
      if (pick) {
        source.value = pick
        source.dispatchEvent(new window.Event('change', { bubbles: true }))
      } else assert.equal(source.value, 'mineru')
      await until(() => pick === 'babeldoc' ? !find('.upload-mode select') : find('.upload-mode select')?.value === 'basic')
      const modeSelect = find('.upload-mode select')
      if (pick === 'babeldoc') assert.equal(modeSelect, null)
      else {
        assert.equal(modeSelect.options.length, 2)
        assert.deepEqual([...modeSelect.options].map(option => option.textContent), ['Basic · 表格与公式', 'Flash · 快速解析'])
        assert.equal(modeSelect.value, 'basic')
        if (mode) {
          modeSelect.value = mode
          modeSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
        }
      }
    } else { assert.equal(source, null); assert.equal(find('.upload-mode select'), null) }
    const project = find('option[value=project-a]').parentNode
    project.value = 'project-a'
    project.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => !find('.upload-confirm button').disabled)
    find('.upload-confirm button').click()
    if (file.size <= 9 * 1024 * 1024) await until(() => window.document.body.textContent.includes('Observed'))
  }
  const large = new window.File([new Uint8Array(8 * 1024 * 1024)], '潮位表.pdf')
  await choose(large)
  await until(() => imports.length === 1)
  const upload = imports[0]
  assert.equal(upload.body, large)
  assert.equal(upload.headers.get('Content-Type'), 'application/octet-stream')
  const metadata = JSON.parse(decodeURIComponent(upload.headers.get('X-Ivoraige-Import')))
  assert.equal(metadata.title, large.name)
  assert.equal(metadata.adapterId, 'mineru')
  assert.equal(metadata.parseMode, 'basic')
  assert.equal(metadata.projectId, 'project-a')
  assert.ok(!('contentBase64' in metadata))
  await choose(new window.File(['%PDF-synthetic'], 'alternate.pdf'), 'babeldoc')
  await until(() => imports.length === 2)
  assert.equal(JSON.parse(imports[1].body).adapterId, 'babeldoc')
  assert.ok(!('parseMode' in JSON.parse(imports[1].body)))
  await choose(new window.File(['%PDF-synthetic'], 'fast.pdf'), 'mineru', 'flash')
  await until(() => imports.length === 3)
  assert.equal(JSON.parse(imports[2].body).adapterId, 'mineru')
  assert.equal(JSON.parse(imports[2].body).parseMode, 'flash')
  await choose(new window.File(['hello'], 'plain.txt'))
  await until(() => imports.length === 4)
  assert.ok(!('adapterId' in JSON.parse(imports[3].body)))
  assert.ok(!('parseMode' in JSON.parse(imports[3].body)))
  await choose(new window.File([new Uint8Array(9 * 1024 * 1024 + 1)], 'beyond.pdf'), 'mineru')
  await until(() => window.document.body.textContent.includes('9 MiB 上传上限'))
  assert.equal(imports.length, 4)
})

test('one PDF parser offers modes before direct file selection and a drop uses the selected mode', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/#/projects/project-a', runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(() => dom.window.close())
  const { window } = dom, imports = []
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  window.fetch = async (url, options = {}) => {
    const path = String(url).replace(/^\/api/, '').split('?')[0]
    if (path === '/documents/import') {
      imports.push(JSON.parse(options.body))
      return { ok: false, status: 503, json: async () => ({ error: { message: 'Observed' } }) }
    }
    const data = path === '/capabilities' ? {
      features: ['documents', 'tasks', 'projects'], inputFormats: ['pdf', 'txt', 'md'], settingsPages: [],
      operations: [{ id: 'importDocument', available: true }],
      plugins: [{ id: 'pdf-only', category: 'PDF', label: 'PDF source', enabled: true, readiness: 'ready',
        parseModes: [{ id: 'basic', label: 'Basic · Tables and formulas' }, { id: 'flash', label: 'Flash · Quick parsing' }] }],
    } : path === '/projects/project-a'
      ? { project: { id: 'project-a', title: 'Archive' } }
      : { items: [] }
    return { ok: true, status: 200, json: async () => data }
  }
  mockOwnerSession(window, { languages: ['en-US'] })
  window.eval(bundle)
  const find = selector => window.document.querySelector(selector)
  await until(() => find('.upload-mode select'))
  assert.equal(find('.upload-parser select'), null, 'one parser needs no parser selector')
  assert.equal(find('.upload-mode select').value, 'basic')
  const mode = find('.upload-mode select')
  mode.value = 'flash'
  mode.dispatchEvent(new window.Event('change', { bubbles: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
  const drop = file => {
    const event = new window.Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } })
    find('[data-ui="drop"]').dispatchEvent(event)
  }
  drop(new window.File(['%PDF-synthetic'], 'dropped.pdf', { type: 'application/pdf' }))
  await until(() => imports.length === 1)
  assert.equal(imports[0].adapterId, 'pdf-only')
  assert.equal(imports[0].parseMode, 'flash')
  await until(() => window.document.body.textContent.includes('Observed'))
  drop(new window.File(['plain text'], 'notes.md', { type: 'text/markdown' }))
  await until(() => imports.length === 2)
  assert.ok(!('adapterId' in imports[1]))
  assert.ok(!('parseMode' in imports[1]))
})
