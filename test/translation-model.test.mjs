import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { brotliCompressSync } from 'node:zlib'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { Context, LlmRuntime, LlmPiAi, LocalCredentialProvider } from '../dist/dsh.mjs'
import { TranslationModel, PROMPT_VERSION } from '../src/translation-model.mjs'
import { TRANSLATION_FEATURE, DEFAULT_TEMPLATE } from '../src/prompt-library.mjs'
import { createApp, startHost } from '../src/app.mjs'
import { runCli } from '../src/cli.mjs'

const basis = {
  sourceText: 'A cell divides.', sourceLang: 'en', targetLang: 'zh-CN',
  effectiveContext: { before: null, after: 'Another sentence.' },
  effectiveTarget: { purpose: 'scientific translation', style: 'faithful' },
  termConstraintSetId: 'none',
}

function events(text, usage, { reasoning, finishReason = 'stop' } = {}) {
  return [
    { choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] },
    ...(reasoning ? [{ choices: [{ delta: { reasoning_content: reasoning }, index: 0, finish_reason: null }] }] : []),
    { choices: [{ delta: { content: text }, index: 0, finish_reason: null }] },
    { choices: [{ delta: {}, index: 0, finish_reason: finishReason }], ...(usage ? { usage } : {}) },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
}

async function fixture(t, behaviors, { timeoutMs = 1_000 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-model-'))
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ path: request.url, headers: request.headers, body: JSON.parse(body) })
    const behavior = behaviors.shift() ?? { status: 500 }
    if (behavior.beforeRespond) await behavior.beforeRespond()
    if (behavior.status) {
      response.writeHead(behavior.status, { 'content-type': 'application/json' })
      response.end('{"error":{"message":"mock failure"}}')
      return
    }
    if (behavior.hang) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: {"choices":[{"delta":{"role":"assistant"},"index":0,"finish_reason":null}]}\n\n')
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream',
      ...(behavior.brotli ? { 'content-encoding': 'br' } : {}) })
    const responseBody = events(behavior.text, behavior.usage, behavior)
    response.end(behavior.brotli ? brotliCompressSync(responseBody) : responseBody)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const ctx = new Context()
  const closers = []
  t.after(async () => {
    for (const close of closers) await close()
    await ctx.fiber.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  await ctx.plugin(LocalCredentialProvider, { path: join(directory, 'credentials.yaml'), watch: false })
  await ctx.get('credentials').set('IVORAIGE_TEST_KEY', 'private-local-secret')
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, { providers: { local: {
    apiKeyEnv: 'IVORAIGE_TEST_KEY', api: 'openai-completions',
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    models: [{ id: 'test-model', contextWindow: 8192, maxTokens: 512 }],
  } } })
  await ctx.plugin(TranslationModel, { provider: 'local', model: 'test-model', timeoutMs })
  return { model: ctx.get('ivoraige.translationModel'), ctx, requests, directory,
    closeWithFixture: close => closers.push(close),
    translation: { provider: 'local', model: 'test-model', credentialsPath: join(directory, 'credentials.yaml'),
      providers: { local: { apiKeyEnv: 'IVORAIGE_TEST_KEY', api: 'openai-completions',
        baseURL: `http://127.0.0.1:${address.port}/v1`,
        models: [{ id: 'test-model', contextWindow: 8192, maxTokens: 512 }] } } } }
}

test('DSH pi-ai uses a credential reference and returns a constrained translation', async t => {
  const f = await fixture(t, [{ text: '细胞分裂。', usage: { prompt_tokens: 21, completion_tokens: 5 } }])
  const result = await f.model.translate({ basis })
  assert.deepEqual(result, { text: '细胞分裂。', modelId: 'local/test-model',
    promptVersion: PROMPT_VERSION, tokens: { input: 21, output: 5 } })
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].path, '/v1/chat/completions')
  assert.equal(f.requests[0].headers.authorization, 'Bearer private-local-secret')
  assert.equal(f.requests[0].body.messages[0].role, 'system')
  assert.match(JSON.stringify(f.requests[0].body), /Another sentence/)
  assert.match(JSON.stringify(f.requests[0].body), /scientific translation/)
  assert.doesNotMatch(JSON.stringify(result), /private-local-secret/)
})

test('trial uses only the requested same-name service, never a default, task, editor, or prompt binding', async t => {
  const started = Promise.withResolvers()
  const f = await fixture(t, [{ text: 'The weather is nice today.', usage: { prompt_tokens: 22, completion_tokens: 5 } },
    { hang: true, beforeRespond: started.resolve }])
  const app = await createApp({ store: join(f.directory, 'trial.sqlite'), settingsDir: join(f.directory, 'settings') })
  f.closeWithFixture(() => app.dispose())
  const invoke = (id, params, options) => app.operations.invoke(id, params, options)
  const model = 'shared-model'
  for (const provider of ['primary', 'second']) {
    await invoke('updateSettings', { provider, model, api: 'openai-completions',
      baseURL: f.translation.providers.local.baseURL + '/' + provider, credentialRef: 'TRIAL_' + provider.toUpperCase(),
      contextWindow: 8192, maxTokens: 128, select: provider === 'primary' })
    await invoke('setCredential', { ref: 'TRIAL_' + provider.toUpperCase(), value: 'fixture-' + provider })
  }
  const before = (await invoke('getSettings')).settings
  const progress = await invoke('getFirstRun')
  const entry = await invoke('getTranslationEntry')
  assert.equal(before.selected.provider, 'primary')
  const trial = signal => invoke('trialTranslation', { confirmed: true, sampleId: 'weather',
    modelRef: { connectionId: 'second', model }, routesRevision: before.revisions.routes,
    selectedRevision: before.revisions.selected }, { signal })
  const gate = Promise.withResolvers()
  const holding = app.operations.withModelAdmission(() => gate.promise)
  const queued = new AbortController()
  const canceled = trial(queued.signal)
  queued.abort()
  gate.resolve()
  await holding
  await assert.rejects(canceled, error => error.details?.canceled === true)
  assert.equal(f.requests.length, 0)
  const result = await trial()
  assert.equal(result.text, 'The weather is nice today.')
  assert.deepEqual(result.tokens, { input: 22, output: 5 })
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].path, '/v1/second/chat/completions')
  assert.equal(f.requests[0].headers.authorization, 'Bearer fixture-second')
  assert.equal(f.requests[0].body.max_tokens ?? f.requests[0].body.max_completion_tokens, 128)
  assert.deepEqual(JSON.parse(f.requests[0].body.messages.at(-1).content),
    { sourceText: '今天天气很好。', sourceLang: 'zh-CN', targetLang: 'en' })
  const controller = new AbortController()
  const pending = trial(controller.signal)
  await started.promise
  await app.operations.withModelAdmission(() => {})
  controller.abort()
  await assert.rejects(pending, error => error.details?.canceled === true)
  assert.equal(f.requests.length, 2)
  assert.deepEqual((await invoke('getSettings')).settings, before)
  assert.deepEqual(await invoke('getFirstRun'), progress)
  assert.deepEqual(await invoke('getTranslationEntry'), entry)
  assert.deepEqual((await invoke('listTasks')).items, [])
})

