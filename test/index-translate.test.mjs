// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici'
import { createApp } from '../src/app.mjs'
import { describeOrdinaryPreview, runOrdinaryPreview } from '../src/ordinary-tools.mjs'
import { completionChunks } from '../src/chat-completion.mjs'
import { selectSavedService } from '../src/translation-selection.mjs'

const presetId = 'bilibili-index-translate'
const model = 'Index-Translate-35B-A3B'
const origin = 'https://index-translate.bilibili.com'
const revisions = settings => ({ routesRevision: settings.revisions.routes, selectedRevision: settings.revisions.selected })
const completion = (usage) => ({ choices: [{ finish_reason: 'stop', message: { content: '请关门。' } }], usage })

const sse = { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }
const frame = (text, finish_reason = null) => 'data: ' +
  JSON.stringify({ choices: [{ delta: { content: text }, finish_reason }] }) + '\r\n\r\n'
const end = 'data: [DONE]\r\n\r\n'

async function fixture(t) {
  const previous = getGlobalDispatcher()
  const agent = new MockAgent()
  agent.disableNetConnect()
  setGlobalDispatcher(agent)
  const calls = []
  const dispatch = agent.dispatch.bind(agent)
  agent.dispatch = (options, handler) => {
    calls.push(options)
    return dispatch(options, handler)
  }
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-index-'))
  const options = { settingsDir: join(root, 'profile'), store: join(root, 'store.sqlite') }
  let app
  t.after(async () => {
    setGlobalDispatcher(previous)
    await agent.close()
    await app?.dispose()
    await rm(root, { recursive: true, force: true })
  })
  app = await createApp(options)
  const invoke = (id, params = {}) => app.operations.invoke(id, params)
  const get = async () => (await invoke('getSettings')).settings
  const select = async (options = {}) => (await invoke('selectModelPreset',
    { presetId, confirmed: true, ...revisions(await get()), ...options })).settings
  const translate = async (content = 'Please close the door.') => {
    const { document } = await app.records.importDocument({ format: 'txt', content }, { language: 'en' })
    const { taskId } = await invoke('translate', { docId: document.id, mode: 'direct', targetLang: 'zh-CN' })
    return { docId: document.id, translationTaskId: taskId }
  }
  return { calls, invoke, get, select, translate, get app() { return app },
    endpoint: () => agent.get(origin).intercept({ path: '/v1/chat/completions', method: 'POST' }),
    async restart() { await app.dispose(); app = await createApp(options) } }
}

