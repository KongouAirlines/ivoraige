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
  const modelForm = { revision: 2, value: { previewDefault: { connectionId: 'preview-id', model: 'm' } } }
  const providers = { 'preview-id': { baseURL, api, apiKeyEnv: 'PREVIEW_KEY', models: [{ id: 'm' }] } }
  return { referenceForms: () => ({ routeForm, modelForm, providers }), savedModels: () => [],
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

test('real DSH-selected preview sends via loopback only, and a redirect cannot replay text or bearer token', async t => {
  const { createApp } = await import('../src/app.mjs')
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
  const { settings } = await app.operations.invoke('updateSettings', { provider: 'local', model: 'preview-fixture',
    api: 'openai-completions', baseURL: intended + '/v1', credentialRef: 'LOCAL_ORDINARY_PREVIEW_KEY',
    contextWindow: 8192, maxTokens: 512, select: false })
  await app.operations.invoke('setCredential', { ref: 'LOCAL_ORDINARY_PREVIEW_KEY', value: 'fixture-secret' })
  await app.operations.invoke('updatePreviewSettings', { reference: { connectionId: 'local', model: 'preview-fixture' },
    selectedRevision: settings.revisions.selected, routesRevision: settings.revisions.routes })
  const { preview } = await app.operations.invoke('getOrdinaryPreview')
  assert.equal(preview.destination, intended + '/v1/chat/completions')
  assert.equal(preview.maxTokens, 512)
  assert.doesNotMatch(JSON.stringify(preview), /fixture-secret/)
  assert.deepEqual(received, [])
  const request = { revision: preview.revision, confirmed: true, sourceText: 'Please close the door when you leave.', sourceLang: 'en', targetLang: 'zh' }
  assert.equal((await app.operations.invoke('ordinaryPreview', request)).text, '已预览')
  assert.equal(received[0].auth, 'Bearer fixture-secret')
  assert.equal(received[0].payload.max_tokens, preview.maxTokens)
  assert.deepEqual(JSON.parse(received[0].payload.messages[1].content),
    { sourceText: 'Please close the door when you leave.', sourceLang: 'en', targetLang: 'zh' })
  redirect = true
  await assert.rejects(app.operations.invoke('ordinaryPreview', request), { code: 'UPSTREAM_FAILURE' })
  assert.equal(received.length, 2)
  assert.deepEqual(urls, [])
  assert.deepEqual(app.records.listDocuments(), [])
})