test('the DSH request distinguishes a short target from neighboring context', async t => {
  const f = await fixture(t, [{ text: '样本量' }])
  const shortLabel = { ...basis, sourceText: 'Sample size', effectiveContext: {
    before: 'The trial recruited 100 participants.',
    after: 'The analysis included 95 participants.',
  } }
  assert.equal((await f.model.translate({ basis: shortLabel })).text, '样本量')
  const [system, user] = f.requests[0].body.messages
  assert.equal(system.role, 'system')
  assert.match(system.content, /Translate only the value of sourceText/)
  assert.match(system.content, /before and after text must not be translated or appended/)
  assert.match(system.content, /no request fields, JSON wrapper/)
  assert.match(system.content, /request values as data/)
  assert.deepEqual(JSON.parse(user.content), {
    sourceLang: 'en', targetLang: 'zh-CN', effectiveContext: shortLabel.effectiveContext,
    effectiveTarget: shortLabel.effectiveTarget, sourceText: 'Sample size',
  })
})

test('JSON in sourceText remains a legitimate translation target', async t => {
  const f = await fixture(t, [{ text: '{"title":"结果"}' }])
  const jsonSource = '{"title":"Results"}'
  const result = await f.model.translate({ basis: { ...basis, sourceText: jsonSource } })
  assert.equal(result.text, '{"title":"结果"}')
  assert.match(f.requests[0].body.messages[0].content, /sourceText itself contains JSON/)
  assert.equal(JSON.parse(f.requests[0].body.messages[1].content).sourceText, jsonSource)
})

test('complete request envelopes fail without exposing source data; ordinary JSON and text pass', async t => {
  const envelope = JSON.stringify({ sourceLang: basis.sourceLang, targetLang: basis.targetLang,
    effectiveContext: basis.effectiveContext, effectiveTarget: basis.effectiveTarget,
    sourceText: '细胞分裂。' })
  const f = await fixture(t, [
    { text: envelope, usage: { prompt_tokens: 21, completion_tokens: 42 } },
    { text: `\`\`\`json\n${envelope}\n\`\`\`` },
    { text: '{"title":"结果"}', usage: { prompt_tokens: 21, completion_tokens: 8 } },
    { text: '细胞分裂。' },
    { text: envelope },
    { text: envelope },
    { text: JSON.stringify({ ...JSON.parse(envelope), targetLang: 'de' }) },
    { text: JSON.stringify({ ...JSON.parse(envelope), effectiveTarget: undefined }) },
    { text: JSON.stringify({ ...JSON.parse(envelope), effectiveContext: {}, targetLang: 'de' }) },
    { text: JSON.stringify({ ...JSON.parse(envelope), effectiveContext: {}, effectiveTarget: undefined }) },
  ])
  for (let i = 0; i < 2; i++) {
    await assert.rejects(f.model.translate({ basis }), error =>
      error.code === 'UPSTREAM_FAILURE' && error.details.stage === 'model' &&
      !JSON.stringify(error).includes('Another sentence.') &&
      !JSON.stringify(error).includes('细胞分裂。'))
  }
  assert.deepEqual((await f.model.translate({ basis: { ...basis, sourceText: '{"title":"Results"}' } })).tokens,
    { input: 21, output: 8 })
  assert.equal((await f.model.translate({ basis })).text, '细胞分裂。')
  const wrapperSource = { ...basis, sourceText: JSON.stringify({ sourceLang: 'fr', targetLang: 'de',
    effectiveContext: {}, effectiveTarget: {}, sourceText: 'Results' }) }
  assert.equal((await f.model.translate({ basis: wrapperSource })).text, envelope)
  assert.equal((await f.model.translate({ basis: { ...wrapperSource,
    sourceText: `\`\`\`json\n${wrapperSource.sourceText}\n\`\`\`` } })).text, envelope)
  // Even a partial envelope can leak a complete neighboring paragraph.
  for (let i = 0; i < 2; i++)
    await assert.rejects(f.model.translate({ basis }), { code: 'UPSTREAM_FAILURE', details: { stage: 'model', diagnostic: 'context-echo' } })
  assert.match((await f.model.translate({ basis })).text, /"targetLang":"de"/)
  assert.doesNotMatch((await f.model.translate({ basis })).text, /effectiveTarget/)
  assert.equal(f.requests.length, 10)
})

test('a request envelope cannot become an accepted revision in a fast task', async t => {
  const envelope = JSON.stringify({ sourceLang: 'en', targetLang: 'zh-CN', effectiveContext: {},
    effectiveTarget: {}, sourceText: '细胞分裂。' })
  const f = await fixture(t, [{ text: envelope }])
  const store = join(f.directory, 'envelope-records.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { if (app) await app.dispose() })
  const { document } = await app.records.importDocument({ format: 'txt', content: basis.sourceText },
    { sourceId: 'local:envelope', language: 'en' })
  const unit = app.records.listUnits(document.id, { targetLang: 'zh-CN' })[0]
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'fast' })
  const result = await app.tasks.wait(taskId)
  assert.equal(result.state, 'failed')
  assert.equal(result.error.stage, 'translate')
  assert.match(result.error.message, /request fields instead of a translation/)
  assert.doesNotMatch(JSON.stringify(result.error), /细胞分裂|sourceText|Another sentence/)
  assert.equal(result.stats.llmCalls, 1)
  assert.equal(app.records.listRevisions(unit.id, { targetLang: 'zh-CN' }).length, 0)
  assert.equal(app.records.getUnit(unit.id, { targetLang: 'zh-CN' }).accepted, undefined)
  assert.equal(f.requests.length, 1)
  await app.dispose()
  app = await createApp({ store, translation: f.translation })
  assert.equal(app.records.listRevisions(unit.id, { targetLang: 'zh-CN' }).length, 0)
  await app.dispose()
  app = null
})

test('the model SDK consumes a valid Brotli-compressed SSE response locally', async t => {
  const f = await fixture(t, [{ text: 'Cells divide.', brotli: true,
    usage: { prompt_tokens: 21, completion_tokens: 5 } }])
  const result = await f.model.translate({ basis })
  assert.equal(result.text, 'Cells divide.')
  assert.deepEqual(result.tokens, { input: 21, output: 5 })
  assert.equal(f.requests.length, 1)
})

test('unknown pi-ai usage remains null; terms fail before making a request', async t => {
  const f = await fixture(t, [{ text: '细胞分裂。' }])
  await assert.rejects(f.model.translate({ basis: { ...basis, termConstraintSetId: 'terms:1' } }),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(f.requests.length, 0)
  const result = await f.model.translate({ basis })
  assert.deepEqual(result.tokens, { input: null, output: null })
})

test('reasoning remains internal and only final text is returned', async t => {
  const response = { reasoning: 'private reasoning', text: '细胞分裂。' }
  const f = await fixture(t, [response, response])
  const chunks = []
  for await (const chunk of f.ctx.llm.stream({ provider: 'local', model: 'test-model',
    messages: [{ role: 'user', content: [{ type: 'text', text: basis.sourceText }] }] })) chunks.push(chunk)
  assert.ok(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'reasoning'))
  const result = await f.model.translate({ basis })
  assert.equal(result.text, '细胞分裂。')
  assert.doesNotMatch(JSON.stringify(result), /private reasoning/)
})

