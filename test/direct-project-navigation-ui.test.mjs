import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mockOwnerSession, setBrowserLanguages } from './fixtures/browser-owner.mjs'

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
function mount(t, hash, initialState = 'succeeded', { stream = false, sourceLanguage = 'en', historicalFormat, directHistory = [],
  reviewDrafts = new Map(), storedReview, languages, run = translation, directPage, currentPage, taskDetails, batchSupport = true } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/' + hash, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const listeners = new Map()
  const subscription = { subscriptionId: 'same-host', generation: 'test-generation', scope: {} }
  const send = (event, value) => listeners.get(event)?.({ data: JSON.stringify(value) })
  window.EventSource = class {
    constructor() {
      if (stream) queueMicrotask(() => send('state.ready', { ...subscription, barrierRevision: 0 }))
    }
    addEventListener(type, callback) { listeners.set(type, callback) }
    close() { listeners.clear() }
  }
  const reads = [], writes = []
  const reviewUnits = ['First paragraph.', 'Second paragraph.'].map((sourceText, order) => ({
    id: 'u.' + (order + 1), order, sourceText, kind: 'paragraph', translatable: true,
  }))
  if (storedReview) window.localStorage.setItem(storedReview.key, storedReview.value)
  let exported = false, exportedTaskId = translation.id, state = initialState, revision = 0
  let historical = { id: 'existing.1', title: 'Existing file', format: historicalFormat }
  const reply = data => ({ ok: true, status: 200, json: async () => data })
  window.fetch = async (url, options = {}) => {
    const path = String(url).split('?')[0]
    if ((options.method ?? 'GET') === 'GET') reads.push(path)
    else writes.push([path, options.body ? JSON.parse(options.body) : null])
    if (path === '/api/capabilities') return reply({ features: ['projects', 'documents', 'workbench', 'tasks',
      ...currentPage ? ['current-translation', 'draft-segment-retry', ...(batchSupport ? ['draft-batch-retry'] : [])] : []],
      operations: [...operations, ...currentPage ? ['listUnits', 'writeRevision'] : [], ...(historicalFormat ? ['addProjectDocument'] : [])].map(id => ({ id, available: true })) })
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
    if (path === '/api/tasks') return reply({ items: directHistory })
    if (path === '/api/documents/book/units') return reply(currentPage ?? { items: reviewUnits })
    if (path === '/api/units/u.1' || path === '/api/units/u.2') {
      const unit = reviewUnits.find(item => path.endsWith(item.id))
      if (options.method === 'PATCH') {
        const { text } = JSON.parse(options.body)
        const revision = { id: 'saved.' + unit.id, unitId: unit.id, status: 'draft', origin: 'human', text }
        reviewDrafts.set(unit.id, revision)
        return reply({ revision })
      }
      const query = new URL(String(url), 'http://localhost').searchParams
      const directSuggestion = query.get('translationTaskId') === translation.id && query.get('projectId') === project.id &&
        query.get('docId') === document.id && query.get('targetLang') === run.targetLang
        ? { translationTaskId: translation.id, text: '冻结直接译文。' } : undefined
      return reply({ unit, draft: reviewDrafts.get(unit.id) || null, accepted: null, directSuggestion })
    }
    if (path === '/api/documents/book/translate') return reply({ taskId: (JSON.parse(options.body).retryFailedFrom || JSON.parse(options.body).retryFailedTaskIds) ? 'translation.retry' : translation.id })
    if (path === '/api/projects/project.a/tasks/translation.retry') return reply({ task: {
      ...run, id: 'translation.retry', state: 'queued', progress: { total: 1, done: 0 },
    } })
    if (path === '/api/projects/project.a/tasks/translation.older')
      return reply({ task: directHistory.find(row => row.id === 'translation.older') })
    if (path === '/api/documents/book/direct-translations/translation.older/units') return reply({
      outputFormats: ['md'], items: [{
        unit: reviewUnits[0], text: '旧的冻结译文。', decision: { type: 'replace' },
      }],
    })
    if (path === '/api/projects/project.a/tasks/translation.1') {
      if (taskDetails) await taskDetails
      return reply({ task: { ...run, state } })
    }
    if (path === '/api/tasks/translation.1/resume') { state = 'succeeded'; return reply({}) }
    if (path === '/api/documents/book/direct-translations/translation.1/units' && directPage)
      return reply(directPage(new URL(String(url), 'http://localhost').searchParams))
    if (path === '/api/documents/book/direct-translations/translation.1/units') return reply({ outputFormats: ['md'], items: [
      { unit: { id: 'u.1', order: 0, sourceText: 'First paragraph.' }, text: '第一段。', decision: { type: 'replace' } },
      { unit: { id: 'u.2', order: 1, sourceText: 'Second paragraph.' }, text: '第二段。', decision: { type: 'replace' } },
    ] })
    if (path === '/api/documents/book/export') {
      exportedTaskId = JSON.parse(options.body).translationTaskId
      return reply({ taskId: 'export.1' })
    }
    if (path === '/api/projects/project.a/tasks/export.1') {
      exported = true
      return reply({ task: { id: 'export.1', state: 'succeeded' } })
    }
    if (path === '/api/documents/book/artifacts') return reply({ items: exported
      ? ['earlier', 'artifact'].map((id, i) => ({ id, translationTaskId: exportedTaskId, format: 'md',
        warnings: ['pdf_layout_scaled: 1–3, 5', 'pdf_font_fallback: 4'],
        snapshotId: 'one-frozen-snapshot', createdAt: '2026-12-08T0' + i + ':00:00Z' })) : [] })
    return reply({ items: [] })
  }
  mockOwnerSession(window, { languages })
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
  assert.equal(doc.querySelector('.direct-export-links').querySelectorAll('a').length, 1)
  const warnings = doc.querySelector('.direct-export-links .document-notes').textContent
  assert.match(warnings, /第 1–3、5 页/)
  assert.match(warnings, /第 4 页/)
  assert.doesNotMatch(warnings, /pdf_/)
  assert.equal(doc.querySelector('a[href="/api/artifacts/earlier/download"]').closest('details').open, false)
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

test('project documents select and export a previous frozen direct run without resubmitting', async t => {
  const older = { ...translation, id: 'translation.older', createdAt: '2026-12-08T00:00:00Z' }
  const recent = { ...translation, createdAt: '2026-12-09T00:00:00Z' }
  const { doc, window, writes } = mount(t, prefix + '?task=translation.1',
    'succeeded', { directHistory: [older, recent] })
  await until(() => doc.querySelector('[aria-label="第 2 段译文"]'))
  const runs = await until(() => doc.querySelector('.direct-result-history select'))
  select(window, runs, older.id)
  await until(() => window.location.hash === prefix + '?task=translation.older' &&
    doc.querySelector('[aria-label="第 1 段译文"]')?.textContent === '旧的冻结译文。')
  button(doc, '导出译文').click()
  await until(() => doc.querySelector('a[href="/api/artifacts/artifact/download"]'))
  assert.deepEqual(writes, [['/api/documents/book/export', {
    contentMode: 'direct-translation', translationTaskId: older.id, targetLang: 'zh-CN', outputs: [{ format: 'md' }],
  }]])
})

test('project review restores the saved segment and keeps source and accepted exports distinct', async t => {
  const reviewDrafts = new Map()
  const { doc, window, writes } = mount(t, prefix + '?task=translation.1', 'succeeded', { reviewDrafts })
  const review = await until(() => doc.querySelector('.project-document-links a[href*="/review"]'))
  assert.equal(new URLSearchParams(review.hash.split('?')[1]).get('task'), translation.id)
  review.click()
  const editor = () => doc.querySelector('textarea[aria-label="译文编辑"]')
  await until(() => editor())
  const choose = index => doc.querySelectorAll('.unit-item button')[index].click()
  choose(1)
  await until(() => editor() && doc.querySelector('.source-text')?.textContent === 'Second paragraph.')
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  setValue.call(editor(), '已保存的第二段')
  editor().dispatchEvent(new window.Event('input', { bubbles: true }))
  const save = [...doc.querySelectorAll('button')].find(x => x.textContent.trim() === '保存草稿')
  assert.ok(save)
  save.click()
  await until(() => reviewDrafts.get('u.2')?.text === '已保存的第二段' && doc.body.textContent.includes('草稿已保存'))
  const direct = doc.querySelector('.workbench-head a[href*="?task=translation.1"]')
  assert.ok(direct)
  direct.click()
  await until(() => !editor())
  const prefKey = Object.keys(window.localStorage).find(key => key.startsWith('ivoraige.review.'))
  assert.ok(prefKey)
  const storedReview = { key: prefKey, value: window.localStorage.getItem(prefKey) }

  const reopened = mount(t, prefix + '/review?task=translation.1', 'succeeded', { reviewDrafts, storedReview })
  await until(() => reopened.doc.querySelector('textarea[aria-label="译文编辑"]')?.value === '已保存的第二段')
  const mode = await until(() => [...reopened.doc.querySelectorAll('.context-panel select')].find(el =>
    [...el.options].some(option => option.value === 'source')))
  const exportButton = () => reopened.doc.querySelector('.context-panel button.full')
  assert.equal(mode.value, 'accepted-translation')
  select(reopened.window, mode, 'source')
  await until(() => reopened.doc.querySelector('.context-panel').textContent.includes('只导出原文'))
  exportButton().click()
  await until(() => reopened.doc.body.textContent.includes('导出任务已创建') && !exportButton()?.disabled)
  select(reopened.window, mode, 'accepted-translation')
  await until(() => reopened.doc.querySelector('.context-panel').textContent.includes('只导出所选语言') && !exportButton()?.disabled)
  exportButton().click()
  await until(() => reopened.writes.length === 2 && !exportButton().disabled)
  assert.deepEqual(reopened.writes, [
    ['/api/documents/book/export', { contentMode: 'source', outputs: [{ format: 'md' }] }],
    ['/api/documents/book/export', { contentMode: 'accepted-translation', targetLang: 'zh-CN', outputs: [{ format: 'md' }] }],
  ])
})

test('unsaved project review edits are guarded when leaving via a workspace link', async t => {
  const { doc, window, writes } = mount(t, prefix + '/review')
  const editor = await until(() => doc.querySelector('textarea[aria-label="译文编辑"]'))
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  const mayUnload = () => window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }))
  assert.equal(mayUnload(), true)
  setValue.call(editor, 'unsaved')
  editor.dispatchEvent(new window.Event('input', { bubbles: true }))
  await until(() => doc.body.textContent.includes('尚未保存'))
  assert.equal(mayUnload(), false, 'Project review must protect drafts on native and browser close')
  let confirmed = false
  window.confirm = () => { confirmed = true; return false }
  const workspace = await until(() => doc.querySelector('.workspace-nav a[href="#/translate"]'))
  workspace.click()
  await until(() => confirmed)
  assert.equal(window.location.hash, prefix + '/review')
  assert.equal(editor.value, 'unsaved')
  assert.equal(mayUnload(), false)
  assert.deepEqual(writes, [])
})


