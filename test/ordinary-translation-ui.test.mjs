import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { startHost } from '../src/app.mjs'
import { serve } from '../src/http.mjs'
import { Service } from '../dist/dsh.mjs'
import { mockOwnerSession, setBrowserLanguages } from './fixtures/browser-owner.mjs'

async function until(read) {
  for (let i = 0; i < 300; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail('Expected ordinary translation UI state was not reached')
}

async function setup(t, { model = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-ordinary-ui-'))
  const app = await startHost({ store: join(root, 'records.sqlite'), registryRoot: join(root, 'registry') })
  const server = await serve(app, { port: 0 })
  const messages = []
  let cookie = ''
  const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
  const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
  const { window } = new JSDOM(html, { url: server.url + '/#owner=' + app.host.browserBootstrap().credential,
    runScripts: 'outside-only', pretendToBeVisual: true })
  t.after(async () => {
    window.close()
    await server.close()
    await app.dispose()
    await rm(root, { recursive: true, force: true })
  })
  class ControlledModel extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    preflight() {}
    translate({ basis }) {
      messages.push(basis.sourceText)
      return { text: '测试译文。', modelId: 'ordinary-controlled', promptVersion: 'test',
        tokens: { input: null, output: null } }
    }
  }
  if (model) await app.ctx.plugin(ControlledModel)
  setBrowserLanguages(window, ['zh-CN'])
  window.structuredClone = structuredClone
  window.Headers = Headers
  window.TextEncoder = TextEncoder
  window.AbortController = AbortController
  window.AbortSignal = AbortSignal
  window.EventSource = class { addEventListener() {} close() {} }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const writes = []
  window.fetch = async (path, options = {}) => {
    const headers = new Headers(options.headers)
    if (cookie) headers.set('Cookie', cookie)
    if (options.method && options.method !== 'GET') {
      headers.set('Origin', server.url)
      writes.push(String(path))
    }
    const response = await fetch(new URL(path, server.url), { ...options, headers })
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    return response
  }
  window.eval(bundle)
  await until(() => window.document.querySelector('.welcome-page'))
  window.location.hash = '#/translate'
  const ui = await until(() => window.document.querySelector('.ordinary-translation'))
  await until(() => window.document.documentElement.lang === 'zh-CN')
  const button = name => [...ui.querySelectorAll('button')].find(x => x.textContent.trim() === name)
  const input = (id, value) => {
    const node = ui.querySelector(id)
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(node, value)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  return { app, button, input, messages, writes, ui }
}

test('standalone text directly displays a complete result and can join the same document without retranslation', async t => {
  const f = await setup(t)
  const { project } = await f.app.operations.invoke('createProject', { title: '普通翻译验收' })
  f.input('#ordinary-source', 'Controlled text.\n\nSecond paragraph.')
  await until(() => !f.button('翻译').disabled)
  assert.deepEqual(f.messages, [])
  f.button('翻译').click()
  await until(() => f.ui.querySelector('#ordinary-result').value === '测试译文。\n\n测试译文。')
  assert.deepEqual(f.messages, ['Controlled text.', 'Second paragraph.'])
  const [doc] = f.app.records.listDocuments()
  assert.equal(doc.projectId ?? null, null)
  const units = f.app.records.listUnits(doc.id, { targetLang: 'zh-CN' })
  assert.ok(units.every(unit => !unit.acceptedRevisionId && !unit.draftRevisionId))
  assert.equal(f.button('采纳到编辑框'), undefined)
  assert.equal(f.button('保存译文草稿'), undefined)
  assert.equal(f.button('接受此草稿'), undefined)
  const picker = await until(() => f.ui.querySelector('.project-document-join select'))
  await until(() => [...picker.options].some(option => option.value === project.id))
  picker.value = project.id
  picker.dispatchEvent(new picker.ownerDocument.defaultView.Event('change', { bubbles: true }))
  await until(() => !f.button('加入项目').disabled)
  f.button('加入项目').click()
  await until(() => f.app.records.getDocument(doc.id).projectId === project.id)
  assert.deepEqual(f.messages, ['Controlled text.', 'Second paragraph.'])
  assert.equal(f.writes.filter(path => path === '/api/documents/import').length, 1)
  const href = await until(() => [...f.ui.querySelectorAll('a')].find(link => link.textContent === '在项目中打开文档'))
  assert.match(href.hash, /[?]task=/)

  const window = href.ownerDocument.defaultView
  f.input('#ordinary-result', '未保存的修改')
  const canClose = () => window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }))
  await until(() => !canClose())
  let prompts = 0
  window.confirm = () => ++prompts > 1
  href.click()
  assert.equal(window.location.hash, '#/translate')
  assert.equal(f.ui.querySelector('#ordinary-result').value, '未保存的修改')
  href.click()
  await until(() => window.location.hash === href.hash)
  assert.equal(prompts, 2, 'one decision per attempt to leave the editor')
})