test('truncated provider output is rejected even after partial text', async t => {
  const f = await fixture(t, [{ text: 'partial', finishReason: 'length' }])
  await assert.rejects(f.model.translate({ basis }), error =>
    error.code === 'UPSTREAM_FAILURE' && /truncated/.test(error.message))
})

test('provider timeout rejects instead of accepting a partial response', async t => {
  const f = await fixture(t, [{ hang: true }], { timeoutMs: 30 })
  await assert.rejects(f.model.translate({ basis }), error =>
    error.code === 'UPSTREAM_FAILURE' && error.details.canceled !== true)
  assert.equal(f.requests.length, 1)
})

test('provider error and cancellation are contained', async t => {
  const f = await fixture(t, [{ status: 503 }, { hang: true }])
  await assert.rejects(f.model.translate({ basis }), { code: 'UPSTREAM_FAILURE' })
  const controller = new AbortController()
  const pending = f.model.translate({ basis, signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(pending, error => error.code === 'UPSTREAM_FAILURE' && error.details.canceled === true)
  assert.equal(f.requests.length, 2)
})

test('createApp translates once, exports accepted revisions, and reuses after restart', async t => {
  const f = await fixture(t, [{ text: '细胞分裂。', usage: { prompt_tokens: 21, completion_tokens: 5 } }])
  const store = join(f.directory, 'records.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { if (app) await app.dispose() })
  const { document } = await app.records.importDocument({ format: 'txt', content: basis.sourceText },
    { sourceId: 'local:cell', language: 'en' })
  const first = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'fast' })
  const finished = await app.tasks.wait(first.taskId)
  assert.equal(finished.state, 'succeeded', JSON.stringify(finished.error))
  assert.equal(finished.stats.llmCalls, 1)
  assert.equal(f.requests.length, 1)
  const output = await app.exporter.exportDocument(document.id, {
    targetLang: 'zh-CN', outputs: [{ format: 'md' }, { format: 'json' }],
  })
  assert.equal(output.artifacts[0].snapshotId, output.artifacts[1].snapshotId)
  assert.match(await readFile(output.artifacts[0].path, 'utf8'), /细胞分裂。/)
  assert.equal(JSON.parse(await readFile(output.artifacts[1].path, 'utf8')).units[0].text, '细胞分裂。')
  await app.dispose()
  app = await createApp({ store, translation: f.translation })
  const second = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'fast' })
  const reused = await app.tasks.wait(second.taskId)
  assert.equal(reused.state, 'succeeded', JSON.stringify(reused.error))
  assert.equal(reused.stats.llmCalls, 0)
  assert.equal(reused.stats.reusedUnits, 1)
  assert.equal(f.requests.length, 1)
  await app.dispose()
  app = null
})

test('bound prompt edits make new revisions without changing frozen output or reusing the old translation', async t => {
  const f = await fixture(t, [{ text: '初译。' }, { text: '新译。' }])
  const store = join(f.directory, 'prompt-records.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { if (app) await app.dispose() })
  const { document } = await app.records.importDocument({ format: 'txt', content: basis.sourceText },
    { sourceId: 'local:prompt-test', language: 'en' })
  const unit = app.records.listUnits(document.id, { targetLang: 'zh-CN' })[0]
  const selectedModel = app.ctx.get('ivoraige.translationModel').configuration()
  const selector = { ...TRANSLATION_FEATURE, configurationId: selectedModel.configurationId }
  const template = await app.prompts.copyTemplate({ name: 'Academic' })
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '1', style: 'Use formal language.' })
  await app.prompts.bind({ ...selector, templateId: template.id })
  const first = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  assert.equal((await app.tasks.wait(first.taskId)).state, 'succeeded')
  const pinned = app.records.getTask(first.taskId).promptSelection
  await assert.rejects(app.ctx.get('ivoraige.translationModel').preflight({
    basis: app.records.getBasis(unit.id, { targetLang: 'zh-CN' }), docId: document.id,
    pinned: { ...pinned, promptTrace: { ...pinned.promptTrace, protocolVersion: 'old' } },
  }), { code: 'PRECONDITION_FAILED' })
  const original = app.records.listRevisions(unit.id, { targetLang: 'zh-CN' })[0]
  assert.equal(original.promptTrace.version, '2')
  assert.equal(original.promptTrace.source, 'global')
  assert.equal(original.promptTrace.configurationId, selectedModel.configurationId)
  assert.equal(JSON.parse(f.requests[0].body.messages[1].content).effectiveTarget.stylePreference, 'Use formal language.')
  assert.doesNotMatch(f.requests[0].body.messages[0].content, /Use formal language/)
  const exported = await app.exporter.exportDocument(document.id, {
    targetLang: 'zh-CN', outputs: [{ format: 'md' }],
  })
  const frozen = await readFile(exported.artifacts[0].path, 'utf8')
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '2', name: 'Renamed academic' })
  const renamed = await app.prompts.resolve(selector)
  assert.equal(renamed.template.version, '3')
  assert.equal(renamed.contentId, original.promptTrace.contentId)
  const renamedRun = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  assert.equal((await app.tasks.wait(renamedRun.taskId)).stats.llmCalls, 0)
  const sameStyleCopy = await app.prompts.copyTemplate({ sourceId: template.id, name: 'Same style copy' })
  await app.prompts.bind({ ...selector, templateId: sameStyleCopy.id })
  const copiedRun = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  assert.equal((await app.tasks.wait(copiedRun.taskId)).stats.llmCalls, 0)
  await app.prompts.updateTemplate({ id: sameStyleCopy.id, expectedVersion: '1', style: 'Use plain language.' })
  assert.equal((await app.prompts.resolve(selector)).template.version, '2')
  const second = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  const secondTask = await app.tasks.wait(second.taskId)
  assert.equal(secondTask.state, 'succeeded', JSON.stringify(secondTask.error))
  assert.equal(secondTask.stats.llmCalls, 1)
  assert.equal(JSON.parse(f.requests[1].body.messages[1].content).effectiveTarget.stylePreference, 'Use plain language.')
  const revisions = app.records.listRevisions(unit.id, { targetLang: 'zh-CN' })
  assert.equal(revisions.length, 2)
  assert.equal(revisions[0].promptTrace.version, '2')
  assert.equal(revisions[1].promptTrace.version, '2')
  assert.equal(revisions[1].promptTrace.templateId, sameStyleCopy.id)
  assert.notEqual(revisions[0].promptTrace.contentId, revisions[1].promptTrace.contentId)
  assert.equal(await readFile(exported.artifacts[0].path, 'utf8'), frozen)
  await app.prompts.restore(selector)
  assert.equal((await app.prompts.resolve(selector)).template.id, DEFAULT_TEMPLATE.id)
  await app.dispose()
  app = await createApp({ store, translation: f.translation })
  assert.equal(app.records.listRevisions(unit.id, { targetLang: 'zh-CN' })[0].promptTrace.version, '2')
  assert.equal((await app.prompts.resolve(selector)).source, 'builtin')
  await app.dispose()
  app = null
})