test('public preset requires confirmation, stays local until generation and reuses a private-profile route', async t => {
  const f = await fixture(t)
  const before = await f.get()
  assert.deepEqual(before.publicPresets, [{ id: presetId, label: 'bilibili', model, baseURL: origin + '/v1' }])
  await assert.rejects(f.select({ confirmed: false }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(f.select({ presetId: 'unknown' }), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual((await f.get()).routes, {})
  const selected = await f.select()
  assert.equal(selected.selected.model, model)
  assert.equal(selected.savedModels.length, 1)
  assert.equal(selected.savedModels[0].credentialRequired, false)
  assert.equal(selected.routes[selected.selected.provider].apiKeyEnv, undefined)
  await assert.rejects(f.select(revisions(before)), { code: 'CONFLICT' })
  assert.deepEqual((await f.select()).revisions, selected.revisions)
  await f.restart()
  assert.deepEqual((await f.select()).selected, selected.selected)
  assert.equal(f.calls.length, 0)
  const { settings } = await f.invoke('clearTranslationModel', { selectedRevision: (await f.get()).revisions.selected })
  assert.equal((await f.select()).selected.provider, selected.selected.provider)
  assert.equal(Object.keys(settings.routes).length, 1)
  const cleared = await f.invoke('clearTranslationModel', { selectedRevision: (await f.get()).revisions.selected })
  await f.invoke('removeModelReference', { connectionId: selected.selected.provider, ...revisions(cleared.settings) })
  assert.deepEqual((await f.get()).routes, {})
  assert.equal(f.calls.length, 0)
})

test('an existing keyed connection survives selecting and switching away from the public route', async t => {
  const f = await fixture(t)
  const { settings } = await f.invoke('updateSettings', { newConnection: true, provider: presetId,
    api: 'openai-completions', model, baseURL: origin + '/v1', credentialRef: 'PRIVATE_TEST_KEY',
    contextWindow: 8192, maxTokens: 4096, ...revisions(await f.get()) })
  const other = settings.selected.provider
  const result = await f.select()
  assert.notEqual(result.selected.provider, other)
  assert.equal(result.routes[other].apiKeyEnv, 'PRIVATE_TEST_KEY')
  assert.equal(result.routes[result.selected.provider].apiKeyEnv, undefined)
  const switched = await f.invoke('updateSettings', selectSavedService(result, settings.selected))
  assert.equal(switched.settings.selected.provider, other)
  assert.equal(f.calls.length, 0)
})

test('DSH dispatches a keyless completion and frozen export performs no additional request', async t => {
  const f = await fixture(t)
  await f.select()
  await f.restart()
  f.endpoint().reply(200, ': heartbeat\r\n\r\n' + frame('请关') + frame('门。', 'stop') +
    'data:{"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4}}\r\n\r\n' + end, sse)
  const ref = await f.translate()
  const done = await f.app.tasks.wait(ref.translationTaskId)
  assert.equal(done.state, 'succeeded', JSON.stringify({ error: done.error, calls: f.calls.length }))
  assert.deepEqual(done.stats.tokens.translation, { input: 11, output: 4 })
  assert.equal(done.stats.llmCalls, 1)
  assert.equal(f.calls.length, 1)
  const [request] = f.calls
  assert.match(JSON.stringify(request.headers), /Index-Translate-Client\/1\.0/)
  assert.doesNotMatch(JSON.stringify(request.headers), /authorization|api-key|cookie/i)
  const body = JSON.parse(request.body)
  assert.partialDeepStrictEqual(body, { temperature: 0, model, stream: true, chat_template_kwargs: { enable_thinking: false } })
  assert.ok(body.max_tokens > 0 && body.max_tokens <= 4096)
  assert.equal(body.messages.length, 1)
  assert.equal(body.messages[0].role, 'user')
  assert.equal(JSON.parse(body.messages[0].content.split('\n\n').at(-1)).sourceText, 'Please close the door.')
  assert.equal((await f.invoke('listDirectTranslationUnits', ref)).items[0].text, '请关门。')
  const { taskId } = await f.invoke('exportDocument', { ...ref, contentMode: 'direct-translation',
    targetLang: 'zh-CN', outputs: [{ format: 'md' }] })
  const exported = await f.app.tasks.wait(taskId)
  assert.equal(exported.state, 'succeeded')
  assert.equal(exported.stats.llmCalls, 0)
  assert.match(await readFile(exported.artifacts[0].path, 'utf8'), /请关门/)
  assert.equal(f.calls.length, 1)
  f.endpoint().reply(200, completion())
  const next = await f.translate('Shut the door, please.')
  const second = await f.app.tasks.wait(next.translationTaskId)
  assert.equal(second.state, 'succeeded')
  assert.deepEqual(second.stats.tokens.translation, { input: null, output: null })
})

test('stream yields deltas before EOF, including a UTF-8 character split between reads', async () => {
  let controller
  const response = new Response(new ReadableStream({ start(value) { controller = value } }), sse)
  const stream = completionChunks(response, reason => new Error(reason))
  const bytes = Buffer.from(frame('译') + frame('文', 'stop') + end)
  const split = bytes.indexOf('译') + 1
  controller.enqueue(bytes.subarray(0, split))
  controller.enqueue(bytes.subarray(split, bytes.indexOf('文')))
  assert.deepEqual((await stream.next()).value, { text: '译' })
  controller.enqueue(bytes.subarray(bytes.indexOf('文')))
  controller.close()
  assert.deepEqual(await Array.fromAsync(stream), [{ text: '文' }])
})

test('the public preview streams on the same keyless route', async t => {
  const f = await fixture(t)
  await f.select()
  const settings = f.app.settings
  const { preview } = describeOrdinaryPreview(settings)
  const result = await runOrdinaryPreview(settings, null, { confirmed: true, revision: preview.revision,
    sourceText: 'Please close the door.', sourceLang: 'en', targetLang: 'zh-CN' }, undefined, async (url, init) => {
    assert.equal(url, origin + '/v1/chat/completions')
    assert.equal(init.headers.Authorization, undefined)
    assert.equal(JSON.parse(init.body).stream, true)
    return new Response(frame('请关') + frame('门。', 'stop') + end, sse)
  })
  assert.deepEqual(result, { text: '请关门。' })
})

test('a public trial requires an explicit saved pair and a fixed example, independent of the default', async t => {
  const f = await fixture(t)
  const saved = await f.select()
  await f.invoke('clearTranslationModel', { selectedRevision: saved.revisions.selected })
  const before = await f.get()
  const input = { confirmed: true, sampleId: 'sunrise', ...revisions(before),
    modelRef: { connectionId: saved.selected.provider, model } }
  const run = patch => f.invoke('trialTranslation', { ...input, ...patch })
  for (const patch of [{ sampleId: 'custom' }, { confirmed: false }, { modelRef: undefined },
    { sourceText: 'private draft' }, { routesRevision: undefined }]) {
    await assert.rejects(run(patch), { code: 'INVALID_ARGUMENT' })
  }
  await assert.rejects(run({ modelRef: { connectionId: 'missing', model } }), { code: 'PRECONDITION_FAILED' })
  await assert.rejects(run({ routesRevision: before.revisions.routes + 1 }), { code: 'CONFLICT' })
  await assert.rejects(run({ selectedRevision: saved.revisions.selected }), { code: 'CONFLICT' })
  assert.equal(f.calls.length, 0)
  f.endpoint().reply(200, frame('太阳从东方') + frame('升起。', 'stop') + end, sse)
  assert.deepEqual(await run(), { text: '太阳从东方升起。', tokens: { input: null, output: null }, apiVersion: '2.0' })
  assert.equal(f.calls.length, 1)
  const request = JSON.parse(f.calls[0].body)
  assert.equal(request.model, model)
  assert.equal(request.max_tokens, 512)
  assert.doesNotMatch(JSON.stringify(f.calls[0].headers), /authorization|api-key|cookie/i)
  assert.deepEqual(JSON.parse(request.messages[0].content.split('\n\n').at(-1)),
    { sourceLang: 'en', targetLang: 'zh-CN', sourceText: 'The sun rises in the east.' })
  assert.deepEqual(await f.get(), before)
  assert.deepEqual((await f.invoke('listTasks')).items, [])
  assert.deepEqual((await f.invoke('listDocuments')).items, [])
})

test('trial rejects echoed or incomplete output and reports rate limits and timeouts without replaying', async t => {
  const f = await fixture(t)
  const saved = await f.select()
  const run = () => f.invoke('trialTranslation', { sampleId: 'weather', confirmed: true,
    ...revisions(saved), modelRef: { connectionId: saved.selected.provider, model } })
  f.endpoint().reply(200, { choices: [{ finish_reason: 'stop', message: { content: '今天天气很好。' } }] })
  await assert.rejects(run(), { code: 'UPSTREAM_FAILURE' })
  f.endpoint().reply(200, { choices: [{ finish_reason: 'length', message: { content: 'The weather' } }] })
  await assert.rejects(run(), { code: 'UPSTREAM_FAILURE' })
  f.endpoint().reply(429, { error: { message: 'untrusted service response' } })
  await assert.rejects(run(), error => error.code === 'UPSTREAM_FAILURE' && error.details.reason === 'rate-limited' &&
    !error.message.includes('untrusted'))
  f.endpoint().reply(504, 'untrusted service response')
  await assert.rejects(run(), error => error.code === 'UPSTREAM_FAILURE' && error.details.reason === 'upstream-timeout' &&
    !error.message.includes('untrusted'))
  assert.equal(f.calls.length, 4)
  assert.deepEqual((await f.invoke('listTasks')).items, [])
})

test('rate limiting, redirects and malformed replies stop without retry or partial writes', async t => {
  const f = await fixture(t)
  await f.select()
  const cases = [[429, 'private-error'], [504, 'private-error'], [302, '', { headers: { location: 'https://other.invalid/' } }],
    [200, '{invalid'], [200, { choices: [{ finish_reason: 'length', message: { content: 'truncated' } }] }],
    [200, { choices: [{ finish_reason: 'stop', message: { content: '  ' } }] }],
    [200, 'x'.repeat(131073)], [200, frame('truncated', 'stop'), sse],
    [200, frame('truncated') + end, sse], [200, frame('truncated', 'length') + end, sse],
    [200, frame('truncated') + 'data: {invalid\n\n' + end, sse]]
  for (const [i, [code, data, options]] of cases.entries()) {
    f.endpoint().reply(code, data, options)
    const ref = await f.translate('The door is shut. ' + i)
    const failed = await f.app.tasks.wait(ref.translationTaskId)
    assert.equal(failed.state, 'failed', String(code))
    assert.equal(failed.stats.llmCalls, 1)
    assert.equal(f.calls.length, i + 1)
    assert.doesNotMatch(JSON.stringify(failed.error), /private-error|sourceText|truncated|invalid/)
    if (code === 429) assert.match(failed.error.message, /rate limit/i)
    if (code === 504) assert.match(failed.error.message, /timed out.*resume/i)
    assert.equal(f.app.records.hasDirectTranslation(), false)
  }
})

test('active translation keeps its route, cancellation stops the request and permits explicit switching', async t => {
  const f = await fixture(t)
  const selected = await f.select()
  const { promise, resolve } = Promise.withResolvers()
  f.endpoint().reply(() => { resolve(); return { statusCode: 200, data: completion() } }).delay(800)
  const { translationTaskId } = await f.translate()
  await Promise.race([promise, f.app.tasks.wait(translationTaskId).then(() => assert.fail('no request'))])
  const clear = () => f.invoke('clearTranslationModel', { selectedRevision: selected.revisions.selected })
  await assert.rejects(clear(), { code: 'CONFLICT' })
  await assert.rejects(f.select(), { code: 'CONFLICT' })
  await f.app.tasks.cancel(translationTaskId)
  assert.equal((await f.app.tasks.wait(translationTaskId)).state, 'canceled')
  assert.equal(f.app.records.hasDirectTranslation(), false)
  await clear()
  assert.equal(f.calls.length, 1)
})

test('a retry reuses the saved public connection if selecting the default failed', async t => {
  const f = await fixture(t)
  const { settings } = f.app.ctx
  const mutate = settings.mutate
  const second = t.mock.method(settings, 'mutate', function (ns, ...args) {
    if (ns === 'ivoraige-model') throw new Error('failed to save selection')
    return mutate.call(this, ns, ...args)
  })
  let saved
  await assert.rejects(f.select(), error => {
    saved = error.details?.partialSave?.connectionId
    return error.code === 'UPSTREAM_FAILURE' && !!saved
  })
  second.mock.restore()
  await f.restart()
  const recovered = await f.select()
  assert.deepEqual(Object.keys(recovered.routes), [saved])
  assert.equal(recovered.selected.provider, saved)
  assert.equal(f.calls.length, 0)
})