test('review of a particular direct run can load its unit as an unsaved edit without another translation', async t => {
  const { doc, window, writes } = mount(t, prefix + '?task=translation.1')
  const review = await until(() => [...doc.querySelectorAll('.direct-document-translation a')].find(el =>
    el.textContent.trim() === '审阅这次译文'))
  review.click()
  await until(() => window.location.hash === prefix + '/review?task=translation.1&target=zh-CN')
  const editor = await until(() => doc.querySelector('textarea[aria-label="译文编辑"]'))
  assert.equal(editor.getAttribute('lang'), 'zh-CN')
  assert.equal(editor.value, '')
  button(doc, '把直接译文载入编辑器').click()
  await until(() => editor.value === '冻结直接译文。' && doc.body.textContent.includes('直接译文已载入编辑器，尚未保存'))
  assert.deepEqual(writes, [], 'loading the suggestion does not save or accept it, or request translation')
  button(doc, '保存草稿').click()
  await until(() => writes.length === 1)
  assert.deepEqual(writes, [['/api/units/u.1', { targetLang: 'zh-CN', text: '冻结直接译文。', baseRevisionId: null }]])
  await until(() => doc.body.textContent.includes('草稿已保存'))
})

for (const targetLanguage of ['ja', 'zh-CN']) {
  test(`the top review link resolves ${targetLanguage} from its exact direct task without saving`, async t => {
    const view = mount(t, prefix + '?task=translation.1', 'succeeded', { run: { ...translation, targetLang: targetLanguage } })
    const link = await until(() => view.doc.querySelector('.project-document-links a[href*="/review"]'))
    assert.equal(new URLSearchParams(link.hash.split('?')[1]).get('task'), translation.id)
    link.click()
    const editor = await until(() => view.doc.querySelector('textarea[aria-label="译文编辑"]'))
    assert.equal(editor.getAttribute('lang'), targetLanguage)
    assert.equal(editor.value, '')
    const load = await until(() => [...view.doc.querySelectorAll('button:not(:disabled)')].find(x =>
      x.textContent.trim() === '把直接译文载入编辑器'))
    load.click()
    await until(() => editor.value === '冻结直接译文。')
    assert.deepEqual(view.writes, [])
    assert.match(view.doc.body.textContent, /尚未保存/)
  })
}