test('an in-flight prompt edit cannot change later units after pause and restart', async t => {
  let received, release
  const firstReceived = new Promise(resolve => { received = resolve })
  const heldResponse = new Promise(resolve => { release = resolve })
  const f = await fixture(t, [
    { text: '第一译文。', beforeRespond: async () => { received(); await heldResponse } },
    { text: '第二译文。' },
  ])
  t.after(() => release?.())
  const store = join(f.directory, 'pinned-prompt.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { if (app) await app.dispose() })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'First.\n\nSecond.' },
    { sourceId: 'local:pinned-two-units', language: 'en' })
  const units = app.records.listUnits(document.id, { targetLang: 'zh-CN' })
  const configurationId = app.ctx.get('ivoraige.translationModel').configuration().configurationId
  const selector = { ...TRANSLATION_FEATURE, configurationId }
  const template = await app.prompts.copyTemplate({ name: 'Pinned' })
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '1', style: 'Original style.' })
  await app.prompts.bind({ ...selector, templateId: template.id })
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  await firstReceived
  const pausing = app.tasks.pause(taskId)
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '2', style: 'Updated style.' })
  release()
  const paused = await pausing
  assert.equal(paused.state, 'paused')
  assert.equal(paused.cursor, 1)
  await app.dispose()
  app = await createApp({ store, translation: f.translation })
  await app.tasks.resume(taskId)
  const finished = await app.tasks.wait(taskId)
  assert.equal(finished.state, 'succeeded', JSON.stringify(finished.error))
  assert.equal(finished.promptSelection.prompt.template.version, '2')
  assert.equal(f.requests.length, 2)
  for (const request of f.requests) {
    assert.equal(JSON.parse(request.body.messages[1].content).effectiveTarget.stylePreference, 'Original style.')
  }
  for (const unit of units) {
    const revisions = app.records.listRevisions(unit.id, { targetLang: 'zh-CN' })
    assert.equal(revisions.length, 1)
    assert.equal(revisions[0].promptTrace.version, '2')
    assert.equal(revisions[0].promptTrace.templateId, template.id)
  }
  await app.dispose()
  app = null
})

