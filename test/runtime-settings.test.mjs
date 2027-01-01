import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import { DEFAULT_TRANSLATION_TIMEOUT_MS, MAX_TRANSLATION_TIMEOUT_MS } from '../src/request-timeout.mjs'
import { serve } from './fixtures/owner-http.mjs'

async function fixture(t, { modelService = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-runtime-settings-'))
  let app
  let web
  t.after(async () => {
    await web?.close()
    await app?.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const open = async () => {
    await web?.close()
    web = null
    await app?.dispose()
    app = null
    app = await createApp({ store: join(directory, 'records.sqlite'),
      ...(modelService ? { settingsDir: join(directory, 'profile') } : {}) })
    web = await serve(app, { port: 0 })
    return app
  }
  await open()
  async function request(path, body) {
    const opts = body === undefined ? {} : { method: path.includes('/translate') ? 'POST' : 'PATCH',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    const response = await fetch(web.url + '/api' + path, opts)
    return { status: response.status, body: await response.json() }
  }
  async function read() {
    const result = await request('/settings/runtime')
    assert.equal(result.status, 200)
    return result.body.settings
  }
  async function update(timeoutMs, revision) {
    return request('/settings/runtime', { timeoutMs, revision: revision ?? (await read()).revision })
  }
  async function submit(docId) {
    const result = await request('/documents/' + docId + '/translate', { targetLang: 'zh-CN' })
    assert.equal(result.status, 200)
    return result.body.taskId
  }
  async function mcp(operation, args) {
    const client = new Client({ name: 'runtime-settings-integration-test', version: '1.0.0' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(web.url + '/mcp')))
      const value = await client.callTool({ name: 'ivoraige_runtime_settings_' + operation, arguments: args })
      assert.equal(value.isError, undefined, JSON.stringify(value.structuredContent))
      return value.structuredContent.settings
    } finally { await client.close() }
  }
  return { get app() { return app }, open, read, update, submit, mcp }
}

const modelSettings = (baseURL, timeoutMs) => ({
  provider: 'local', model: 'fixture', api: 'openai-completions', baseURL,
  credentialRef: 'IVORAIGE_RUNTIME_FIXTURE', contextWindow: 8192, maxTokens: 256,
  ...(timeoutMs !== undefined ? { timeoutMs } : {}),
})

test('HTTP owns a versioned global default; explicit models stay explicit, clearing restores inheritance', async t => {
  const f = await fixture(t)
  assert.deepEqual((await f.read()).translationTimeout, {
    overrideMs: null, effectiveMs: DEFAULT_TRANSLATION_TIMEOUT_MS, source: 'built-in',
    builtInMs: DEFAULT_TRANSLATION_TIMEOUT_MS, maximumMs: MAX_TRANSLATION_TIMEOUT_MS,
  })
  const before = await f.read()
  const rejected = await f.update(MAX_TRANSLATION_TIMEOUT_MS + 1, before.revision)
  assert.equal(rejected.status, 400)
  assert.deepEqual(await f.read(), before)
  const configured = await f.update(9000, before.revision)
  assert.equal(configured.status, 200)
  assert.equal(configured.body.settings.translationTimeout.source, 'global')
  const stale = await f.update(8000, before.revision)
  assert.equal(stale.status, 409)
  assert.equal(stale.body.error.code, 'CONFLICT')

  const url = 'http://127.0.0.1:9999/v1'
  const { settings: explicit } = await f.app.operations.invoke('updateSettings', modelSettings(url, 8000))
  assert.equal(explicit.selected.timeoutMs, 8000)
  assert.deepEqual(explicit.runtimeTimeout, { timeoutMs: 9000, timeoutSource: 'global' })
  const { settings: inherited } = await f.app.operations.invoke('updateSettings', { ...modelSettings(url, null) })
  assert.deepEqual(inherited.selected, { provider: 'local', model: 'fixture', timeoutMs: 9000, timeoutSource: 'global' })
  const { settings: omissionPreserved } = await f.app.operations.invoke('updateSettings', modelSettings(url))
  assert.deepEqual(omissionPreserved.selected, inherited.selected)
  assert.equal(omissionPreserved.savedModels[0].inheritTimeout, true)
  const { settings: newWithoutOverride } = await f.app.operations.invoke('updateSettings', {
    ...modelSettings(url), model: 'inherits-by-default', select: false,
  })
  assert.equal(newWithoutOverride.savedModels.find(item => item.model === 'inherits-by-default').inheritTimeout, true)
  assert.deepEqual(newWithoutOverride.selected, inherited.selected)
  await f.open()
  assert.equal((await f.read()).translationTimeout.overrideMs, 9000)
  assert.deepEqual(f.app.settings.resolve(), inherited.selected)
  const mcpSettings = await f.mcp('get', {})
  assert.deepEqual(mcpSettings, await f.read())
  const reset = await f.mcp('update', { timeoutMs: null, revision: mcpSettings.revision })
  assert.equal(reset.translationTimeout.source, 'built-in')
  assert.deepEqual(await f.read(), reset)
  assert.equal(f.app.settings.resolve().timeoutMs, DEFAULT_TRANSLATION_TIMEOUT_MS)
  assert.equal(f.app.settings.resolve().timeoutSource, 'built-in')
})

test('runtime settings reject drafts from a previous host and accept the current revision', async t => {
  const f = await fixture(t)
  const initial = await f.read()
  const saved = await f.update(9000, initial.revision)
  assert.equal(saved.status, 200)
  const beforeRestart = saved.body.settings
  await f.open()
  const reopened = await f.read()
  assert.equal(reopened.translationTimeout.overrideMs, 9000)

  for (const revision of [initial.revision, beforeRestart.revision]) {
    const stale = await f.update(8000, revision)
    assert.equal(stale.status, 409)
    assert.equal(stale.body.error.code, 'CONFLICT')
    assert.equal(stale.body.error.details.actual, reopened.revision)
    assert.deepEqual(await f.read(), reopened)
  }

  const legacy = await f.update(8000, 0)
  assert.equal(legacy.status, 409)
  assert.equal(legacy.body.error.code, 'CONFLICT')
  assert.deepEqual(await f.read(), reopened)

  const fresh = await f.update(7000, reopened.revision)
  assert.equal(fresh.status, 200)
  assert.equal(fresh.body.settings.translationTimeout.overrideMs, 7000)
})

function output(response, message) {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.end([
    { choices: [{ delta: { role: 'assistant', content: message }, index: 0, finish_reason: null }] },
    { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
  ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n')
}

test('actual queued model request keeps admitted timeout through global edit, pause, and restart', async t => {
  const f = await fixture(t)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const timeoutAborted = Promise.withResolvers()
  const seen = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const source = JSON.parse(JSON.parse(body).messages.find(message => message.role === 'user').content).sourceText
    seen.push(source)
    if (source === 'Third source.') response.once('close', () => timeoutAborted.resolve(!response.writableFinished))
    if (source === 'First source.') { started.resolve(); await release.promise }
    else {
      // This is above the new default but far below the original.
      await new Promise(resolve => setTimeout(resolve, 550))
    }
    if (!response.destroyed) output(response, '译文')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    release.resolve()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const url = 'http://127.0.0.1:' + server.address().port + '/v1'
  await f.app.settings.update(modelSettings(url, null))
  await f.app.settings.setCredential({ ref: 'IVORAIGE_RUNTIME_FIXTURE', value: 'fixture-local-only' })
  assert.equal((await f.update(10_000)).status, 200)
  const docs = {}
  for (const label of ['First', 'Second', 'Third']) {
    const { document } = await f.app.records.importDocument({ format: 'txt', content: label + ' source.' },
      { language: 'en', sourceId: 'runtime:' + label })
    docs[label] = document.id
  }
  const first = await f.submit(docs.First)
  await Promise.race([started.promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Loopback request did not start')), 6_000).unref())])
  const second = await f.submit(docs.Second)
  const admitted = f.app.records.getTask(second)
  assert.equal(admitted.state, 'queued')
  assert.deepEqual(admitted.modelAdmission, {
    provider: 'local', model: 'fixture', configurationId: f.app.ctx.get('ivoraige.translationModel').configuration().configurationId,
    timeoutMs: 10_000, timeoutSource: 'global',
  })
  assert.doesNotMatch(JSON.stringify(admitted.modelAdmission), /127\.0\.0\.1|fixture-local-only|IVORAIGE_RUNTIME_FIXTURE/)
  const newDefault = await f.update(150)
  assert.equal(newDefault.status, 200, JSON.stringify(newDefault.body))
  assert.deepEqual(f.app.records.getTask(second).modelAdmission, admitted.modelAdmission)
  await f.app.tasks.pause(second)
  release.resolve()
  assert.equal((await f.app.tasks.wait(first)).state, 'succeeded')
  await f.open()
  assert.equal((await f.read()).translationTimeout.effectiveMs, 150)
  assert.equal(f.app.records.getTask(second).state, 'paused')
  assert.deepEqual(f.app.records.getTask(second).modelAdmission, admitted.modelAdmission)
  const alternate = 'http://127.0.0.1:1/v1'
  const changeDestination = async baseURL => {
    const { revisions } = await f.app.settings.get()
    return f.app.operations.invoke('updateModelConnection', { connectionId: 'local', baseURL,
      allowCredentialDestinationChange: true, routesRevision: revisions.routes, selectedRevision: revisions.selected })
  }
  const rev = (await f.app.settings.get()).revisions
  await assert.rejects(f.app.operations.invoke('updateModelConnection', { connectionId: 'local', baseURL: alternate,
    routesRevision: rev.routes, selectedRevision: rev.selected }), { code: 'PRECONDITION_FAILED' })
  await changeDestination(alternate)
  await f.app.operations.invoke('resumeTask', { taskId: second })
  const mismatch = await f.app.tasks.wait(second)
  assert.equal(mismatch.state, 'failed')
  assert.equal(mismatch.stats.llmCalls, 0)
  assert.match(mismatch.error.message, /Model configuration changed since task admission/)
  await changeDestination(url)
  await f.app.operations.invoke('resumeTask', { taskId: second })
  const resumed = await f.app.tasks.wait(second)
  assert.equal(resumed.state, 'succeeded', JSON.stringify(resumed.error))
  assert.equal(resumed.promptSelection.timeoutMs, 10_000)

  const third = await f.submit(docs.Third)
  const timedOut = await f.app.tasks.wait(third)
  assert.equal(timedOut.state, 'failed')
  assert.match(timedOut.error.message, /timed out.*resume/i)
  assert.equal(timedOut.modelAdmission.timeoutMs, 150)
  assert.equal(timedOut.stats.llmCalls, 1)
  assert.equal(await Promise.race([timeoutAborted.promise, new Promise(resolve =>
    setTimeout(() => resolve(false), 2000).unref())]), true)
  assert.deepEqual(seen, ['First source.', 'Second source.', 'Third source.'])
})


test('new task admitted without a model cannot pick up a later default on resume', async t => {
  const f = await fixture(t)
  let calls = 0
  const server = createServer((_request, response) => { calls++; output(response, '不应生成') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const url = 'http://127.0.0.1:' + server.address().port + '/v1'
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'Only a new task may generate.' },
    { language: 'en', sourceId: 'runtime:unconfigured-at-admission' })
  const old = await f.submit(document.id)
  const firstResult = await f.app.tasks.wait(old)
  assert.equal(firstResult.state, 'failed')
  assert.equal(firstResult.stats.llmCalls, 0)
  assert.equal(f.app.records.getTask(old).modelAdmission, null)
  await f.open()
  assert.equal(f.app.records.getTask(old).modelAdmission, null)
  await f.app.settings.update(modelSettings(url, null))
  await f.app.settings.setCredential({ ref: 'IVORAIGE_RUNTIME_FIXTURE', value: 'fixture-local-only' })
  await f.app.operations.invoke('resumeTask', { taskId: old })
  const resumed = await f.app.tasks.wait(old)
  assert.equal(resumed.id, old)
  assert.equal(resumed.state, 'failed')
  assert.equal(resumed.error.stage, 'translate')
  assert.match(resumed.error.message, /start a new translation/)
  assert.equal(resumed.stats.llmCalls, 0)
  assert.equal(calls, 0)
  const fresh = await f.submit(document.id)
  assert.equal((await f.app.tasks.wait(fresh)).state, 'succeeded')
  assert.equal(calls, 1)
})

test('new task admitted without a mounted model service cannot pick up a later model on resume', async t => {
  const f = await fixture(t, { modelService: false })
  assert.equal(f.app.ctx.get('ivoraige.translationModel'), undefined)
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'Requires translation.' },
    { language: 'en', sourceId: 'runtime:no-service-at-admission' })
  const admitted = await f.submit(document.id)
  const first = await f.app.tasks.wait(admitted)
  assert.equal(first.state, 'failed')
  assert.equal(first.stats.llmCalls, 0)

  await f.open()
  assert.equal(f.app.ctx.get('ivoraige.translationModel'), undefined)
  let calls = 0
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    async translate() {
      calls++
      return { text: 'Fixture translation.', modelId: 'fixture', promptVersion: 'test',
        tokens: { input: null, output: null } }
    }
  }
  await f.app.ctx.plugin(Model)
  await f.app.operations.invoke('resumeTask', { taskId: admitted })
  const resumed = await f.app.tasks.wait(admitted)
  assert.equal(resumed.id, admitted)
  assert.equal(resumed.state, 'failed')
  assert.equal(resumed.error.stage, 'translate')
  assert.match(resumed.error.message, /start a new translation/)
  assert.equal(resumed.stats.llmCalls, 0)
  assert.equal(calls, 0)
  assert.equal(first.modelAdmission, null)
  assert.equal(f.app.records.getTask(admitted).modelAdmission, null)

  // A mounted translate-only provider remains compatible despite not offering freezeAdmission.
  const fresh = await f.submit(document.id)
  assert.equal((await f.app.tasks.wait(fresh)).state, 'succeeded')
  assert.equal(f.app.records.getTask(fresh).modelAdmission, undefined)
  assert.equal(calls, 1)
})