test('the top review link retains a historical selection while details are pending', async t => {
  const gate = Promise.withResolvers()
  const run = { ...translation, targetLang: 'ja' }
  const { doc, writes, reads } = mount(t, prefix, 'succeeded', { run, directHistory: [run], taskDetails: gate.promise })
  try {
    await until(() => reads.includes('/api/projects/project.a/tasks/translation.1'))
    const link = doc.querySelector('.project-document-links a[href*="/review"]')
    assert.equal(link.hash, prefix + '/review?task=translation.1')
    link.click()
  } finally { gate.resolve() }
  await until(() => doc.querySelector('textarea[aria-label="译文编辑"]')?.lang === 'ja')
  assert.deepEqual(writes, [])
})

test('both review links and legacy bookmarks use the project task language even with a stale target', async t => {
  const run = { ...translation, targetLang: 'ja' }
  const { doc, writes, window } = mount(t, prefix, 'succeeded', { run, directHistory: [run] })
  const result = await until(() => doc.querySelector('.direct-document-translation a[href*="/review"]'))
  assert.equal(doc.querySelector('.direct-document-identity h1').textContent, document.title)
  await until(() => doc.querySelector('.direct-result-table article pre'))
  const pair = [...doc.querySelectorAll('.direct-result-table article:first-child pre')]
  assert.deepEqual(pair.map(el => el.lang), ['', ''])
  assert.deepEqual(pair.map(el => el.querySelector('span').lang), ['en', 'ja'])
  assert.deepEqual(pair.map(el => el.dataset.label), ['原文', '译文'])
  const header = doc.querySelector('.project-document-links a[href*="/review"]')
  assert.equal(header.hash, prefix + '/review?task=translation.1&target=ja')
  assert.equal(header.hash, result.hash)
  header.click()
  const editor = await until(() => doc.querySelector('.editor-section textarea'))
  assert.equal(editor.lang, 'ja')
  button(doc, '把直接译文载入编辑器').click()
  await until(() => editor.value === '冻结直接译文。')
  setBrowserLanguages(window, ['en-US'])
  window.dispatchEvent(new window.Event('languagechange'))
  await until(() => doc.body.textContent.includes('Direct result loaded into the editor without saving.'))
  assert.equal(doc.querySelector('.editor-section textarea'), editor)
  assert.equal(editor.lang, 'ja')
  assert.equal(editor.value, '冻结直接译文。')
  assert.ok(doc.body.textContent.includes('Not saved yet'))
  assert.deepEqual(writes, [])
  for (const suffix of ['', '&target=de']) {
    const page = mount(t, prefix + '/review?task=translation.1' + suffix, 'succeeded', { run })
    const target = await until(() => page.doc.querySelector('.editor-section textarea'))
    assert.equal(target.lang, 'ja')
    assert.equal(target.value, '')
    assert.deepEqual(page.writes, [])
  }
})

