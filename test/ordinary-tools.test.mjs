import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ordinaryCandidate, describeOrdinaryPreview, runOrdinaryPreview } from '../src/ordinary-tools.mjs'

const input = { docId: 'd', unitId: 'u', targetLang: 'zh', baseRevisionId: 'rev1',
  mode: 'word', draftText: '一个红色苹果', start: 2, end: 4 }
function recordsFixture() {
  let revision = 'rev1'
  return { getDocument: () => ({ format: 'txt', language: 'en' }), replace: () => { revision = 'rev2' },
    getUnit: (_id, { docId }) => {
      assert.equal(docId, 'd')
      return { unit: { sourceText: 'A red apple', translatable: true }, draft: { id: revision } }
    } }
}

test('word replacement freezes the UTF-16 selection, leaves context and revisions alone, and rejects stale bases', async () => {
  const records = recordsFixture()
  const calls = []
  const model = { async rewrite({ payload }) { calls.push(payload); return '鲜红的' } }
  assert.deepEqual(await ordinaryCandidate(records, model, input), { text: '鲜红的' })
  assert.deepEqual(calls, [{ mode: 'word', sourceLang: 'en', targetLang: 'zh', sourceText: 'A red apple',
    before: '一个', selection: '红色', after: '苹果' }])
  await assert.rejects(ordinaryCandidate(records, model, { ...input, draftText: '🍎红', start: 1, end: 2 }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(ordinaryCandidate(records, { rewrite: async () => { records.replace(); return '新词' } }, input),
    { code: 'CONFLICT' })
  await assert.rejects(ordinaryCandidate(records, model, input), { code: 'CONFLICT' })
  assert.equal(calls.length, 1)
})

function previewFixture({ baseURL = 'https://model.invalid/v1', api = 'openai-completions' } = {}) {
  const routeForm = { revision: 1 }
  const modelForm = { revision: 2, value: { previewDefault: { connectionId: 'retired-id', model: 'legacy' } } }
  const providers = { 'preview-id': { baseURL, api, apiKeyEnv: 'PREVIEW_KEY', models: [{ id: 'm' }] } }
  return { resolve: () => ({ provider: 'preview-id', model: 'm' }),
    referenceForms: () => ({ routeForm, modelForm, providers }), savedModels: () => [],
    previewOptions: () => [{ connectionId: 'preview-id', model: 'm' }], routeForm, route: providers['preview-id'] }
}
const credentials = { async resolve(ref) { assert.equal(ref, 'PREVIEW_KEY'); return { value: 'synthetic' } } }
function previewRequest(settings) {
  return { revision: describeOrdinaryPreview(settings).preview.revision, confirmed: true,
    sourceText: 'The library opens at nine.', sourceLang: 'en', targetLang: 'zh' }
}
const previewResponse = () => new Response(JSON.stringify({ choices: [{ message: { content: '译文' }, finish_reason: 'stop' }] }))

test('preview sends only the disclosed text to the exact, explicitly confirmed route and rejects redirects', async () => {
  const settings = previewFixture()
  const body = previewRequest(settings)
  let sends = 0
  const fetcher = async (url, init) => {
    sends++
    assert.equal(url, 'https://model.invalid/v1/chat/completions')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer synthetic')
    const payload = JSON.parse(init.body)
    assert.equal(payload.model, 'm')
    assert.deepEqual(JSON.parse(payload.messages[1].content),
      { sourceText: 'The library opens at nine.', sourceLang: 'en', targetLang: 'zh' })
    return previewResponse()
  }
  await assert.rejects(runOrdinaryPreview(settings, credentials, { ...body, confirmed: false }, undefined, fetcher),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(sends, 0)
  assert.deepEqual(await runOrdinaryPreview(settings, credentials, body, undefined, fetcher), { text: '译文' })
  settings.routeForm.revision++
  assert.equal(previewRequest(settings).revision, body.revision, 'unrelated config does not revoke consent')
  settings.route.baseURL = 'https://new-model.invalid/v1'
  await assert.rejects(runOrdinaryPreview(settings, credentials, body, undefined, fetcher), { code: 'CONFLICT' })
  assert.equal(sends, 1)
  await assert.rejects(runOrdinaryPreview(settings, credentials, previewRequest(settings), undefined, async () =>
    new Response(null, { status: 307, headers: { Location: 'https://other.invalid' } })), { code: 'UPSTREAM_FAILURE' })
})

test('preview fails closed on ambiguous route, stale credential wait, cancellation, and result arriving after a route update', async () => {
  for (const route of [
    { baseURL: 'https://user:secret@model.invalid/v1' }, { baseURL: 'https://model.invalid/v1?key=x' },
    { baseURL: 'http://remote.invalid/v1' }, { api: 'anthropic-messages' },
  ]) assert.ok(describeOrdinaryPreview(previewFixture(route)).preview.unavailableReason)
  const settings = previewFixture()
  let sends = 0
  await assert.rejects(runOrdinaryPreview(settings, { async resolve() {
    settings.route.baseURL = 'https://new-model.invalid/v1'
    return { value: 'synthetic' }
  } }, previewRequest(settings), undefined, async () => { sends++; return previewResponse() }), { code: 'CONFLICT' })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runOrdinaryPreview(settings, credentials, previewRequest(settings), controller.signal,
    async () => { sends++; return previewResponse() }), { code: 'UPSTREAM_FAILURE' })
  assert.equal(sends, 0)
  await assert.rejects(runOrdinaryPreview(settings, credentials, previewRequest(settings), undefined, async () => {
    settings.route.baseURL = 'https://other-model.invalid/v1'
    return previewResponse()
  }), { code: 'CONFLICT' })
})

test('the explicit formal service drives real HTTP preview and redirects cannot replay text or credentials', async t => {
  const { createApp } = await import('../src/app.mjs')
  const { serve } = await import('./fixtures/owner-http.mjs')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createServer } = await import('node:http')
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-preview-operation-'))
  const urls = [], received = []
  let redirect = false
  const closed = []
  t.after(async () => {
    for (const close of closed.reverse()) await close()
    await rm(dir, { recursive: true, force: true })
  })
  async function listen(handler) {
    const server = createServer(handler)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    closed.push(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
    return 'http://127.0.0.1:' + server.address().port
  }
  const unintended = await listen((req, res) => { urls.push(req.url); res.end('unexpected') })
  const intended = await listen(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received.push({ path: req.url, auth: req.headers.authorization, payload: JSON.parse(Buffer.concat(chunks)) })
    if (redirect) { res.writeHead(307, { Location: unintended + '/unexpected' }); res.end(); return }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '已预览' } }] }))
  })
  const app = await createApp({ store: join(dir, 'records.sqlite'), settingsDir: join(dir, 'settings') })
  closed.push(() => app.dispose())
  assert.equal((await app.operations.invoke('getOrdinaryPreview')).preview, null)
  const modelRef = { connectionId: 'local', model: 'fixture+/同名' }
  const configured = { model: modelRef.model, api: 'openai-completions', contextWindow: 8192, maxTokens: 512 }
  await app.operations.invoke('updateSettings', { ...configured, provider: 'default-local', baseURL: unintended + '/v1' })
  const { settings } = await app.operations.invoke('updateSettings', { ...configured, provider: modelRef.connectionId,
    baseURL: intended + '/v1', credentialRef: 'LOCAL_ORDINARY_PREVIEW_KEY', select: false })
  await app.operations.invoke('setCredential', { ref: 'LOCAL_ORDINARY_PREVIEW_KEY', value: 'fixture-secret' })
  await app.operations.invoke('updatePreviewSettings', { reference: modelRef,
    selectedRevision: settings.revisions.selected, routesRevision: settings.revisions.routes })
  const server = await serve(app, { port: 0, mcp: false })
  closed.push(() => server.close())
  const url = server.url + '/api/ordinary/preview'
  const previous = await (await fetch(url)).json()
  assert.equal(previous.preview.connectionId, 'default-local')
  assert.equal(previous.preview.destination, unintended + '/v1/chat/completions')
  assert.equal((await fetch(url + '?connectionId=local')).status, 400)
  const unavailable = await (await fetch(url + '?' + new URLSearchParams({ ...modelRef, connectionId: 'missing' }))).json()
  assert.ok(unavailable.preview.unavailableReason)
  assert.equal(unavailable.preview.destination, undefined)
  const { preview } = await (await fetch(url + '?' + new URLSearchParams(modelRef))).json()
  assert.equal(preview.model, modelRef.model)
  assert.equal(preview.connectionId, modelRef.connectionId)
  assert.notEqual(preview.revision, previous.preview.revision)
  assert.equal(preview.destination, intended + '/v1/chat/completions')
  assert.equal(preview.maxTokens, 512)
  assert.doesNotMatch(JSON.stringify(preview), /fixture-secret/)
  assert.deepEqual(received, [])
  const base = { revision: preview.revision, confirmed: true, sourceText: 'Please close the door when you leave.', sourceLang: 'en', targetLang: 'zh' }
  const request = { ...base, modelRef }
  const post = body => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await post(base)).status, 409, 'explicit preview cannot be sent with an omitted ref')
  assert.equal((await post({ ...request, modelRef: { ...modelRef, connectionId: 'default-local' } })).status, 409)
  assert.equal((await post({ ...request, revision: previous.preview.revision })).status, 409)
  assert.equal((await post({ ...request, confirmed: false })).status, 400)
  assert.deepEqual(received, [])
  assert.deepEqual(urls, [])
  assert.equal((await (await post(request)).json()).text, '已预览')
  assert.equal(received[0].auth, 'Bearer fixture-secret')
  assert.equal(received[0].payload.model, modelRef.model)
  assert.equal(received[0].payload.max_tokens, preview.maxTokens)
  assert.deepEqual(JSON.parse(received[0].payload.messages[1].content),
    { sourceText: 'Please close the door when you leave.', sourceLang: 'en', targetLang: 'zh' })
  redirect = true
  await assert.rejects(app.operations.invoke('ordinaryPreview', request), { code: 'UPSTREAM_FAILURE' })
  assert.equal(received.length, 2)
  assert.deepEqual(urls, [])
  assert.deepEqual(app.records.listDocuments(), [])
})