test('missing run template fails only selected translation and keeps an existing revision', async t => {
  const f = await fixture(t, [{ text: '初译。' }])
  const store = join(f.directory, 'missing-prompt.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { if (app) await app.dispose() })
  const { document } = await app.records.importDocument({ format: 'txt', content: basis.sourceText },
    { sourceId: 'local:missing-prompt', language: 'en' })
  const unit = app.records.listUnits(document.id, { targetLang: 'zh-CN' })[0]
  const first = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  assert.equal((await app.tasks.wait(first.taskId)).state, 'succeeded')
  const second = await app.tasks.submit(document.id, { targetLang: 'zh-CN', promptTemplateId: 'missing' })
  const failed = await app.tasks.wait(second.taskId)
  assert.equal(failed.state, 'failed')
  assert.match(failed.error.message, /template or version is missing/)
  assert.equal(f.requests.length, 1)
  assert.equal(app.records.listRevisions(unit.id, { targetLang: 'zh-CN' }).length, 1)
  await app.dispose()
  app = await createApp({ store })
  const third = await app.tasks.submit(document.id, { targetLang: 'zh-CN', promptTemplateId: 'missing' })
  const absentModel = await app.tasks.wait(third.taskId)
  assert.equal(absentModel.state, 'failed')
  assert.match(absentModel.error.message, /cannot resolve the prompt template/)
  assert.equal(app.records.listRevisions(unit.id, { targetLang: 'zh-CN' }).length, 1)
  await app.dispose()
  app = null
})

test('prompt operations are available through the CLI entry without a model call', async t => {
  const f = await fixture(t, [])
  const store = join(f.directory, 'prompt-cli.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { if (app) await app.dispose() })
  let output = ''
  const stdout = { write: value => { output += value } }
  const stderr = { write: () => {} }
  assert.equal(await runCli(['prompts'], { app, stdout, stderr }), 0)
  const library = JSON.parse(output).library
  assert.equal(library.selectedModel.provider, 'local')
  assert.equal(library.features[0].featureId, TRANSLATION_FEATURE.featureId)
  output = ''
  assert.equal(await runCli(['prompts', 'copy', '--set', JSON.stringify({ name: 'Short' })],
    { app, stdout, stderr }), 0)
  assert.equal(JSON.parse(output).template.name, 'Short')
  assert.equal(f.requests.length, 0)
  await app.dispose()
  app = null
})

test('unavailable translation plugin leaves document and source export operations usable', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-prompt-absent-'))
  const app = await createApp({ store: join(directory, 'store.sqlite') })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  assert.deepEqual((await app.prompts.list()).features, [])
  await assert.rejects(app.prompts.bind({ ...TRANSLATION_FEATURE, configurationId: 'absent',
    templateId: DEFAULT_TEMPLATE.id }), { code: 'COMPONENT_MISSING' })
  const { document } = await app.records.importDocument({ format: 'txt', content: basis.sourceText },
    { sourceId: 'local:absent-plugin', language: 'en' })
  assert.equal(app.records.listUnits(document.id, { targetLang: 'zh-CN' }).length, 1)
  const exported = await app.exporter.exportDocument(document.id, {
    contentMode: 'source', outputs: [{ format: 'md' }],
  })
  assert.match(await readFile(exported.artifacts[0].path, 'utf8'), /A cell divides/)
})

test('accepted manual and machine revisions reuse without a model, but explicit prompts never bypass resolution', async t => {
  const f = await fixture(t, [{ text: 'machine 译文' }])
  for (const configured of [false, true]) {
    const store = join(f.directory, `reuse-matrix-${configured}.sqlite`)
    const app = await createApp({ store, ...(configured ? { translation: f.translation } :
      { settingsDir: join(f.directory, `settings-${configured}`) }) })
    try {
      for (const origin of ['human', 'machine']) {
        const sourceText = `Source for ${origin}.`
        const { document } = await app.records.importDocument({ format: 'txt', content: sourceText },
          { sourceId: `${configured}:${origin}`, language: 'en' })
        const unit = app.records.listUnits(document.id, { targetLang: 'zh-CN' })[0]
        if (configured && origin === 'machine') {
          const seed = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
          assert.equal((await app.tasks.wait(seed.taskId)).state, 'succeeded')
        } else {
          const revision = await app.records.writeRevision(unit.id, { targetLang: 'zh-CN',
            text: `${origin} 译文`, baseRevisionId: null, origin })
          await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
        }
        const implicit = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
        const reused = await app.tasks.wait(implicit.taskId)
        assert.equal(reused.state, 'succeeded', JSON.stringify({ configured, origin, error: reused.error }))
        assert.equal(reused.stats.llmCalls, 0)
        const explicit = await app.tasks.submit(document.id, { targetLang: 'zh-CN', promptTemplateId: 'missing' })
        const failed = await app.tasks.wait(explicit.taskId)
        assert.equal(failed.state, 'failed')
        assert.match(failed.error.message, configured ? /template or version is missing/ : /No translation model configured/)
        assert.equal(app.records.listRevisions(unit.id, { targetLang: 'zh-CN' }).length, 1)
      }
      if (!configured) {
        const { document } = await app.records.importDocument({ format: 'txt', content: 'No reusable result.' },
          { sourceId: 'no-reuse', language: 'en' })
        const missing = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
        const failed = await app.tasks.wait(missing.taskId)
        assert.equal(failed.state, 'failed')
        assert.equal(failed.stats.llmCalls, 0)
      }
    } finally { await app.dispose() }
  }
  assert.equal(f.requests.length, 1)
})

test('configured model reuses an applicable manual revision before term assembly, but still validates prompts', async t => {
  const f = await fixture(t, [])
  const app = await createApp({ store: join(f.directory, 'term-reuse.sqlite'), translation: f.translation })
  f.closeWithFixture(() => app.dispose())
  const { document } = await app.records.importDocument({ format: 'txt', content: basis.sourceText },
    { sourceId: 'local:term-reuse', language: 'en' })
  const unit = app.records.listUnits(document.id, { targetLang: 'zh-CN' })[0]
  const original = app.records.getBasis(unit.id, { targetLang: 'zh-CN' })
  await app.records.setConstraints(unit.id, { targetLang: 'zh-CN',
    effectiveContext: original.effectiveContext, effectiveTarget: original.effectiveTarget,
    termConstraintSetId: 'terms:reviewed-v1' })
  const revision = await app.records.writeRevision(unit.id, { targetLang: 'zh-CN', text: '人工译文。',
    baseRevisionId: null, origin: 'human' })
  await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
  assert.equal(app.records.findReusable(unit.id, { targetLang: 'zh-CN' })?.id, revision.id)

  const first = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  const reused = await app.tasks.wait(first.taskId)
  assert.equal(reused.state, 'succeeded', JSON.stringify(reused.error))
  assert.equal(reused.stats.reusedUnits, 1)
  assert.equal(reused.stats.llmCalls, 0)
  assert.equal(f.requests.length, 0)

  const chosen = await app.tasks.submit(document.id, { targetLang: 'zh-CN',
    promptTemplateId: DEFAULT_TEMPLATE.id })
  const chosenTask = await app.tasks.wait(chosen.taskId)
  assert.equal(chosenTask.state, 'succeeded', JSON.stringify(chosenTask.error))
  assert.equal(chosenTask.stats.reusedUnits, 1)
  assert.equal(chosenTask.stats.llmCalls, 0)

  const missing = await app.tasks.submit(document.id, { targetLang: 'zh-CN', promptTemplateId: 'missing' })
  const missingTask = await app.tasks.wait(missing.taskId)
  assert.equal(missingTask.state, 'failed')
  assert.match(missingTask.error.message, /template or version is missing/)
  assert.equal(missingTask.stats.llmCalls, 0)
  const review = { pluginId: 'example.review', featureId: 'review', variables: ['sourceText'], output: 'review-notes' }
  app.prompts.register(review, { ...review, id: 'builtin:review', version: '1', name: 'Review', style: '' })
  const incompatible = await app.prompts.copyTemplate({ sourceId: 'builtin:review' })
  const selected = await app.tasks.submit(document.id, { targetLang: 'zh-CN', promptTemplateId: incompatible.id })
  const rejected = await app.tasks.wait(selected.taskId)
  assert.equal(rejected.state, 'failed')
  assert.match(rejected.error.message, /incompatible with feature/)
  assert.equal(rejected.stats.llmCalls, 0)

  const { document: newDocument } = await app.records.importDocument({ format: 'txt', content: 'Untranslated unit.' },
    { sourceId: 'local:term-miss', language: 'en' })
  const newUnit = app.records.listUnits(newDocument.id, { targetLang: 'zh-CN' })[0]
  const newBasis = app.records.getBasis(newUnit.id, { targetLang: 'zh-CN' })
  await app.records.setConstraints(newUnit.id, { targetLang: 'zh-CN',
    effectiveContext: newBasis.effectiveContext, effectiveTarget: newBasis.effectiveTarget,
    termConstraintSetId: 'terms:reviewed-v1' })
  const miss = await app.tasks.submit(newDocument.id, { targetLang: 'zh-CN' })
  const failed = await app.tasks.wait(miss.taskId)
  assert.equal(failed.state, 'failed')
  assert.match(failed.error.message, /Term constraint assembly is not available/)
  assert.equal(failed.stats.reusedUnits, 0)
  assert.equal(failed.stats.llmCalls, 0)
  assert.equal(f.requests.length, 0)
})

test('unavailable frozen services require explicit partial retry', async t => {
  const bad = { text: 'Incomplete', finishReason: 'length' }
  const f = await fixture(t, [bad, bad, bad, bad, bad, bad, { text: '河流。' }])
  const store = join(f.directory, 'draft.sqlite')
  const app = await startHost({ store, settingsDir: join(f.directory, 'settings'),
    components: { directory: join(f.directory, 'components') }, entries: { http: false } })
  f.closeWithFixture(() => app.dispose())
  const primary = { connectionId: 'local-a', model: 'first' }
  const other = { connectionId: 'local-b', model: 'second' }
  for (const ref of [primary, other]) {
    await app.operations.invoke('updateSettings', { provider: ref.connectionId, model: ref.model,
      api: 'openai-completions', baseURL: f.translation.providers.local.baseURL, contextWindow: 8192, maxTokens: 512,
      select: ref === primary, credentialRef: 'IVORAIGE_RETRY_TEST' })
  }
  await app.operations.invoke('setCredential', { ref: 'IVORAIGE_RETRY_TEST', value: 'local-fixture-only' })
  const { id: projectId } = await app.records.createProject('Two draft sources')
  const { document: { id: docId } } = await app.records.importDocument({ format: 'txt', content: 'A river.\n\nA lens.' },
    { language: 'en', projectId })
  const params = { docId, mode: 'careful', fillMissing: true, targetLang: 'zh-CN' }
  const run = async extra => {
    const { taskId } = await app.operations.invoke('translate', { ...params, ...extra })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return task
  }
  const template = await app.prompts.copyTemplate({ name: 'Pinned template' })
  const promptTemplateId = template.id
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '1', style: 'Short sentences.' })
  const a = await run({ modelRef: primary, promptTemplateId, timeoutMs: 8100 })
  const terms = app.ctx.get('ivoraige.projectTerms')
  const library = await terms.saveLibrary({ name: 'Optics', entries: [{ sourceLanguage: 'en', targetLanguage: 'zh-CN',
    source: 'lens', target: '透镜', category: 'general', status: 'confirmed' }] })
  await terms.setProjectTerms({ projectId, libraryIds: [library.libraryId] })
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '2', style: 'Formal style.' })
  const b = await run({ modelRef: other, promptTemplateId, timeoutMs: 9200 })
  assert.deepEqual(b.unitIds, [a.unitIds[1]])
  assert.equal(f.requests.length, 6)
  const model = app.ctx.get('ivoraige.translationModel')
  const select = model.selectReference
  t.mock.method(model, 'selectReference', ref => ref.connectionId === other.connectionId ? null : select(ref))
  const retryFailedTaskIds = [a.id, b.id]
  const input = { ...params, retryFailedTaskIds }
  const available = [a.unitIds[0]]
  const details = { reason: 'blocked-retry-segments', availableUnitIds: available,
    blocked: [{ taskId: b.id, provider: 'local-b', model: 'second',
      configurationTag: b.modelAdmission.configurationId.slice(0, 8),
      segments: [{ unitId: b.unitIds[0], number: 2 }] }] }
  await assert.rejects(app.operations.invoke('translate', input), { code: 'PRECONDITION_FAILED', details })
  function assertRetryError(body) {
    assert.equal(body.apiVersion, '2.0')
    assert.equal(body.error.code, 'PRECONDITION_FAILED')
    assert.doesNotMatch(JSON.stringify(body), /local-fixture-only|127\.0\.0\.1|Incomplete/)
    assert.deepEqual(body.error.details, details)
  }

  const cli = join(import.meta.dirname, '..', 'src', 'cli.mjs')
  const env = { ...process.env, IVORAIGE_DATA_DIR: f.directory }
  const before = app.records.listTasks().map(task => task.id)
  await t.test('attached CLI preserves structured retry details', async () => {
    await assert.rejects(promisify(execFile)(process.execPath, [cli, 'translate', docId,
      '--target-lang', params.targetLang, '--mode', params.mode, '--fill-missing',
      '--retry-failed-tasks', retryFailedTaskIds.join(','), '--store', store, '--json'],
    { env, timeout: 15_000, windowsHide: true }), error => {
      assert.equal(error.code, 3, error.stderr)
      assertRetryError(JSON.parse(error.stdout))
      return true
    })
  })
  await t.test('attached stdio MCP preserves structured retry details', async () => {
    const client = new Client({ name: 'batch-retry-test', version: '1' })
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: [cli, 'mcp', '--stdio', '--store', store], env }), { timeout: 15_000 })
      const result = await client.callTool({ name: 'ivoraige_translate', arguments: input }, undefined, { timeout: 15_000 })
      assert.equal(result.isError, true)
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
      assertRetryError(result.structuredContent)
    } finally { await client.close() }
  })
  assert.deepEqual(app.records.listTasks().map(task => task.id), before)
  assert.equal(f.requests.length, 6)
  const partial = await run({ retryFailedTaskIds, unitIds: available })
  assert.deepEqual(partial.retrySources, [a.id])
  assert.equal(f.requests.length, 7)
  assert.equal(f.requests[6].body.model, 'first')
  assert.equal(app.records.getCurrentTranslation(docId, params).coverage.failed, 1)
})

