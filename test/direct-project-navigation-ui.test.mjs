import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
const project = { id: 'project.a', title: 'Book' }
const document = { id: 'book', title: 'Book draft', language: 'en', projectId: project.id, translatableCount: 2,
  format: 'md', unitCount: 2, availableOutputs: ['md'] }
const translation = { id: 'translation.1', kind: 'translate', mode: 'direct', docId: document.id,
  projectId: project.id, targetLang: 'zh-CN', state: 'succeeded', progress: { total: 2, done: 2 } }
const prefix = '#/projects/project.a/documents/book'
const operations = ['translate', 'listTasks', 'listDirectTranslationUnits', 'exportDocument', 'listArtifacts', 'resumeTask', 'cancelTask']
async function until(read) {
  for (let i = 0; i < 200; i++) { const value = read(); if (value) return value; await delay(10) }
  assert.fail('Project direct-translation state was not reached')
}
function mount(t, hash, initialState = 'succeeded', { stream = false, sourceLanguage = 'en', historicalFormat } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/' + hash, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const listeners = new Map()
  const subscription = { subscriptionId: 'same-host', generation: 'fixture', scope: {} }
  const send = (event, value) => listeners.get(event)?.({ data: JSON.stringify(value) })
  window.EventSource = class {
    constructor() {
      if (stream) queueMicrotask(() => send('state.ready', { ...subscription, barrierRevision: 0 }))
    }
    addEventListener(type, callback) { listeners.set(type, callback) }
    close() { listeners.clear() }
  }
  const reads = [], writes = []
  let exported = false, state = initialState, revision = 0
  let historical = { id: 'existing.1', title: 'Existing file', format: historicalFormat }
  const reply = data => ({ ok: true, status: 200, json: async () => data })
  window.fetch = async (url, options = {}) => {
    const path = String(url).split('?')[0]
    if ((options.method ?? 'GET') === 'GET') reads.push(path)
    else writes.push([path, options.body ? JSON.parse(options.body) : null])
    if (path === '/api/capabilities') return reply({ features: ['projects', 'documents', 'workbench', 'tasks'],
      operations: [...operations, ...(historicalFormat ? ['addProjectDocument'] : [])].map(id => ({ id, available: true })) })
    if (path === '/api/state') return reply({ ...subscription, stateRevision: revision,
      state: { tasks: [{ id: translation.id, state }] } })
    if (path === '/api/projects') return reply({ items: [project] })
    if (path === '/api/tasks/historical.1') return reply({ task: { id: 'historical.1', label: 'Old import',
      kind: 'import', state: 'succeeded', result: { document: { id: historical.id } }, createdAt: '2026-12-08T00:00:00Z' } })
    if (path === '/api/documents/existing.1') return reply({ document: historical })
    if (historicalFormat && path === '/api/projects/project.a/documents' && options.method === 'POST') {
      historical = { ...historical, projectId: project.id }
      return reply({ document: historical })
    }
    if (path === '/api/projects/project.a') return reply({ project })
    if (path === '/api/projects/project.a/documents') return reply({ items: [document] })
    if (path === '/api/documents/book') return reply({ document: { ...document, language: sourceLanguage } })
    if (path === '/api/documents/book/translate') return reply({ taskId: translation.id })
    if (path === '/api/projects/project.a/tasks/translation.1') return reply({ task: { ...translation, state } })
    if (path === '/api/tasks/translation.1/resume') { state = 'succeeded'; return reply({}) }
    if (path === '/api/documents/book/direct-translations/translation.1/units') return reply({ outputFormats: ['md'], items: [
      { unit: { id: 'u.1', order: 0, sourceText: 'First paragraph.' }, text: '第一段。', decision: { type: 'replace' } },
      { unit: { id: 'u.2', order: 1, sourceText: 'Second paragraph.' }, text: '第二段。', decision: { type: 'replace' } },
    ] })
    if (path === '/api/documents/book/export') return reply({ taskId: 'export.1' })
    if (path === '/api/projects/project.a/tasks/export.1') {
      exported = true
      return reply({ task: { id: 'export.1', state: 'succeeded' } })
    }
    if (path === '/api/documents/book/artifacts') return reply({ items: exported
      ? [{ id: 'artifact', translationTaskId: translation.id, format: 'md', createdAt: '2026-12-08T00:00:00Z' }] : [] })
    return reply({ items: [] })
  }
  mockOwnerSession(window)
  window.eval(bundle)
  return { doc: window.document, window, reads, writes,
    externalState(value) {
      state = value
      send('state.invalidated', { ...subscription, stateRevision: ++revision })
    },
  }
}
function select(window, element, value) {
  element.value = value
  element.dispatchEvent(new window.Event('change', { bubbles: true }))
}
const button = (doc, name) => [...doc.querySelectorAll('button')].find(el => el.textContent.trim() === name)