test('real replacement HTTP operation calls only the chosen provider route', async t => {
  const { createApp } = await import('../src/app.mjs')
  const { serve } = await import('./fixtures/owner-http.mjs')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createServer } = await import('node:http')
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-rewrite-operation-'))
  const cleanup = []
  t.after(async () => {
    try { for (const close of cleanup.reverse()) await close() }
    finally { await rm(dir, { recursive: true, force: true }) }
  })
  const calls = []
  const mock = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push([req.url, JSON.parse(Buffer.concat(chunks)).model])
    res.setHeader('Content-Type', 'text/event-stream')
    res.end([
      { choices: [{ delta: { role: 'assistant', content: '鲜红的' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
  })
  await new Promise((resolve, reject) => { mock.once('error', reject); mock.listen(0, '127.0.0.1', resolve) })
  cleanup.push(() => new Promise(resolve => { mock.close(resolve); mock.closeAllConnections() }))
  const app = await createApp({ store: join(dir, 'records.sqlite'), settingsDir: join(dir, 'settings') })
  cleanup.push(() => app.dispose())
  const provider = (connectionId, model, select) => ({ provider: connectionId, model, select,
    api: 'openai-completions', baseURL: `http://127.0.0.1:${mock.address().port}/${connectionId}/v1`,
    contextWindow: 8192, maxTokens: 512, credentialRef: 'LOCAL_ORDINARY_REWRITE_KEY' })
  await app.operations.invoke('updateSettings', provider('default-local', 'default-model', true))
  await app.operations.invoke('updateSettings', provider('editor-local', 'editor-model', false))
  await app.operations.invoke('setCredential', { ref: 'LOCAL_ORDINARY_REWRITE_KEY', value: 'fixture-secret' })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'A red apple.' }, { language: 'en' })
  const [unit] = app.records.listUnits(document.id, { targetLang: 'zh' })
  const endpoint = await serve(app, { port: 0, mcp: false })
  cleanup.push(() => endpoint.close())
  const request = { ...input, docId: document.id, unitId: unit.id, baseRevisionId: null }
  const post = body => fetch(endpoint.url + '/api/ordinary/candidate', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const selected = await post({ ...request, modelRef: { connectionId: 'editor-local', model: 'editor-model' } })
  assert.equal(selected.status, 200)
  assert.equal((await selected.json()).text, '鲜红的')
  const invalid = await post({ ...request, modelRef: { connectionId: 'missing', model: 'editor-model' } })
  assert.equal((await invalid.json()).error.code, 'PRECONDITION_FAILED')
  assert.deepEqual(calls, [['/editor-local/v1/chat/completions', 'editor-model']])
  assert.equal((await (await post(request)).json()).text, '鲜红的')
  assert.deepEqual(calls, [['/editor-local/v1/chat/completions', 'editor-model'],
    ['/default-local/v1/chat/completions', 'default-model']])
})