test('saving handwritten translation persists drafts without accepting them or invoking a model', async t => {
  const f = await setup(t, { model: false })
  const source = 'Manual source\n\nSecond paragraph'
  const handwritten = ['手写译文。', '第二段。']
  await until(() => f.button('保存文本') && !f.ui.querySelector('#ordinary-result').disabled)
  f.input('#ordinary-source', source)
  f.input('#ordinary-result', handwritten.join('\n\n'))
  assert.deepEqual(f.writes.filter(path => !['/api/host/session', '/api/host/session/refresh'].includes(path)), [])

  const save = await until(() => {
    const button = f.button('保存文本')
    return button && !button.disabled && button
  })
  save.click()
  const doc = await until(() => f.app.records.listDocuments()[0])
  const options = { docId: doc.id, targetLang: 'zh-CN' }
  const units = f.app.records.listUnits(doc.id, options)
  assert.deepEqual(units.map(unit => unit.sourceText), source.split('\n\n'))
  const revisions = await until(() => {
    const rows = units.map(unit => f.app.records.getUnit(unit.id, options))
    return rows.every(row => row.draft) && rows
  })
  assert.deepEqual(revisions.map(row => row.draft.text), handwritten)
  assert.ok(revisions.every(row => row.draft.origin === 'human' && !row.accepted))
  await until(() => f.ui.querySelector('#ordinary-result').value === handwritten[0])
  assert.deepEqual(f.messages, [])
  assert.equal(f.writes.some(path => /\/(translate|accept)$/.test(path)), false)
})