test('project document defaults to direct translation and exports that exact task with no acceptance', async t => {
  const { doc, window, writes } = mount(t, '#/projects/project.a')
  const link = await until(() => doc.querySelector('.doc-card'))
  assert.equal(link.getAttribute('href'), prefix)
  link.click()
  const run = await until(() => {
    const run = button(doc, '翻译全文')
    return run && !run.disabled && run
  })
  run.click()
  await until(() => window.location.hash === prefix + '?task=translation.1' &&
    doc.querySelector('[aria-label="第 2 段译文"]'))
  assert.equal(doc.querySelector('[aria-label="第 1 段译文"]').textContent, '第一段。')
  assert.equal(doc.querySelector('[aria-label="第 2 段译文"]').textContent, '第二段。')
  assert.doesNotMatch(doc.querySelector('.direct-document-translation').textContent, /草稿|接受/)
  const output = await until(() => button(doc, '导出译文'))
  output.click()
  await until(() => doc.querySelector('a[href="/api/artifacts/artifact/download"]'))
  assert.deepEqual(writes.filter(([path]) => path.startsWith('/api/documents/')), [
    ['/api/documents/book/translate', { targetLang: 'zh-CN', mode: 'direct' }],
    ['/api/documents/book/export', { contentMode: 'direct-translation', translationTaskId: translation.id,
      targetLang: 'zh-CN', outputs: [{ format: 'md' }] }],
  ])
  const reopened = mount(t, prefix + '?task=translation.1')
  await until(() => reopened.doc.querySelector('[aria-label="第 2 段译文"]'))
  assert.equal(reopened.writes.filter(([path]) => path.startsWith('/api/documents/')).length, 0)
})

test('a different project cannot open the direct result via its document or task link', async t => {
  const { doc, reads } = mount(t, '#/projects/not-owner/documents/book?task=translation.1')
  await until(() => doc.querySelector('[role=alert]')?.textContent.includes('不属于当前项目'))
  assert.equal(doc.querySelector('.direct-document-translation'), null)
  assert.ok(!reads.some(path => path.includes('translation.1')))
})

test('a paused direct task resumes in place instead of spawning another run', async t => {
  const { doc, writes } = mount(t, prefix + '?task=translation.1', 'paused')
  const resume = await until(() => button(doc, '继续原任务'))
  assert.equal(button(doc, '翻译全文').disabled, true)
  assert.ok(button(doc, '取消'))
  resume.click()
  await until(() => doc.querySelector('[aria-label="第 2 段译文"]'))
  assert.deepEqual(writes.filter(([path]) => path.startsWith('/api/tasks/') || path.startsWith('/api/documents/')),
    [['/api/tasks/translation.1/resume', {}]])
})

test('an owner event updates a failed direct task resumed in another window', async t => {
  const { doc, reads, writes, externalState } = mount(t, prefix + '?task=translation.1', 'failed', { stream: true })
  await until(() => button(doc, '继续原任务'))
  const stateRead = '/api/state'
  const taskRead = '/api/projects/project.a/tasks/translation.1'
  assert.ok(reads.includes(stateRead))
  const stateReads = reads.filter(path => path === stateRead).length
  const taskReads = reads.filter(path => path === taskRead).length
  externalState('failed') // An unrelated owner invalidation leaves this task unchanged.
  await until(() => reads.filter(path => path === stateRead).length > stateReads)
  await delay(50)
  assert.equal(reads.filter(path => path === taskRead).length, taskReads)
  externalState('running')
  await until(() => !button(doc, '继续原任务') && button(doc, '取消'))
  externalState('succeeded')
  await until(() => doc.querySelector('[aria-label="第 2 段译文"]'))
  assert.deepEqual(writes, [], 'following cross-window progress must not submit or resume locally')
})

test('a paused run still notices external completion when the owner stream is unavailable', async t => {
  const { doc, writes, externalState } = mount(t, prefix + '?task=translation.1', 'paused')
  await until(() => button(doc, '继续原任务'))
  externalState('succeeded')
  await until(() => doc.querySelector('[aria-label="第 2 段译文"]'))
  assert.deepEqual(writes, [])
})


for (const sourceLanguage of ['zh', 'zh-CN', 'zh-Hans']) {
  test(`an imported ${sourceLanguage} document needs an explicit target before it can run, and traditional Chinese is allowed`, async t => {
    const { doc, window, writes } = mount(t, prefix, 'succeeded', { sourceLanguage })
    const run = await until(() => button(doc, '翻译全文'))
    const target = doc.querySelector('.direct-document-actions select')
    assert.equal(target.value, '')
    assert.equal(run.disabled, true)
    run.click()
    assert.deepEqual(writes, [])
    if (sourceLanguage !== 'zh') {
      select(window, target, 'zh-CN')
      await until(() => doc.querySelector('.direct-document-translation').textContent.includes('目标语言需与原文不同。'))
      assert.equal(run.disabled, true)
    }
    select(window, target, 'zh-TW')
    await until(() => !run.disabled)
    run.click()
    await until(() => window.location.hash === prefix + '?task=translation.1' &&
      doc.querySelector('[aria-label="第 2 段译文"]'))
    assert.deepEqual(writes, [['/api/documents/book/translate', { targetLang: 'zh-TW', mode: 'direct' }]])
  })
}

for (const historicalFormat of ['pdf', 'txt']) {
  test(`a historical unassigned ${historicalFormat} import can join a project without importing again`, async t => {
    const { doc, window, writes } = mount(t, '#/tasks/historical.1', 'succeeded', { historicalFormat })
    const picker = await until(() => {
      const picker = doc.querySelector('.project-document-join select')
      return picker?.querySelector('option[value="project.a"]') && picker
    })
    assert.equal(doc.querySelector('nav a[href="#/documents"]'), null)
    assert.deepEqual(writes, [])
    select(window, picker, project.id)
    const add = await until(() => doc.querySelector('.project-document-join button:not(:disabled)'))
    add.click()
    await until(() => doc.querySelector('.task-card a[href="#/projects/project.a/documents/existing.1"]'))
    assert.deepEqual(writes, [['/api/projects/project.a/documents', { docId: 'existing.1' }]])
  })
}