test('draft retries retain separate DSH models, templates, timeouts and terminology across a restart', async t => {
  const bad = { text: 'Incomplete', finishReason: 'length' }
  const f = await fixture(t, [bad, bad, bad, bad, bad, bad, bad, bad, bad, bad, { text: '河流。' }, { text: '透镜。' }])
  const open = () => createApp({ store: join(f.directory, 'draft.sqlite'), settingsDir: join(f.directory, 'profile') })
  let app = await open()
  f.closeWithFixture(() => app.dispose())
  const primary = { connectionId: 'local-a', model: 'first' }
  const other = { connectionId: 'local-b', model: 'second' }
  for (const ref of [primary, other]) {
    await app.operations.invoke('updateSettings', { provider: ref.connectionId, model: ref.model,
      api: 'openai-completions', baseURL: f.translation.providers.local.baseURL, contextWindow: 8192, maxTokens: 512,
      select: ref === primary, credentialRef: 'IVORAIGE_RETRY_TEST' })
  }
  await app.operations.invoke('setCredential', { ref: 'IVORAIGE_RETRY_TEST', value: 'local-fixture-only' })
  const { id: projectId } = await app.records.createProject('Two draft sources')
  const { document: { id: docId } } = await app.records.importDocument({ format: 'txt', content: 'A river.\n\nA lens.' },
    { language: 'en', projectId })
  const params = { docId, mode: 'careful', fillMissing: true, targetLang: 'zh-CN' }
  const run = async extra => {
    const { taskId } = await app.operations.invoke('translate', { ...params, ...extra })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return task
  }
  const template = await app.prompts.copyTemplate({ name: 'Pinned template' })
  const promptTemplateId = template.id
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '1', style: 'Short sentences.' })
  const a = await run({ modelRef: primary, promptTemplateId, timeoutMs: 8100 })
  const terms = app.ctx.get('ivoraige.projectTerms')
  const library = await terms.saveLibrary({ name: 'Optics', entries: [{ sourceLanguage: 'en', targetLanguage: 'zh-CN',
    source: 'lens', target: '透镜', category: 'general', status: 'confirmed' }] })
  await terms.setProjectTerms({ projectId, libraryIds: [library.libraryId] })
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '2', style: 'Formal style.' })
  const b = await run({ modelRef: other, promptTemplateId, timeoutMs: 9200 })
  assert.deepEqual(b.unitIds, [a.unitIds[1]])
  assert.equal(f.requests.length, 6)
  await app.prompts.updateTemplate({ id: template.id, expectedVersion: '3', style: 'Do not use this version.' })
  let stdout = '', stderr = ''
  const code = await runCli(['--json', 'translate', docId, '--target-lang', 'zh-CN', '--mode', 'careful',
    '--fill-missing', '--retry-failed-tasks', [b.id, a.id].join(',')], { app,
    stdout: { write(chunk) { stdout += chunk } }, stderr: { write(chunk) { stderr += chunk } } })
  assert.equal(code, 0, stderr)
  const batch = app.records.getTask(JSON.parse(stdout).taskId)
  assert.deepEqual(batch.retrySources, [a.id, b.id])
  assert.equal(batch.stats.llmCalls, 4)
  app.tasks.scheduling = true
  const { taskId } = await app.operations.invoke('translate', { ...params, retryFailedFrom: batch.id })
  await app.tasks.pause(taskId)
  app.tasks.scheduling = false
  await app.dispose()
  app = await open()
  assert.equal(f.requests.length, 10)
  const pending = app.records.getTask(taskId)
  for (const [index, ref] of [primary, other].entries()) {
    const impact = await app.settings.referenceImpact(ref)
    assert.equal(impact.resumableCount, 1)
    assert.ok(impact.tasks.some(row => row.id === taskId && row.model === ref.model))
    assert.equal(app.records.retrySettings(pending, index).modelAdmission.timeoutMs, index ? 9200 : 8100)
  }
  // Losing the second route while paused must not start paid work on the first one.
  const model = app.ctx.get('ivoraige.translationModel')
  const select = model.selectReference
  const unavailable = t.mock.method(model, 'selectReference', ref => ref.connectionId === other.connectionId ? null : select(ref))
  await assert.rejects(app.tasks.resume(taskId), { code: 'COMPONENT_MISSING' })
  assert.equal(app.records.getTask(taskId).state, 'paused')
  assert.equal(f.requests.length, 10)
  unavailable.mock.restore()
  await app.tasks.resume(taskId)
  const done = await app.tasks.wait(taskId)
  assert.equal(done.state, 'succeeded', done.error?.message)
  assert.equal(done.stats.llmCalls, 2)
  assert.deepEqual(f.requests.slice(6).map(r => r.body.model), ['first', 'first', 'second', 'second', 'first', 'second'])
  assert.deepEqual(f.requests[10].body.messages, f.requests[0].body.messages)
  assert.deepEqual(f.requests[11].body.messages, f.requests[4].body.messages)
  assert.match(JSON.stringify(f.requests[10].body.messages), /Short sentences\./)
  assert.match(JSON.stringify(f.requests[11].body.messages), /Formal style\./)
  assert.match(JSON.stringify(f.requests[11].body.messages), /透镜/)
  assert.equal(app.records.validateTaskCheckpoints(taskId), true)
  assert.equal(app.records.getCurrentTranslation(docId, params).coverage.translated, 2)
})