test('a foreign direct result cannot set the review language or offer to load text', async t => {
  const { doc, writes } = mount(t, prefix + '/review?task=translation.1&target=ja', 'succeeded',
    { run: { ...translation, docId: 'another', targetLang: 'ja' } })
  await until(() => doc.body.textContent.includes('此文档没有可用的这次译文。'))
  assert.equal(doc.querySelector('.editor-section textarea'), null)
  const fallback = doc.querySelector('a[href$="/review"]')
  assert.equal(fallback.hash, prefix + '/review')
  fallback.click()
  const editor = await until(() => doc.querySelector('.editor-section textarea'))
  assert.notEqual(editor.lang, 'ja')
  assert.ok(!button(doc, '把直接译文载入编辑器'))
  assert.deepEqual(writes, [])
})

test('English review controls and accessible labels follow the interface locale, independent of the content', async t => {
  const { doc } = mount(t, prefix + '/review', 'succeeded', { languages: ['en-US'] })
  await until(() => doc.querySelector('.editor-section textarea'))
  const root = doc.querySelector('.workbench')
  assert.doesNotMatch(root.textContent, /\p{Script=Han}/u)
  for (const el of root.querySelectorAll('[aria-label], [placeholder], [title]'))
    for (const key of ['aria-label', 'placeholder', 'title']) assert.doesNotMatch(el.getAttribute(key) || '', /\p{Script=Han}/u)
  assert.ok(button(doc, 'Save draft'))
})

