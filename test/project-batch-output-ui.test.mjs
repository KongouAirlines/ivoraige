import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const result = await build({ stdin: {
  contents: `import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { ProjectBatchOutput } from './web/project-batch-output.jsx'
    import { bootstrapOwnerSession } from './web/host-session.mjs'
    void bootstrapOwnerSession().then(() =>
      createRoot(document.getElementById('root')).render(<ProjectBatchOutput {...window.fixture} />))`,
  loader: 'jsx', resolveDir: resolve(import.meta.dirname, '..'),
}, bundle: true, platform: 'browser', write: false, outdir: 'dist', plugins: [pinnedClientPlugin], logLevel: 'silent' })
const bundle = result.outputFiles.find(file => file.path.endsWith('.js')).text
const projectId = 'project.one'
const documents = [
  { id: 'doc.a', title: 'First', projectId, availableOutputs: ['md', 'json'] },
  { id: 'doc.b', title: 'Second', projectId, availableOutputs: ['md'] },
  { id: 'doc.foreign', title: 'Not a member', projectId: 'project.other', availableOutputs: ['md'] },
]
const tasks = [
  { id: 'task.latest', mode: 'direct', state: 'succeeded', docId: 'doc.a', projectId, targetLang: 'zh-CN' },
  { id: 'task.old', mode: 'direct', state: 'succeeded', docId: 'doc.a', projectId, targetLang: 'ja' },
  { id: 'task.failed', mode: 'direct', state: 'failed', docId: 'doc.a', projectId, targetLang: 'zh-CN' },
  { id: 'task.other', mode: 'direct', state: 'succeeded', docId: 'doc.a', projectId: 'project.other', targetLang: 'ja' },
]

async function until(read) {
  for (let count = 0; count < 150; count++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail('Expected batch export UI state was not reached')
}

async function mount(t, { rejectSecond = false, canExport = true } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/#/projects/project.one', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const calls = []
  let refreshed = 0
  const response = (body, ok = true) => ({ ok, status: ok ? 200 : 409, json: async () => body })
  t.after(() => window.close())
  window.AbortController = AbortController
  window.fetch = async (url, request) => {
    const path = String(url)
    calls.push({ path, method: request.method, body: request.body ? JSON.parse(request.body) : undefined })
    if (path.startsWith('/api/documents/doc.a/direct-translations/task.old/units')) {
      return response({ targetLang: 'ja', outputFormats: ['md'] })
    }
    if (path === '/api/documents/doc.b/export' && rejectSecond)
      return response({ error: { code: 'CONFLICT', message: 'An export is already active' } }, false)
    if (path === '/api/documents/doc.a/export' || path === '/api/documents/doc.b/export') {
      const id = path.split('/')[3]
      return response({ taskId: 'export.' + id, snapshotId: 'snapshot.' + id })
    }
    throw new Error('Unexpected batch request: ' + path)
  }
  mockOwnerSession(window, { languages: ['en'] })
  window.fixture = { projectId, documents, tasks, canExport, supportsCurrent: true, onAdmitted: () => { refreshed++ } }
  window.eval(bundle)
  const doc = window.document
  if (canExport) {
    const details = await until(() => doc.querySelector('.project-batch-output'))
    assert.equal(details.querySelector('form'), null)
    details.open = true
    await until(() => details.querySelector('form'))
  }
  const all = selector => [...doc.querySelectorAll(selector)]
  const input = row => all('.project-batch-files input[type="checkbox"]')[row]
  const within = row => all('form .project-batch-files li')[row]
  const button = () => doc.querySelector('form button[type=submit]')
  function choose(select, value) {
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  const setMode = value => choose(doc.querySelector('form select'), value)
  return { doc, calls, all, input, within, button, choose, setMode, refreshCount: () => refreshed }
}

test('batch submits source exports separately, reports partial failure, and never sends a language or translates', async t => {
  const f = await mount(t, { rejectSecond: true })
  assert.equal(f.input(2), undefined)
  f.input(0).click()
  f.input(1).click()
  await until(() => !f.button().disabled)
  f.button().click()
  await until(() => f.refreshCount() === 1 && f.doc.body.textContent.includes('An export is already active'))
  assert.deepEqual(f.calls, [
    { path: '/api/documents/doc.a/export', method: 'POST', body: { contentMode: 'source', outputs: [{ format: 'md' }] } },
    { path: '/api/documents/doc.b/export', method: 'POST', body: { contentMode: 'source', outputs: [{ format: 'md' }] } },
  ])
  assert.equal(f.doc.querySelectorAll('a[href*="#/projects/project.one/tasks/"]').length, 1)
  assert.equal(f.button().disabled, true, 'a second click must not resubmit the successful file')
})

for (const mode of ['accepted-translation', 'current-translation']) {
  test(`batch ${mode} export requires the user to choose the target language`, async t => {
    const f = await mount(t)
    f.input(0).click()
    f.setMode(mode)
    const select = await until(() => [...f.doc.querySelectorAll('form select')].find(el => el.required))
    assert.equal(f.button().disabled, true)
    f.choose(select, 'zh')
    await until(() => !f.button().disabled)
    f.button().click()
    await until(() => f.refreshCount() === 1)
    assert.deepEqual(f.calls.map(call => call.body), [{ contentMode: mode, targetLang: 'zh', outputs: [{ format: 'md' }] }])
  })
}

test('batch direct export requires an exact succeeded scoped run and validates that run’s format', async t => {
  const f = await mount(t)
  f.input(0).click()
  f.setMode('direct-translation')
  const select = await until(() => f.within(0).querySelector('select[required]'))
  assert.deepEqual([...select.options].map(o => o.value), ['', 'task.latest', 'task.old'])
  assert.equal(f.input(1).disabled, true)
  assert.equal(f.button().disabled, true)
  f.choose(select, 'task.old')
  await until(() => !f.button().disabled)
  f.button().click()
  await until(() => f.refreshCount() === 1)
  assert.deepEqual(f.calls, [
    { path: '/api/documents/doc.a/direct-translations/task.old/units?limit=1', method: 'GET', body: undefined },
    { path: '/api/documents/doc.a/export', method: 'POST', body: {
      contentMode: 'direct-translation', translationTaskId: 'task.old', targetLang: 'ja', outputs: [{ format: 'md' }],
    } },
  ])
})

test('batch export makes no requests or placeholder controls without an installed export capability', async t => {
  const f = await mount(t, { canExport: false })
  await delay(50)
  assert.equal(f.doc.querySelector('.project-batch-output'), null)
  assert.deepEqual(f.calls, [])
})
