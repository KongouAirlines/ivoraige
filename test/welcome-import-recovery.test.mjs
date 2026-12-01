import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { unzipSync } from 'fflate'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
const task = { id: 'import.notes', kind: 'import', label: 'notes.txt', state: 'running' }

async function until(read) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail('Expected UI state was not reached')
}

function mount(t, hash, record, { saved, domain = 'test-domain' } = {}) {
  const dom = new JSDOM(html, {
    url: 'http://localhost/' + hash, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  if (saved) window.localStorage.setItem('ivoraige.focused-task.' + domain, saved)
  const imports = []
  window.fetch = async (url, options = {}) => {
    let value
    const path = String(url).split('?')[0]
    if (path === '/api/documents/import') {
      imports.push(JSON.parse(options.body))
      value = { taskId: record.id }
    } else if (path === '/api/capabilities') {
      value = { features: ['documents', 'tasks', 'workbench'], inputFormats: ['txt'], settingsPages: [] }
    } else if (path === '/api/tasks/' + record.id) value = { task: record }
    else value = { items: path === '/api/tasks' ? [record] : [], nextCursor: null }
    return { ok: true, status: 200, json: async () => value }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  return { window, doc: window.document, imports }
}

test('the shared welcome page loads the design kit and binds native controls in both themes', async t => {
  const { window, doc } = mount(t, '#/', task)
  const styles = [...doc.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href'))
  assert.deepEqual(styles, ['/assets/tokens.css', '/assets/controls.css', '/app.css'])
  const archive = await readFile(new URL('../docs/assets/0.1.x/ui/ivoraige-svg-kit.zip', import.meta.url))
  const kit = unzipSync(archive, { filter: entry => ['ui/tokens.css', 'ui/controls.css'].includes(entry.name) })
  for (const name of ['tokens.css', 'controls.css']) {
    const served = await readFile(new URL('../dist/web/assets/' + name, import.meta.url))
    assert.deepEqual(served, Buffer.from(kit['ui/' + name]))
  }
  const drop = await until(() => doc.querySelector('[data-ui="drop"]'))
  assert.ok(drop.querySelector('button[data-ui="primary"]'))
  assert.ok(doc.querySelector('.select-wrap select[data-ui="select"]'))
  assert.ok(doc.querySelector('[aria-label="导入选项"] .option input[data-ui="checkbox"]'))
  assert.ok(doc.querySelector('a[data-ui="navigation"].selected[aria-current="page"]'))
  assert.equal(doc.documentElement.dataset.theme, 'day')
  const button = doc.querySelector('button[data-ui="theme"]')
  button.click()
  await until(() => doc.documentElement.dataset.theme === 'night')
  assert.equal(window.localStorage.getItem('ivoraige.theme'), 'dark')
  button.click()
  await until(() => doc.documentElement.dataset.theme === 'day')
})

for (const route of ['#/', '#/documents']) {
  test('queued import from ' + route + ' opens its own recoverable task', async t => {
    const { window, doc, imports } = mount(t, route, task)
    const input = await until(() => doc.querySelector('input[type=file]')?.accept.includes('.txt') && doc.querySelector('input[type=file]'))
    doc.querySelector('[aria-label="导入选项"] input[type="checkbox"]').click()
    await delay(0)
    Object.defineProperty(input, 'files', { value: [new window.File(['Notes.'], 'notes.txt')] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await until(() => doc.querySelector('.task-reference')?.textContent.includes(task.id))
    assert.equal(window.location.hash, '#/tasks/' + task.id)
    assert.equal(imports.length, 1)
    assert.equal(imports[0].background, true)
    assert.equal(doc.querySelector('.task-detail a[href^="#/workbench/"]'), null)
    await until(() => window.localStorage.getItem('ivoraige.focused-task.test-domain') === task.id)

    const finished = { ...task, state: 'succeeded', result: { document: { id: 'real-document' } } }
    for (const nextHash of [window.location.hash, '#owner=' + 'z'.repeat(43)]) {
      const reopened = mount(t, nextHash, finished, { saved: task.id })
      await until(() => reopened.doc.querySelector('.task-card a[href="#/workbench/real-document"]'))
      assert.equal(reopened.window.location.hash, window.location.hash)
      assert.equal(reopened.imports.length, 0)
      assert.equal(reopened.window.history.state?.credential, undefined)
    }
  })
}

test('task bookmarks take precedence and recovery is scoped to the paired data domain', async t => {
  const failed = { ...task, state: 'failed', docId: 'uncommitted' }
  const legacy = mount(t, '#/tasks', failed, { saved: task.id })
  await until(() => legacy.doc.querySelector('.task-card'))
  assert.equal(legacy.window.location.hash, '#/tasks')
  assert.equal(legacy.doc.querySelector('.task-card a[href^="#/workbench/"]'), null)
  assert.doesNotMatch(legacy.doc.querySelector('.task-card').textContent, /正在解析源文件|恢复/)
  const other = mount(t, '', task, { saved: task.id, domain: 'different-domain' })
  await until(() => other.doc.querySelector('.welcome-upload'))
  assert.equal(other.window.location.hash, '')
  assert.equal(other.imports.length, 0)
})