// Intentionally mock the HTTP boundary in interaction tests, so request shape,
// cancellation/late delivery, and DOM behavior do not depend on network binds.
async function interaction(t, { overrides = false, multi = false, noService = false, direct = false, preference, desktop = false } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: desktop ? 'http://localhost/?view=desktop#/translate' : 'http://localhost/#/translate',
    runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  t.after(() => window.close())
  const doc = { id: 'doc.fixture', title: 'fixture', language: 'en', format: 'txt' }
  const unit = { id: 'unit.fixture', sourceText: 'A controlled paragraph.', translatable: true }
  const accepted = { id: 'revision.fixture', text: '最早译文。其余不变。' }
  const effects = []
  const entryWrites = []
  const previewReads = []
  let entryPreference = { mode: 'remember', fixed: null, last: null, ...preference }
  const messages = []
  const drafts = new Map()
  const acceptedByUnit = new Map(multi ? [] : [[unit.id, accepted]])
  const units = multi ? [unit, { ...unit, id: 'unit.second', sourceText: 'Second paragraph.' }] : [unit]
  const copied = []
  Object.defineProperty(window.navigator, 'clipboard', { value: { async writeText(text) { copied.push(text) } } })
  window.Headers = Headers
  window.TextEncoder = TextEncoder
  window.AbortController = AbortController
  window.AbortSignal = AbortSignal
  window.structuredClone = structuredClone
  window.confirm = () => true
  window.HTMLDialogElement.prototype.showModal = function() { this.open = true }
  window.HTMLDialogElement.prototype.close = function() { this.open = false }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.EventSource = class { addEventListener() {} close() {} }
  window.fetch = async (path, options = {}) => {
    if (path === '/api/capabilities') return Response.json({
      features: ['documents', 'tasks', ...(overrides ? ['translation-run-overrides'] : [])],
      settingsPages: overrides ? [{ id: 'models', label: '服务' }] : [], inputFormats: ['txt'], components: {},
      operations: ['importDocument', 'translate', ...(direct ? ['listDirectTranslationUnits'] : []), 'ordinaryCandidate', 'getOrdinaryPreview', 'ordinaryPreview',
        ...(overrides ? ['getSettings', 'getTranslationEntry', 'updateTranslationEntry'] : [])]
        .map(id => ({ id, available: true })),
    })
    if (path === '/api/settings/translation-entry') {
      if (options.method === 'PATCH') {
        const next = JSON.parse(options.body)
        entryWrites.push(next)
        entryPreference = { ...entryPreference, ...next }
      }
      return Response.json({ preference: entryPreference })
    }
    if (path.startsWith('/api/ordinary/preview?') && options.method === 'GET') {
      const query = new URL(path, 'http://localhost').searchParams
      const modelRef = { connectionId: query.get('connectionId'), model: query.get('model') }
      previewReads.push(modelRef)
      return Response.json({ preview: { ...modelRef, revision: 'checkpoint-' + modelRef.connectionId,
        destination: 'https://fixture.invalid/' + modelRef.connectionId + '/v1/chat/completions' } })
    }
    if (['/api/ordinary/preview', '/api/ordinary/candidate'].includes(path))
      return new Promise(resolve => effects.push({ name: path.split('/').at(-1), input: JSON.parse(options.body),
        signal: options.signal, resolve }))
    if (path === '/api/documents/import') return Response.json({ document: doc })
    if (path === '/api/documents/' + doc.id) return Response.json({ document: doc })
    if (path === '/api/settings/modelconfig') return Response.json({ settings: {
      selected: noService ? null : { provider: 'default-connection', model: 'default-model' },
      savedModels: noService ? [] : [{ provider: 'default-connection', model: 'default-model', inheritTimeout: true },
        { provider: 'alternate', model: 'alternate-model', timeoutMs: 5000, inheritTimeout: true }],
      runtimeTimeout: { timeoutMs: 12000 }, routes: noService ? {} : {
        'default-connection': { baseURL: 'https://fixture.invalid/default/v1' },
        alternate: { baseURL: 'https://fixture.invalid/v1' },
      },
    } })
    if (path === '/api/documents/' + doc.id + '/translate') {
      messages.push(JSON.parse(options.body))
      return Response.json({ taskId: 'task.fixture' })
    }
    if (path === '/api/tasks/task.fixture') return Response.json({ task: { id: 'task.fixture', kind: 'translate',
      ...(direct ? { mode: 'direct', state: 'succeeded' } : { state: 'failed' }) } })
    if (path.startsWith('/api/documents/' + doc.id + '/direct-translations/task.fixture/units?'))
      return Response.json({ targetLang: 'zh-CN', items: units.map((unit, i) => ({ unit, text: '译文 ' + (i + 1) })) })
    if (path.startsWith('/api/documents/' + doc.id + '/units?')) return Response.json({ items: units })
    for (const row of units) {
      const base = '/api/units/' + row.id
      if (path.startsWith(base + '/revisions?')) return Response.json({
        items: [acceptedByUnit.get(row.id), drafts.get(row.id)].filter(Boolean),
      })
      if (path === base && options.method === 'PATCH') {
        const { text, baseRevisionId } = JSON.parse(options.body)
        assert.equal(baseRevisionId ?? null, drafts.get(row.id)?.id ?? acceptedByUnit.get(row.id)?.id ?? null)
        const revision = { id: 'human-' + row.id, origin: 'human', text }
        drafts.set(row.id, revision)
        return Response.json({ revision })
      }
      if (path.startsWith(base + '?')) return Response.json({
        unit: row, accepted: acceptedByUnit.get(row.id), draft: drafts.get(row.id),
      })
      const draft = drafts.get(row.id)
      if (draft && path === '/api/revisions/' + draft.id + '/accept') {
        assert.equal(JSON.parse(options.body).expectedAcceptedRevisionId ?? null, acceptedByUnit.get(row.id)?.id ?? null)
        acceptedByUnit.set(row.id, draft)
        drafts.delete(row.id)
        return Response.json({ accepted: draft })
      }
    }
    if (path.startsWith('/api/tasks?') || path.startsWith('/api/documents?')) return Response.json({ items: [] })
    throw new Error('Unexpected request ' + path)
  }
  mockOwnerSession(window)
  window.eval(await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8'))
  const ui = await until(() => window.document.querySelector('.ordinary-translation'))
  const button = name => [...ui.querySelectorAll('button')].find(x => x.textContent.trim() === name)
  function input(id, text) {
    const node = ui.querySelector(id)
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(node, text)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  function reply(name, text) {
    const item = effects.find(item => item.name === name && !item.completed)
    assert.ok(item)
    item.completed = true
    item.resolve(Response.json({ text }))
  }
  return { window, ui, button, input, effects, reply, doc, unit, accepted, messages, drafts, acceptedByUnit, copied,
    entryWrites, previewReads }
}

test('selected rewrite sends exact range, ignores stale answers and only changes the editor on adoption', async t => {
  const f = await interaction(t)
  f.input('#ordinary-source', 'A controlled paragraph.')
  f.input('#ordinary-result', '最早译文。其余不变。')
  await until(() => !f.button('保存文本').disabled)
  f.button('保存文本').click()
  const { doc, unit, accepted } = f
  const edit = f.ui.querySelector('#ordinary-result')
  await until(() => !edit.disabled && edit.value === accepted.text && f.ui.querySelector('.ordinary-history li pre'))
  function select(a, b) {
    edit.setSelectionRange(a, b)
    edit.dispatchEvent(new f.window.Event('pointerup', { bubbles: true }))
  }
  select(0, 2)
  await until(() => f.button('替换选词') && !f.button('替换选词').disabled)
  f.button('替换选词').click()
  const first = await until(() => f.effects[0])
  assert.deepEqual(first.input, { mode: 'word', docId: doc.id, unitId: unit.id, targetLang: 'zh-CN',
    baseRevisionId: accepted.id, draftText: accepted.text, start: 0, end: 2 })
  f.input('#ordinary-result', '更改译文。其余不变。')
  await until(() => first.signal.aborted)
  f.reply('candidate', '过期')
  await delay(30)
  assert.equal(f.button('采纳选区候选'), undefined)
  select(0, 5)
  await until(() => !f.button('重写选句').disabled)
  f.button('重写选句').click()
  const second = await until(() => f.effects[1])
  assert.equal(second.input.mode, 'sentence')
  assert.equal(second.input.end, 5)
  f.reply('candidate', '新的译句。')
  await until(() => f.button('采纳选区候选'))
  assert.equal(edit.value, '更改译文。其余不变。')
  f.button('采纳选区候选').click()
  await until(() => edit.value === '新的译句。其余不变。')
  assert.equal(f.ui.querySelector('.ordinary-history li pre').textContent, accepted.text)
  f.button('撤回采纳').click()
  await until(() => edit.value === '更改译文。其余不变。')
})

test('selected rewrite discloses and uses the editor service, not the global default', async t => {
  const f = await interaction(t, { overrides: true })
  f.input('#ordinary-source', 'The library opens at nine.')
  f.input('#ordinary-result', '图书馆九点开门。')
  await until(() => !f.button('保存文本').disabled)
  f.button('保存文本').click()
  const edit = f.ui.querySelector('#ordinary-result')
  await until(() => !edit.disabled && f.ui.querySelector('.ordinary-selection'))
  const service = f.ui.querySelector('.ordinary-service select')
  service.value = JSON.stringify(['alternate', 'alternate-model'])
  service.dispatchEvent(new f.window.Event('change', { bubbles: true }))
  await until(() => /改写服务：alternate-model · alternate · https:\/\/fixture\.invalid\/v1/.test(
    f.ui.querySelector('.ordinary-selection').textContent))
  assert.equal(f.effects.length, 0)
  edit.setSelectionRange(0, 3)
  edit.dispatchEvent(new f.window.Event('pointerup', { bubbles: true }))
  await until(() => !f.button('替换选词').disabled)
  f.button('替换选词').click()
  const candidate = await until(() => f.effects[0])
  assert.deepEqual(candidate.input.modelRef, { connectionId: 'alternate', model: 'alternate-model' })
  service.value = JSON.stringify(['default-connection', 'default-model'])
  service.dispatchEvent(new f.window.Event('change', { bubbles: true }))
  await until(() => candidate.signal.aborted)
})

async function openSettings(doc) {
  const settings = await until(() => doc.querySelector('a[data-ui="navigation"][href="#/settings"]'))
  settings.click()
  await until(() => doc.querySelector('dialog[open]'))
}

async function openTranslationSettings(window) {
  const doc = window.document
  await openSettings(doc)
  const tab = await until(() => [...doc.querySelectorAll('.settings-category-navigation button')]
    .find(button => button.textContent.trim() === '文本翻译'))
  tab.click()
}

test('preview consent lives in Settings, sends only on return to the editor, and preserves IME and stale-response protection', async t => {
  const f = await interaction(t, { overrides: true })
  const selector = '[aria-label="当前文本即时预览"] [role="switch"]'
  const previewSwitch = () => f.window.document.querySelector('dialog ' + selector)
  f.input('#ordinary-source', 'Original text')
  assert.equal(f.ui.querySelector('a[href^="#/settings/"]'), null)
  await delay(720)
  assert.equal(f.effects.length, 0)
  assert.equal(f.window.document.querySelector(selector), null)
  await openTranslationSettings(f.window)
  const start = await until(() => previewSwitch() && !previewSwitch().disabled && previewSwitch())
  assert.equal(start.getAttribute('aria-checked'), 'false')
  assert.match(f.window.document.querySelector('dialog [aria-label="当前文本即时预览"]').textContent, /https:\/\/fixture\.invalid\/default-connection/)
  assert.equal(f.window.document.querySelector('dialog [aria-label="当前文本即时预览"] select'), null)
  start.click()
  await until(() => previewSwitch()?.getAttribute('aria-checked') === 'true')
  assert.equal(previewSwitch(), start, 'Starting preview must not replace the switch control')
  await delay(720)
  assert.equal(f.effects.length, 0)
  const source = f.ui.querySelector('#ordinary-source')
  source.dispatchEvent(new f.window.CompositionEvent('compositionstart', { bubbles: true }))
  f.window.document.querySelector('button[aria-label="关闭设置"]').click()
  await until(() => !f.window.document.querySelector('dialog[open]'))
  f.input('#ordinary-source', 'Composing text')
  await delay(720)
  assert.equal(f.effects.length, 0)
  source.dispatchEvent(new f.window.CompositionEvent('compositionend', { bubbles: true }))
  const first = await until(() => f.effects[0])
  assert.deepEqual(first.input, { revision: 'checkpoint-default-connection', confirmed: true, sourceText: 'Composing text',
    modelRef: { connectionId: 'default-connection', model: 'default-model' }, sourceLang: 'en', targetLang: 'zh-CN' })
  f.input('#ordinary-source', 'Updated raw text')
  await until(() => first.signal.aborted)
  f.reply('preview', '过期预览')
  const second = await until(() => f.effects[1])
  assert.equal(second.input.sourceText, 'Updated raw text')
  f.reply('preview', '最新预览')
  await until(() => f.button('采纳预览'))
  assert.equal(f.ui.querySelector('#ordinary-result').value, '')
  f.button('采纳预览').click()
  await until(() => f.ui.querySelector('#ordinary-result').value === '最新预览')
  assert.equal(f.ui.querySelector('.ordinary-links'), null)
  assert.equal(f.messages.length, 0)
})


test('desktop settings preserve in-flight and completed previews without sending the same text again', async t => {
  const f = await interaction(t, { overrides: true, desktop: true })
  const doc = f.window.document
  async function closeSettings() {
    doc.querySelector('button[aria-label="关闭设置"]').click()
    await until(() => !doc.querySelector('dialog[open]'))
  }
  f.input('#ordinary-source', 'Preview once')
  await openTranslationSettings(f.window)
  const start = await until(() => doc.querySelector('[aria-label="当前文本即时预览"] [role="switch"]:not(:disabled)'))
  start.click()
  await closeSettings()
  const first = await until(() => f.effects[0])
  await openSettings(doc)
  assert.equal(first.signal.aborted, false)
  await closeSettings()
  await delay(720)
  assert.equal(f.effects.length, 1)
  f.reply('preview', '预览一次')
  await until(() => f.button('采纳预览'))

  await openSettings(doc)
  await closeSettings()
  await delay(720)
  assert.equal(f.ui.querySelector('.ordinary-candidate pre')?.textContent, '预览一次')
  assert.equal(f.effects.length, 1)
  f.input('#ordinary-source', 'Changed source')
  const next = await until(() => f.effects[1])
  assert.equal(next.input.sourceText, 'Changed source')
  assert.equal(f.button('采纳预览'), undefined)
})

test('text translation changes both language selectors without dispatch or losing the source', async t => {
  const f = await interaction(t)
  f.input('#ordinary-source', 'Keep this input.')
  const [source, target] = f.ui.querySelectorAll('.ordinary-language-pair select')
  assert.deepEqual([source.value, target.value], ['en', 'zh-CN'])
  const swap = await until(() => !f.button('交换语言')?.disabled && f.button('交换语言'))
  swap.click()
  await until(() => source.value === 'zh-CN' && target.value === 'en')
  assert.equal(f.ui.querySelector('#ordinary-source').value, 'Keep this input.')
  assert.deepEqual(f.effects, [])
})


test('multiple pasted translations can save and copy drafts without accepting them', async t => {
  const f = await interaction(t, { multi: true })
  f.input('#ordinary-source', 'First paragraph.\n\nSecond paragraph.')
  f.input('#ordinary-result', '第一段。\n\n第二段。')
  await until(() => !f.button('保存文本').disabled)
  f.button('保存文本').click()
  await until(() => f.drafts.size === 2 && f.button('接受此草稿'))
  assert.equal(f.acceptedByUnit.size, 0)
  f.button('查看全文').click()
  await until(() => f.button('复制全文') && !f.button('复制全文').disabled)
  f.button('复制全文').click()
  await until(() => f.copied.length)
  assert.deepEqual(f.copied, ['第一段。\n\n第二段。'])
  f.button('接受此草稿').click()
  await until(() => f.acceptedByUnit.size === 1)
  assert.equal(f.acceptedByUnit.get(f.unit.id).text, '第一段。')
  assert.equal(f.drafts.size, 1)
  assert.deepEqual(f.messages, [])
})

test('formal run override is capability-gated and explicit in the translate request', async t => {
  const f = await interaction(t, { overrides: true })
  f.input('#ordinary-source', 'Input for translation')
  const settings = await until(() => f.ui.querySelector('[aria-label="翻译服务选项"]'))
  const select = settings.querySelector('select')
  // Wait for the controlled default to be rendered, not just the list of choices.
  await until(() => !select.disabled && select.title.includes('default-model'))
  const alternate = [...select.options].find(option => option.textContent.includes('alternate-model'))
  assert.ok(alternate)
  select.value = alternate.value
  select.dispatchEvent(new f.window.Event('change', { bubbles: true }))
  assert.equal(f.ui.querySelector('input[type="number"]'), null)
  // The native select value was set above; the title changes only after the
  // editor commits the new service. Both services use fixture.invalid.
  await until(() => select.title.includes('alternate-model') && f.button('翻译')?.disabled === false)
  assert.deepEqual(f.messages, [])
  f.button('翻译').click()
  await until(() => f.messages.length)
  assert.deepEqual(f.messages, [{
    targetLang: 'zh-CN', mode: 'careful', modelRef: { connectionId: 'alternate', model: 'alternate-model' },
  }])
})

test('an empty translation service picker links to the service catalog without blocking a manual save', async t => {
  const f = await interaction(t, { overrides: true, noService: true })
  // The service catalog can load before the editor receives its language preferences.
  await until(() => f.ui.querySelector('.ordinary-language-pair select')?.disabled === false)
  f.input('#ordinary-source', 'Unconfigured service')
  const link = await until(() => f.ui.querySelector('.ordinary-service a[href="#/services"]'))
  await until(() => link.textContent === '添加翻译服务')
  assert.equal(f.ui.querySelector('.ordinary-service select'), null)
  assert.equal(f.button('翻译').disabled, true)
  assert.equal(f.button('保存文本').disabled, false)
  link.click()
  await until(() => f.window.location.hash === '#/services' && f.window.document.querySelector('.service-page'))
  assert.deepEqual(f.messages, [])
})

test('changing service revokes preview and a new Start uses the exact new model', async t => {
  const f = await interaction(t, { overrides: true })
  const doc = f.window.document
  const picker = await until(() => f.ui.querySelector('.ordinary-service select:not(:disabled)'))
  const previewSwitch = () => doc.querySelector('dialog [aria-label="当前文本即时预览"] [role="switch"]')
  const open = async () => {
    await openTranslationSettings(f.window)
    return until(() => previewSwitch()?.getAttribute('aria-checked') === 'false' &&
      !previewSwitch().disabled && previewSwitch())
  }
  function close() { doc.querySelector('button[aria-label="关闭设置"]').click() }
  f.input('#ordinary-source', 'Text to preview.')
  ;(await open()).click()
  close()
  const original = await until(() => f.effects[0])
  const alternate = { connectionId: 'alternate', model: 'alternate-model' }
  picker.value = JSON.stringify(['alternate', 'alternate-model'])
  picker.dispatchEvent(new f.window.Event('change', { bubbles: true }))
  await until(() => original.signal.aborted)
  await delay(700)
  assert.equal(f.effects.length, 1)
  assert.deepEqual(f.entryWrites, [{ last: alternate }])
  ;(await open()).click()
  await delay(700)
  assert.equal(f.effects.length, 1)
  close()
  const next = await until(() => f.effects[1])
  assert.deepEqual(next.input.modelRef, alternate)
  assert.deepEqual(f.previewReads.at(-1), alternate)
  await openTranslationSettings(f.window)
  const stop = await until(() => previewSwitch()?.getAttribute('aria-checked') === 'true' && previewSwitch())
  stop.click()
  await until(() => previewSwitch()?.getAttribute('aria-checked') === 'false')
  assert.equal(previewSwitch(), stop)
  assert.equal(next.signal.aborted, true)
  f.reply('preview', '撤销授权后的迟到结果')
  close()
  await until(() => !doc.querySelector('dialog[open]'))
  assert.equal(f.button('采纳预览'), undefined)
  f.input('#ordinary-source', 'Preview is off.')
  await delay(720)
  assert.equal(f.effects.length, 2)
})

test('remembered or fixed model is restored on entry without mutating the policy', async t => {
  const alternate = { connectionId: 'alternate', model: 'alternate-model' }
  const fallback = { connectionId: 'default-connection', model: 'default-model' }
  for (const mode of ['remember', 'fixed']) {
    const f = await interaction(t, { overrides: true, preference: { mode, fixed: alternate, last: alternate } })
    const doc = f.window.document
    const key = value => JSON.stringify([value.connectionId, value.model])
    const picker = await until(() => doc.querySelector('.ordinary-service select')?.value === key(alternate) &&
      doc.querySelector('.ordinary-service select'))
    assert.deepEqual(f.entryWrites, [])
    picker.value = key(fallback)
    picker.dispatchEvent(new f.window.Event('change', { bubbles: true }))
    await until(() => f.entryWrites.length)
    assert.deepEqual(f.entryWrites, [{ last: fallback }])
    f.window.location.hash = '#/'
    await until(() => !doc.querySelector('.ordinary-translation'))
    f.window.location.hash = '#/translate'
    await until(() => doc.querySelector('.ordinary-service select')?.value === key(mode === 'remember' ? fallback : alternate))
  }
})

test('a missing fixed service does not silently fall back to the configured default', async t => {
  const f = await interaction(t, { overrides: true, preference: { mode: 'fixed', fixed: {
    connectionId: 'removed', model: 'retired-model',
  } } })
  f.input('#ordinary-source', 'Do not send to another service.')
  await until(() => f.ui.querySelector('.ordinary-service option:checked')?.textContent === '所选服务已不可用')
  assert.equal(f.button('翻译').disabled, true)
  assert.equal(f.button('保存文本').disabled, false)
  assert.deepEqual(f.previewReads, [])
  assert.deepEqual(f.entryWrites, [])
})

test('quick text shows whole direct output, restores it on re-entry, and keeps local edits out of review', async t => {
  const f = await interaction(t, { overrides: true, multi: true, direct: true })
  f.input('#ordinary-source', 'A controlled paragraph.\n\nSecond paragraph.')
  await until(() => !f.button('翻译').disabled)
  f.button('翻译').click()
  const text = '译文 1\n\n译文 2'
  const output = () => f.window.document.querySelector('#ordinary-result')
  await until(() => output()?.value === text)
  assert.deepEqual(f.messages, [{ targetLang: 'zh-CN', mode: 'direct', modelRef: { connectionId: 'default-connection', model: 'default-model' } }])
  assert.equal(f.button('接受此草稿'), undefined)
  assert.equal(f.button('保存译文草稿'), undefined)
  f.input('#ordinary-result', text + '（手动修改）')
  f.button('复制译文').click()
  await until(() => f.copied.at(-1)?.endsWith('（手动修改）'))
  assert.equal(f.drafts.size, 0)
  f.window.location.hash = '#/'
  await until(() => !output())
  f.window.location.hash = '#/translate'
  await until(() => output()?.value === text)
  assert.equal(f.messages.length, 1)
})

test('switching an existing multi-segment draft to direct translation hides the old full text', async t => {
  const f = await interaction(t, { overrides: true, multi: true, direct: true })
  f.input('#ordinary-source', 'First paragraph.\n\nSecond paragraph.')
  f.input('#ordinary-result', '旧译文一。\n\n旧译文二。')
  await until(() => !f.button('保存文本')?.disabled && f.button('保存文本'))
  f.button('保存文本').click()
  await until(() => f.drafts.size === 2 && f.button('查看全文'))
  f.button('查看全文').click()
  await until(() => f.button('复制全文') && !f.button('复制全文').disabled)
  assert.match(f.ui.textContent, /旧译文二/)
  await until(() => f.button('翻译') && !f.button('翻译').disabled)
  f.button('翻译').click()
  await until(() => f.ui.querySelector('#ordinary-result').value === '译文 1\n\n译文 2')
  assert.ok(!f.ui.querySelector('.ordinary-history'), 'old full text panel must be hidden')
  assert.equal(f.button('复制全文'), undefined)
  assert.equal(f.drafts.size, 2, 'the old saved draft is not deleted')
  assert.equal(f.messages[0].mode, 'direct')
})