test('a split table shows physical pages, merged headings and kept values without changing the revision editor', async t => {
  const sourceText = [
    '| Code | Water |  |', '| --- | --- | --- |', '|  | High | Low |',
    '| 007 | 2.100 | 0.510 |', '| 008 | 2.111 | 0.522 |', '| 009 | 2.130 | 0.530 |',
  ].join('\n')
  const text = sourceText.replace('Code', '编号').replace('Water', '水位').replace('High', '高潮').replace('Low', '低潮')
  const locator = { grid: true, pageIndex: 0, headerSpans: [[0, 0, 2, 1], [0, 1, 1, 2]],
    continuations: [{ pageIndex: 1, row: 4, headers: 2 }] }
  const row = { unit: { sourceText, id: 'u.1', order: 0, translatable: true, locator }, text,
    decision: { type: 'revision', revisionId: 'r.1', status: 'draft' },
    warning: 'Table cells kept the original text: P2R3C3, P2R4C2' }
  const currentPage = { outputFormats: ['pdf'], items: [row] }
  const { doc, writes } = mount(t, prefix, 'succeeded', { currentPage })
  const table = await until(() => doc.querySelector('table[aria-label="跨页表格 · 第 1–2 页"]'))
  assert.equal(table.querySelector('th[colspan="2"] .document-table-source').textContent, 'Water')
  assert.equal(table.querySelector('th[colspan="2"] .document-table-source').lang, 'en')
  assert.equal(table.querySelectorAll('th[rowspan="2"]').length, 2)
  assert.equal(table.querySelectorAll('tbody tr').length, 3)
  assert.equal(table.querySelector('.document-table-split .document-table-page').textContent, '1–2')
  assert.equal(table.querySelector('.document-table-split td:last-child').dataset.column, '水位 · 低潮')
  const warning = doc.querySelector('.direct-result-failure')
  assert.match(warning.textContent, /第 2 页第 3 行第 3 列、第 2 页第 4 行第 2 列/)
  assert.doesNotMatch(warning.textContent, /第 1 页/)
  for (const value of ['0.522', '2.130', '0.522']) {
    button(doc, '定位下一处原值').click()
    assert.equal(doc.activeElement.querySelector('span').textContent, value)
  }
  button(doc, '编辑译文').click()
  const editor = await until(() => doc.querySelector('.draft-inline-editor textarea'))
  assert.equal(editor.value, text)
  assert.equal(doc.querySelector('.direct-result-table pre').textContent, sourceText)
  button(doc, '取消').click()
  await until(() => button(doc, '编辑译文') === doc.activeElement)
  assert.deepEqual(writes, [])
})

test('the reader never hides content under a conflicting merged heading', async t => {
  const sourceText = '| Code | Name |\n| --- | --- |\n| 007 | <img> |\n| 008 | Field |'
  const unit = { sourceText, id: 'u.1', order: 0, translatable: true, locator: {
    grid: true, pageIndex: 0, headerSpans: [[0, 0, 1, 2]], continuations: [{ pageIndex: 1, row: 2, headers: 1 }],
  } }
  const directPage = () => ({ outputFormats: ['pdf'], items: [
    { unit, text: sourceText, decision: { type: 'replace' } },
  ] })
  const { doc } = mount(t, prefix + '?task=translation.1', 'succeeded', { directPage })
  const literal = await until(() => doc.querySelector('.direct-result-table article pre'))
  assert.equal(literal.textContent, sourceText)
  assert.equal(doc.querySelector('.direct-result-table img, .document-table-scroll'), null)
})