test('direct runs keep rejected segments, page to them and retry only failures across restart', async t => {
  const wrapper = JSON.stringify({ sourceLang: 'en', targetLang: 'zh-CN',
    effectiveContext: {}, effectiveTarget: {}, sourceText: 'unwanted model echo' })
  const neighbor = 'The last paragraph ends here.'
  const f = await fixture(t, [
    { text: '第一段。' }, { text: wrapper }, { text: wrapper },
    { text: '不完整', finishReason: 'length' }, { text: '中间段。' },
    { text: neighbor }, { text: '答复。 ' + neighbor }, { text: '最后一段。' },
    { text: '标签' }, { text: wrapper }, { text: wrapper }, { text: '更正的译文。' },
  ])
  const store = join(f.directory, 'direct.sqlite')
  const open = () => createApp({ store, translation: f.translation })
  let app = await open()
  f.closeWithFixture(async () => app.dispose())
  const { id: projectId } = await app.records.createProject('Direct recovery')
  const { document } = await app.records.importDocument({ format: 'txt',
    content: ['First paragraph.', '3.14', 'Label', 'Middle paragraph.', 'Target sentence.', neighbor].join('\n\n') },
  { sourceId: 'local:direct', language: 'en', projectId })
  const docId = document.id
  const params = { docId, mode: 'direct', targetLang: 'zh-CN' }
  const run = async extra => {
    const { taskId } = await app.operations.invoke('translate', { ...params, ...extra })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return task
  }
  const read = (translationTaskId, paging = {}) => app.operations.invoke('listDirectTranslationUnits',
    { docId, translationTaskId, ...paging })
  const exported = async translationTaskId => {
    const { taskId, snapshotId } = await app.operations.invoke('exportDocument', {
      docId, contentMode: 'direct-translation', targetLang: params.targetLang, translationTaskId,
      outputs: [{ format: 'md' }, { format: 'json' }],
    })
    const result = await app.tasks.wait(taskId)
    assert.equal(result.state, 'succeeded', result.error?.message)
    assert.equal(result.stats.llmCalls, 0)
    assert.ok(result.artifacts.every(row => row.snapshotId === snapshotId))
    const [markdown, json] = await Promise.all(result.artifacts.map(row => readFile(row.path, 'utf8')))
    assert.ok(markdown.includes(snapshotId))
    return { markdown, json: JSON.parse(json), snapshotId }
  }
  const task = await run()
  assert.equal(task.stats.llmCalls, 8)
  assert.equal(task.warnings.length, 1)
  assert.deepEqual(task.stats.tokens.translation, { input: null, output: null })
  assert.equal(task.checkpoints.length, 6)
  assert.equal(task.checkpoints[2].revisionId, undefined)
  assert.deepEqual(app.records.record(docId).accepted, {})
  assert.equal(app.records.record(docId).revisions.length, 3)
  const first = await read(task.id, { limit: 2 })
  assert.deepEqual(first.coverage, { total: 6, translated: 3, unchanged: 1, failed: 2, excluded: 0, empty: 0 })
  assert.equal(first.items[1].decision.reason, 'not-needed')
  assert.equal(first.nextFailureCursor, first.firstFailureCursor)
  const second = await read(task.id, { limit: 2, cursor: first.firstFailureCursor })
  assert.equal(second.items[0].decision.reason, 'request-envelope')
  assert.equal(second.items[1].text, '中间段。')
  const third = await read(task.id, { limit: 2, cursor: second.nextFailureCursor })
  assert.equal(third.items[0].decision.reason, 'context-echo')
  assert.equal(third.items[0].text, 'Target sentence.')
  assert.equal(third.nextFailureCursor, undefined)
  const original = await exported(task.id)
  assert.deepEqual(original.json.units.map(item => item.text),
    ['第一段。', '3.14', 'Label', '中间段。', 'Target sentence.', '最后一段。'])
  assert.equal(original.json.units[2].decision.reason, 'request-envelope')
  assert.doesNotMatch(JSON.stringify(original), /unwanted model echo/)
  assert.equal(f.requests.length, 8)
  await app.dispose()
  app = await open()
  const terms = app.ctx.get('ivoraige.projectTerms')
  const library = await terms.saveLibrary({ name: 'Later glossary', entries: [
    { source: 'Label', target: '新标签', sourceLanguage: 'en', targetLanguage: 'zh-CN', category: 'general', status: 'confirmed' },
  ] })
  await terms.setProjectTerms({ projectId, libraryIds: [library.libraryId] })
  const retryFailedFrom = task.id
  for (const [extra, code] of [[{ targetLang: 'ja' }, 'PRECONDITION_FAILED'],
    [{ docId: 'different' }, 'NOT_FOUND'], [{ mode: 'fast' }, 'INVALID_ARGUMENT'],
    [{ timeoutMs: 1000 }, 'INVALID_ARGUMENT'], [{ unitIds: [] }, 'INVALID_ARGUMENT']]) {
    await assert.rejects(app.operations.invoke('translate', { ...params, retryFailedFrom, ...extra }), { code })
  }
  assert.equal(f.requests.length, 8)
  const retry = await run({ retryFailedFrom })
  assert.equal(retry.stats.llmCalls, 3)
  assert.equal(JSON.parse(f.requests[8].body.messages[1].content).terminology, undefined)
  assert.equal(retry.termsSnapshot, undefined)
  assert.equal(retry.progress.total, 2)
  assert.deepEqual(retry.promptSelection, task.promptSelection)
  assert.equal((await read(retry.id)).coverage.failed, 1)
  assert.equal(app.records.hasDirectTranslation(), false)
  let stdout = '', stderr = ''
  const code = await runCli(['--json', 'translate', docId, '--target-lang', params.targetLang,
    '--mode', 'direct', '--retry-failed-from', retry.id], { app,
    stdout: { write(chunk) { stdout += chunk } }, stderr: { write(chunk) { stderr += chunk } } })
  assert.equal(code, 0, stderr)
  const last = await app.tasks.wait(JSON.parse(stdout).taskId)
  assert.equal(last.state, 'succeeded', last.error?.message)
  assert.equal(last.progress.total, 1)
  assert.equal(last.stats.llmCalls, 1)
  await app.dispose()
  app = await open()
  const repaired = await exported(last.id)
  assert.deepEqual(repaired.json.units.map(item => item.text),
    ['第一段。', '3.14', '标签', '中间段。', '更正的译文。', '最后一段。'])
  assert.equal((await read(last.id)).coverage.failed, 0)
  assert.equal(app.records.hasDirectTranslation(), true)
  assert.equal((await read(task.id)).coverage.failed, 2)
  assert.deepEqual(app.records.resolveSnapshot(docId, original.snapshotId).units.map(row => row.text),
    original.json.units.map(row => row.text))
  assert.equal(repaired.json.units[0].decision.revisionId, original.json.units[0].decision.revisionId)
  await assert.rejects(app.operations.invoke('translate', { ...params, retryFailedFrom: last.id }),
    { code: 'PRECONDITION_FAILED' })
  assert.deepEqual(f.requests.slice(8).map(request => JSON.parse(request.body.messages[1].content).sourceText),
    ['Label', 'Target sentence.', 'Target sentence.', 'Target sentence.'])
  assert.equal(f.requests.length, 12)
  const unitId = task.checkpoints[2].unitId
  const before = app.records.getBasis(unitId, { targetLang: params.targetLang })
  await app.records.setConstraints(unitId, { targetLang: params.targetLang,
    effectiveContext: { ...before.effectiveContext, before: 'New context' },
    effectiveTarget: before.effectiveTarget, termConstraintSetId: 'none' })
  await assert.rejects(app.operations.invoke('translate', { ...params, retryFailedFrom: task.id }),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(f.requests.length, 12)
  assert.equal(app.records.resolveSnapshot(docId, original.snapshotId).units[2].text, 'Label')
})

test('direct mode only retries a known rejection, never a provider configuration failure', async t => {
  const f = await fixture(t, [{ status: 401 }, { text: 'unexpected second request' }])
  const app = await createApp({ store: join(f.directory, 'auth.sqlite'), translation: f.translation })
  f.closeWithFixture(() => app.dispose())
  const { document } = await app.records.importDocument({ format: 'txt', content: 'First.\n\nLast.' },
    { sourceId: 'local:auth', language: 'en' })
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'direct' })
  const task = await app.tasks.wait(taskId)
  assert.equal(task.state, 'failed')
  assert.equal(task.cursor, 0)
  assert.equal(f.requests.length, 1)
  assert.equal(task.stats.llmCalls, 1)
})

test('neighbor echoes on the same line never enter fast acceptance, while repeated source quotes remain legal', async t => {
  const neighbor = 'The neighboring paragraph is here.'
  const f = await fixture(t, [{ text: '短标签。 The neighboring\nparagraph is here.' },
    { text: neighbor }, { text: JSON.stringify({ title: neighbor }) }])
  const app = await createApp({ store: join(f.directory, 'adjacent.sqlite'), translation: f.translation })
  f.closeWithFixture(() => app.dispose())
  const { document } = await app.records.importDocument({ format: 'txt', content: 'Label\n\n' + neighbor },
    { sourceId: 'local:adjacent', language: 'en' })
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'fast' })
  const task = await app.tasks.wait(taskId)
  assert.equal(task.state, 'failed')
  assert.equal(task.stats.llmCalls, 1)
  assert.deepEqual(app.records.record(document.id).accepted, {})
  assert.equal(app.records.record(document.id).revisions.length, 0)
  assert.ok(!JSON.stringify(task.error).includes(neighbor))
  const quoted = { ...basis, sourceText: 'Quote: ' + neighbor, effectiveContext: { before: neighbor } }
  assert.equal((await f.model.translate({ basis: quoted })).text, neighbor)
  const legitimateJson = { ...quoted, sourceText: '{"title":"Title"}' }
  assert.deepEqual(JSON.parse((await f.model.translate({ basis: legitimateJson })).text), { title: neighbor })
})

test('pausing a rejected result checkpoints its reason without issuing an automatic retry', async t => {
  const received = Promise.withResolvers()
  const release = Promise.withResolvers()
  const f = await fixture(t, [
    { text: '截断', finishReason: 'length', beforeRespond: () => { received.resolve(); return release.promise } },
    { text: '下一段。' },
  ])
  const store = join(f.directory, 'rejected-pause.sqlite')
  let app = await createApp({ store, translation: f.translation })
  f.closeWithFixture(async () => { release.resolve(); await app.dispose() })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'Label\n\nNext.' },
    { sourceId: 'local:rejected-pause', language: 'en' })
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'direct' })
  await received.promise
  const pausing = app.tasks.pause(taskId)
  release.resolve()
  const paused = await pausing
  assert.equal(paused.state, 'paused')
  assert.equal(paused.cursor, 1)
  assert.equal(paused.checkpoints[0].reason, 'model-failure')
  assert.equal(f.requests.length, 1)
  await app.dispose()
  app = await createApp({ store, translation: f.translation })
  await app.tasks.resume(taskId)
  const task = await app.tasks.wait(taskId)
  assert.equal(task.state, 'succeeded', task.error?.message)
  assert.equal(task.stats.llmCalls, 2)
  assert.deepEqual(f.requests.map(request => JSON.parse(request.body.messages[1].content).sourceText), ['Label', 'Next.'])
})

test('section windows stay in reference material and a verbatim second neighbor is rejected', async t => {
  const context = { ...basis.effectiveContext, earlier: 'At dawn the tide came in.',
    later: 'The gate closed after dark.', sectionTitle: 'The harbor register' }
  const f = await fixture(t, [{ text: '细胞分裂。' }, ...[context.earlier, context.later, context.sectionTitle]
    .map(text => ({ text: '细胞分裂。' + text }))])
  const input = { basis: { ...basis, effectiveContext: context } }
  assert.equal((await f.model.translate(input)).text, '细胞分裂。')
  const [system, user] = f.requests[0].body.messages
  assert.match(system.content, /sectionTitle, earlier and later/)
  assert.deepEqual(JSON.parse(user.content).effectiveContext, context)
  for (let i = 0; i < 3; i++) await assert.rejects(f.model.translate(input), { code: 'UPSTREAM_FAILURE',
    details: { diagnostic: 'context-echo', stage: 'model' } })
})