test('direct result reports whole-document coverage and locates failures with opaque cursors', async t => {
  const cursors = []
  const coverage = { total: 104, translated: 99, unchanged: 1, failed: 2, excluded: 1, empty: 1 }
  const directPage = params => {
    const cursor = params.get('cursor')
    cursors.push(cursor)
    const base = { outputFormats: ['md'], coverage, firstFailureCursor: 'opaque-first' }
    if (cursor === 'opaque-first') return { ...base, nextCursor: 'ordinary-after', nextFailureCursor: 'opaque-second', items: [
      { unit: { id: 'failed.1', order: 55, sourceText: 'Formula {x}' }, text: 'Formula {x}',
        decision: { type: 'keepOriginal', reason: 'placeholder-mismatch' } },
    ] }
    if (cursor === 'opaque-second') return { ...base, items: [
      { unit: { id: 'failed.2', order: 101, sourceText: 'Last paragraph' }, text: 'Last paragraph',
        decision: { type: 'keepOriginal', reason: 'model-failure' } },
    ] }
    if (cursor === 'ordinary-next') return { ...base, items: [] }
    return { ...base, nextCursor: 'ordinary-next', items: [
      { unit: { id: 'plain.1', order: 0, sourceText: 'Unchanged' }, text: 'Unchanged',
        decision: { type: 'keepOriginal', reason: 'not-needed' } },
    ] }
  }
  const { doc, writes } = mount(t, prefix + '?task=translation.1', 'succeeded', { directPage })
  await until(() => doc.querySelector('.direct-coverage'))
  assert.match(doc.querySelector('.direct-coverage').textContent, /全文翻译覆盖情况.*104.*已翻译99.*无需翻译1.*待复核2.*不在翻译范围1.*空段落1/s)
  assert.match(doc.querySelector('[aria-label="第 1 段译文"]').textContent, /无需翻译/)
  assert.doesNotMatch(doc.querySelector('.direct-result-table').textContent, /待复核/)
  assert.deepEqual(writes, [])
  button(doc, '定位失败段').click()
  await until(() => doc.querySelector('.direct-result-failure')?.textContent.includes('第 56 段待复核'))
  assert.match(doc.querySelector('.direct-result-failure').textContent, /占位符/)
  assert.ok(cursors.includes('opaque-first'))
  await until(() => doc.activeElement.dataset.unitId === 'failed.1')
  button(doc, '定位失败段').click()
  assert.equal(doc.activeElement.dataset.unitId, 'failed.1')
  button(doc, '下一处失败页').click()
  await until(() => doc.querySelector('.direct-result-failure')?.textContent.includes('第 102 段待复核'))
  assert.ok(cursors.includes('opaque-second'))
  await until(() => doc.activeElement.dataset.unitId === 'failed.2')
  button(doc, '上一页').click()
  await until(() => doc.querySelector('[aria-label="第 1 段译文"]'))
  button(doc, '下一页').click()
  await until(() => cursors.includes('ordinary-next'))
  assert.deepEqual(writes, [])
})

test('failed-only retry submits the frozen source task without applying current service overrides', async t => {
  const { doc, window, writes } = mount(t, prefix + '?task=translation.1', 'succeeded', { directPage: () => ({
    outputFormats: ['md'], coverage: { total: 2, translated: 1, unchanged: 0, failed: 1, excluded: 0, empty: 0 },
    firstFailureCursor: 'opaque-zero', items: [
      { unit: { id: 'u.1', order: 0, sourceText: 'First paragraph.' }, text: '第一段。', decision: { type: 'replace' } },
      { unit: { id: 'u.2', order: 1, sourceText: 'Second paragraph.' }, text: 'Second paragraph.',
        decision: { type: 'keepOriginal', reason: 'context-echo' } },
    ],
  }) })
  const retry = await until(() => button(doc, '仅重试失败段'))
  assert.match(doc.querySelector('.direct-coverage').textContent, /可能产生费用/)
  assert.deepEqual(writes, [])
  assert.match(doc.querySelector('.direct-result-failure').textContent, /第 2 段待复核.*上下文/)
  retry.click()
  await until(() => window.location.hash === prefix + '?task=translation.retry')
  assert.deepEqual(writes, [['/api/documents/book/translate', {
    targetLang: 'zh-CN', mode: 'direct', retryFailedFrom: 'translation.1',
  }]])
})

test('older keepOriginal decisions without reasons retain the original-kept label', async t => {
  const { doc } = mount(t, prefix + '?task=translation.1', 'succeeded', { directPage: () => ({
    outputFormats: ['md'], items: [
      { unit: { id: 'u.1', order: 0, sourceText: 'First paragraph.' }, text: 'First paragraph.',
        decision: { type: 'keepOriginal' } },
    ],
  }) })
  await until(() => doc.querySelector('[aria-label="第 1 段译文"]'))
  assert.match(doc.querySelector('[aria-label="第 1 段译文"]').textContent, /保留原文/)
  assert.equal(doc.querySelector('[aria-label="第 1 段译文"] span').lang, 'en')
  assert.equal(doc.querySelector('[aria-label="第 1 段译文"] .hint').lang, 'zh-CN')
  assert.equal(doc.querySelector('.direct-result-failure'), null)
  assert.equal(doc.querySelector('.direct-coverage'), null)
})

test('single PDF grids show vertical body spans and retain the literal editor', async t => {
  const sourceText = '| Region | Days |\n| --- | --- |\n| Coast | 42 |\n|  | 38 |'
  const text = sourceText.replace('Region', '地区').replace('Days', '日数').replace('Coast', '海岸')
  const locator = { grid: true, pageIndex: 1, gridLayout: { headers: 1, spans: [[1, 0, 2, 1]] } }
  const row = { unit: { sourceText, id: 'u.1', order: 0, translatable: true, locator }, text,
    decision: { type: 'revision', revisionId: 'r.1', status: 'draft' }, warning: 'Table cells kept the original text: R3C2' }
  const { doc } = mount(t, prefix, 'succeeded', { currentPage: { outputFormats: ['pdf'], items: [row] } })
  const table = await until(() => doc.querySelector('.has-body-spans table[aria-label="表格 · 第 2 页"]'))
  assert.equal(table.querySelector('td[rowspan="2"] span').textContent, '海岸')
  assert.equal(table.querySelector('td[rowspan="2"] .document-table-source').textContent, 'Coast')
  assert.equal(table.querySelectorAll('tbody tr:last-child td').length, 1)
  assert.equal(table.querySelector('.document-table-page'), null)
  button(doc, '定位保留的原值').click()
  assert.equal(doc.activeElement.querySelector('span').textContent, '38')
  button(doc, '编辑译文').click()
  const editor = await until(() => doc.querySelector('.draft-inline-editor textarea'))
  assert.equal(editor.value, text)
})


test('cross-task retry uses one background request and does not emulate an absent batch capability', async t => {
  const items = ['First.', 'Last.'].map((sourceText, order) => ({
    unit: { id: 'u.' + (order + 1), order, sourceText, translatable: true }, text: sourceText,
    decision: { type: 'keepOriginal', reason: 'request-envelope' }, taskId: 'source.' + order,
  }))
  const currentPage = { outputFormats: ['md'], items,
    coverage: { total: 2, translated: 0, unchanged: 0, failed: 2, empty: 0, excluded: 0, missing: 0, outdated: 0 },
    retryGroups: items.map(item => ({ taskId: item.taskId, count: 1 })) }
  const current = mount(t, prefix, 'succeeded', { currentPage, languages: ['en-US'] })
  const retry = await until(() => button(current.doc, 'Retry all failed segments'))
  assert.equal(retry.disabled, false)
  retry.click()
  const posted = await until(() => current.writes.find(([path]) => path === '/api/documents/book/translate'))
  assert.deepEqual(posted[1].retryFailedTaskIds, ['source.0', 'source.1'])
  assert.ok(!Object.hasOwn(posted[1], 'retryFailedFrom'))
  assert.equal(current.writes.filter(([path]) => path === '/api/documents/book/translate').length, 1)

  const limited = mount(t, prefix, 'succeeded', { currentPage, batchSupport: false, languages: ['en-US'] })
  const segment = await until(() => button(limited.doc, 'Retry this segment'))
  assert.equal(button(limited.doc, 'Retry all failed segments'), undefined)
  assert.equal(segment.disabled, false)
  segment.click()
  const one = await until(() => limited.writes.find(([path]) => path === '/api/documents/book/translate'))
  assert.equal(one[1].retryFailedFrom, 'source.0')
  assert.deepEqual(one[1].unitIds, ['u.1'])
  assert.ok(!Object.hasOwn(one[1], 'retryFailedTaskIds'))
})
