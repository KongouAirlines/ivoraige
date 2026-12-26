import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { PiAiCatalogError } from '../dist/dsh.mjs'
import { bootModelSettings } from '../src/model-settings.mjs'
import { createApp } from '../src/app.mjs'
import { errorEnvelope } from '../src/protocol.mjs'

test('unconfigured model fails before recording an LLM call', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-unconfigured-model-'))
  const app = await createApp({ store: join(directory, 'records.sqlite'),
    settingsDir: join(directory, 'settings') })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'A result.' },
    { sourceId: 'settings:unconfigured', language: 'en' })
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN' })
  const failed = await app.tasks.wait(taskId)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.error.message, 'No translation model configured')
  assert.equal(failed.stats.llmCalls, 0)
  assert.equal(failed.cursor, 0)
})

test('DSH settings and credentials persist a model configured after empty boot', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-model-settings-'))
  let app = await bootModelSettings({ directory })
  t.after(async () => {
    if (app) await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  assert.equal(app.settings.resolve(), null)
  assert.deepEqual((await app.settings.get()).routes, {})

  const saved = await app.settings.update({
    provider: 'local', model: 'scientific', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9999/v1', credentialRef: 'IVORAIGE_LOCAL_KEY',
    contextWindow: 8192, maxTokens: 512,
  })
  assert.partialDeepStrictEqual(saved.selected, { provider: 'local', model: 'scientific' })
  assert.equal(saved.routes.local.apiKeyEnv, 'IVORAIGE_LOCAL_KEY')
  await app.settings.setCredential({ ref: 'IVORAIGE_LOCAL_KEY', value: 'a-private-test-secret' })
  const view = await app.settings.get()
  assert.equal(view.credentials.local.configured, true)
  assert.doesNotMatch(JSON.stringify(view), /a-private-test-secret/)
  assert.doesNotMatch(await readFile(join(directory, 'cordis.patch.yml'), 'utf8'), /a-private-test-secret/)
  await assert.rejects(app.settings.update({ provider: 'local', model: 'other',
    routesRevision: view.revisions.routes, selectedRevision: view.revisions.selected - 1 }),
  { code: 'CONFLICT' })
  assert.partialDeepStrictEqual(app.settings.resolve(), { provider: 'local', model: 'scientific' })
  const changed = await app.settings.update({ provider: 'local', model: 'scientific-v2',
    contextWindow: 8192, maxTokens: 512,
    selectedRevision: view.revisions.selected })
  assert.equal(changed.routes.local.baseURL, 'http://127.0.0.1:9999/v1')
  assert.equal(changed.routes.local.apiKeyEnv, 'IVORAIGE_LOCAL_KEY')

  await app.dispose()
  app = await bootModelSettings({ directory })
  assert.partialDeepStrictEqual(app.settings.resolve(), { provider: 'local', model: 'scientific-v2' })
  assert.equal((await app.settings.get()).credentials.local.configured, true)
  assert.equal((await app.ctx.credentials.resolve('IVORAIGE_LOCAL_KEY')).value, 'a-private-test-secret')
})

test('createApp uses saved DSH settings for translation after empty boot and restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-app-settings-'))
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ headers: request.headers, body: JSON.parse(body) })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end([
      { choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: { content: '细胞分裂。' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let app
  t.after(async () => {
    if (app) await app.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  const store = join(directory, 'records.sqlite')
  const settingsDir = join(directory, 'settings')
  app = await createApp({ store, settingsDir })
  assert.equal(app.settings.resolve(), null)
  await assert.rejects(app.ctx.get('ivoraige.translationModel').translate({ basis: {
    sourceText: 'A cell divides.', sourceLang: 'en', targetLang: 'zh-CN',
    effectiveContext: {}, effectiveTarget: {}, termConstraintSetId: 'none',
  } }), { code: 'COMPONENT_MISSING' })
  await app.settings.update({
    provider: 'local', model: 'scientific', api: 'openai-completions',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    credentialRef: 'IVORAIGE_TEST_KEY', contextWindow: 8192, maxTokens: 512,
  })
  await app.settings.setCredential({ ref: 'IVORAIGE_TEST_KEY', value: 'private-local-secret' })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'A cell divides.' },
    { sourceId: 'settings:cell', language: 'en' })
  const { taskId } = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'fast' })
  const finished = await app.tasks.wait(taskId)
  assert.equal(finished.state, 'succeeded', JSON.stringify(finished.error))
  assert.equal(finished.stats.llmCalls, 1)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers.authorization, 'Bearer private-local-secret')
  assert.equal(requests[0].body.model, 'scientific')
  await app.dispose()
  app = await createApp({ store, settingsDir })
  assert.partialDeepStrictEqual(app.settings.resolve(), { provider: 'local', model: 'scientific' })
  const reused = await app.tasks.submit(document.id, { targetLang: 'zh-CN', mode: 'fast' })
  const second = await app.tasks.wait(reused.taskId)
  assert.equal(second.state, 'succeeded', JSON.stringify(second.error))
  assert.equal(second.stats.llmCalls, 0)
  assert.equal(requests.length, 1)
})

test('model library saves multiple providers and models and switches without editing routes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-model-library-'))
  let app = await bootModelSettings({ directory })
  t.after(async () => {
    if (app) await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const first = await app.settings.update({ provider: 'provider-a', model: 'a1',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9991/v1',
    credentialRef: 'PROVIDER_A_KEY', contextWindow: 8192, maxTokens: 512, timeoutMs: 1000 })
  const second = await app.settings.update({ provider: 'provider-a', model: 'a2',
    contextWindow: 16384, maxTokens: 1024, timeoutMs: 2000, select: false })
  assert.deepEqual(second.selected, first.selected)
  assert.equal(second.routes['provider-a'].models.length, 2)
  const third = await app.settings.update({ provider: 'provider-b', model: 'b1',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9992/v1',
    credentialRef: 'PROVIDER_B_KEY', contextWindow: 8192, maxTokens: 512,
    timeoutMs: 3000, select: false })
  assert.deepEqual(third.selected, first.selected)
  assert.deepEqual(third.savedModels, [
    { provider: 'provider-a', model: 'a1', timeoutMs: 1000 },
    { provider: 'provider-a', model: 'a2', timeoutMs: 2000 },
    { provider: 'provider-b', model: 'b1', timeoutMs: 3000 },
  ])
  assert.ok(Array.isArray(third.presets))

  const routesBefore = structuredClone(third.routes)
  const routesRevision = third.revisions.routes
  await assert.rejects(app.settings.update({ provider: 'provider-b', model: 'missing', selectOnly: true }),
    { code: 'INVALID_ARGUMENT' })
  await assert.rejects(app.settings.update({ provider: 'provider-b', model: 'b1',
    selectOnly: true, baseURL: 'http://example.test' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(app.settings.update({ provider: 'provider-b', model: 'b1',
    selectOnly: true, selectedRevision: third.revisions.selected - 1 }), { code: 'CONFLICT' })
  const selected = await app.settings.update({ provider: 'provider-b', model: 'b1',
    selectOnly: true, routesRevision, selectedRevision: third.revisions.selected })
  assert.deepEqual(selected.selected, { provider: 'provider-b', model: 'b1', timeoutMs: 3000 })
  assert.deepEqual(selected.routes, routesBefore)
  assert.equal(selected.revisions.routes, routesRevision)

  await app.dispose()
  app = await bootModelSettings({ directory })
  const restarted = await app.settings.get()
  assert.deepEqual(restarted.selected, selected.selected)
  assert.deepEqual(restarted.savedModels, selected.savedModels)
  assert.deepEqual(restarted.routes, routesBefore)
})

test('model library exposes legacy declared route models and current selection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-legacy-model-library-'))
  let app = await bootModelSettings({ directory })
  t.after(async () => {
    if (app) await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await app.settings.update({ provider: 'old', model: 'current',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9993/v1',
    contextWindow: 8192, maxTokens: 512, timeoutMs: 4500 })
  await app.settings.update({ provider: 'old', model: 'declared',
    contextWindow: 8192, maxTokens: 512, select: false })
  await app.ctx.settings.mutate('ivoraige-model', [
    { op: 'set', path: ['savedModels'], value: [] },
  ])
  await app.dispose()
  app = await bootModelSettings({ directory })
  const legacy = await app.settings.get()
  assert.deepEqual(app.settings.savedModels({ old: { models: [{ id: 'declared' }, { id: 'current' }] } }), [
    { provider: 'old', model: 'current', timeoutMs: 4500 },
    { provider: 'old', model: 'declared', timeoutMs: 120000 },
  ])
  assert.deepEqual(legacy.savedModels, [
    { provider: 'old', model: 'current', timeoutMs: 4500 },
    { provider: 'old', model: 'declared', timeoutMs: 120000 },
  ])
  const switched = await app.settings.update({ provider: 'old', model: 'declared', selectOnly: true })
  assert.deepEqual(switched.selected, { provider: 'old', model: 'declared', timeoutMs: 120000 })
})

test('catalog models use a DSH route and modelOverrides for capacity edits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-catalog-model-library-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => {
    await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const preset = (await app.settings.get()).presets.find(item => item.id === 'deepseek')
  assert.ok(preset)
  const saved = await app.settings.update({ provider: 'deepseek', model: preset.defaults.model,
    select: false })
  assert.ok(saved.routes.deepseek)
  assert.equal(saved.selected, null)
  const changed = await app.settings.update({ provider: 'deepseek', model: preset.defaults.model,
    contextWindow: 65536, maxTokens: 4096, select: false })
  assert.equal(changed.routes.deepseek.models.length, 0)
  assert.partialDeepStrictEqual(changed.routes.deepseek.modelOverrides[preset.defaults.model],
    { contextWindow: 65536, maxTokens: 4096 })
  assert.equal(changed.presets.some(item => item.id === 'xai'), false)
  const xaiModel = getBuiltinModels('xai')[0].id
  const outsidePresets = await app.settings.update({ provider: 'xai', model: xaiModel,
    contextWindow: 65536, maxTokens: 4096, select: false })
  assert.equal(outsidePresets.routes.xai.models.length, 0)
  assert.partialDeepStrictEqual(outsidePresets.routes.xai.modelOverrides[xaiModel],
    { contextWindow: 65536, maxTokens: 4096 })
})

test('unknown catalog model fails before changing a route with existing overrides', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-unknown-catalog-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => {
    await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const known = getBuiltinModels('deepseek')[0].id
  const before = await app.settings.update({ provider: 'deepseek', model: known,
    contextWindow: 65536, maxTokens: 4096 })
  await assert.rejects(app.settings.update({ provider: 'deepseek', model: 'unlisted-model',
    contextWindow: 8192, maxTokens: 1024 }), { code: 'INVALID_ARGUMENT' })
  const after = await app.settings.get()
  assert.deepEqual(after.routes, before.routes)
  assert.deepEqual(after.revisions, before.revisions)
  assert.deepEqual(after.savedModels, before.savedModels)
})

test('clearing route fields and catalog capacity restores installed defaults', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-clear-catalog-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => {
    await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const model = getBuiltinModels('deepseek')[0].id
  const consent = settings => ({ allowCredentialDestinationChange: true,
    routesRevision: settings.revisions.routes, selectedRevision: settings.revisions.selected })
  const configured = await app.settings.update({ provider: 'deepseek', model, api: 'openai-completions',
    baseURL: 'https://example.invalid/v1', credentialRef: 'DEEPSEEK_TEST_KEY',
    reasoning: 'medium', contextWindow: 65536, maxTokens: 4096, ...consent(await app.settings.get()) })
  const cleared = await app.settings.update({ provider: 'deepseek', model,
    api: null, baseURL: null, credentialRef: null, reasoning: null,
    contextWindow: null, maxTokens: null, reasoningEfforts: null, ...consent(configured) })
  assert.equal(cleared.routes.deepseek.api, undefined)
  assert.equal(cleared.routes.deepseek.baseURL, undefined)
  assert.equal(cleared.routes.deepseek.apiKeyEnv, undefined)
  assert.equal(cleared.routes.deepseek.reasoning, undefined)
  assert.equal(cleared.routes.deepseek.modelOverrides?.[model], undefined)
  assert.equal(cleared.routes.deepseek.models.length, 0)
})

test('custom models need declared capacity and cannot clear it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-custom-capacity-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => {
    await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await assert.rejects(app.settings.update({ provider: 'custom', model: 'new',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9995/v1' }),
  { code: 'INVALID_ARGUMENT' })
  const saved = await app.settings.update({ provider: 'custom', model: 'new',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9995/v1',
    contextWindow: 8192, maxTokens: 512 })
  await assert.rejects(app.settings.update({ provider: 'custom', model: 'new',
    contextWindow: null, maxTokens: null }), { code: 'INVALID_ARGUMENT' })
  const after = await app.settings.get()
  assert.deepEqual(after.routes, saved.routes)
  assert.deepEqual(after.revisions, saved.revisions)
})

test('saving the active model without selection preserves its new timeout for the next switch', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-active-model-library-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => {
    await app.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await app.settings.update({ provider: 'custom', model: 'one',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9994/v1',
    contextWindow: 8192, maxTokens: 512, timeoutMs: 1000 })
  const saved = await app.settings.update({ provider: 'custom', model: 'one',
    timeoutMs: 5000, select: false })
  assert.deepEqual(saved.selected, { provider: 'custom', model: 'one', timeoutMs: 1000 })
  assert.deepEqual(saved.savedModels, [{ provider: 'custom', model: 'one', timeoutMs: 5000 }])
  const selected = await app.settings.update({ provider: 'custom', model: 'one', selectOnly: true })
  assert.deepEqual(selected.selected, { provider: 'custom', model: 'one', timeoutMs: 5000 })
})

test('invalid DSH route values map to public argument errors without persisting settings', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-invalid-model-settings-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const before = await app.settings.get()
  for (const changes of [
    { compat: 'invalid' },
    { compat: { supportsStore: 'yes' } },
    { compat: { supportsStore: null } },
    { compat: { openRouterRouting: {} } },
    { reasoningEfforts: ['low'] },
    { reasoningEfforts: {} },
    { reasoningEfforts: { low: null } },
  ]) {
    await assert.rejects(app.settings.update({ provider: 'local', model: 'science',
      api: 'openai-completions', baseURL: 'http://127.0.0.1:9999/v1',
      contextWindow: 8192, maxTokens: 512, ...changes }), error => {
      assert.equal(errorEnvelope(error).body.error.code, 'INVALID_ARGUMENT')
      return true
    })
  }
  const after = await app.settings.get()
  assert.deepEqual(after.routes, before.routes)
  assert.deepEqual(after.revisions, before.revisions)
})

test('pinned catalog rejects compat unsupported by explicit, inherited and catalog APIs before saving', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-compat-api-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const custom = { provider: 'local', model: 'science', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512 }
  const invalid = { supportsStrictTools: true }
  const before = await app.settings.get()
  await assert.rejects(app.settings.update({ ...custom, compat: invalid }), error => {
    assert.equal(errorEnvelope(error).body.error.code, 'INVALID_ARGUMENT')
    assert.equal(errorEnvelope(error).status, 400)
    assert.equal(errorEnvelope(error).exitCode, 2)
    assert.ok(error.cause instanceof PiAiCatalogError)
    return true
  })
  assert.deepEqual((await app.settings.get()).revisions, before.revisions)
  assert.deepEqual((await app.settings.get()).routes, before.routes)

  const saved = await app.settings.update(custom)
  await assert.rejects(app.settings.update({ provider: 'local', model: 'science', compat: invalid }),
    { code: 'INVALID_ARGUMENT' })
  assert.deepEqual((await app.settings.get()).revisions, saved.revisions)
  assert.deepEqual((await app.settings.get()).routes, saved.routes)

  const catalogBefore = await app.settings.get()
  await assert.rejects(app.settings.update({ provider: 'deepseek',
    model: getBuiltinModels('deepseek')[0].id, compat: invalid }), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual((await app.settings.get()).revisions, catalogBefore.revisions)
  assert.deepEqual((await app.settings.get()).routes, catalogBefore.routes)

  const validOpenAI = await app.settings.update({ provider: 'local', model: 'science',
    compat: { supportsStrictMode: true } })
  assert.equal(validOpenAI.routes.local.compat.supportsStrictMode, true)
  const validAnthropic = await app.settings.update({ provider: 'anthropic-custom', model: 'science',
    api: 'anthropic-messages', baseURL: 'http://127.0.0.1:9999/v1',
    contextWindow: 8192, maxTokens: 512, compat: invalid })
  assert.equal(validAnthropic.routes['anthropic-custom'].compat.supportsStrictTools, true)
  const mixedModel = getBuiltinModels('openrouter').find(entry => entry.api === 'openai-completions')
  assert.ok(mixedModel)
  assert.ok(getBuiltinModels('openrouter').some(entry => entry.api === 'anthropic-messages'))
  const mixed = await app.settings.update({ provider: 'openrouter', model: mixedModel.id,
    compat: invalid })
  assert.equal(mixed.selected.model, mixedModel.id)
  assert.equal(mixed.routes.openrouter.compat.supportsStrictTools, true)
})

test('missing DSH settings forms use a public component error', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-missing-settings-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  t.mock.method(app.ctx.settings, 'describe', () => [])
  await assert.rejects(app.settings.get(), { code: 'COMPONENT_MISSING' })
  await assert.rejects(app.settings.update({ provider: 'local', model: 'science' }),
    { code: 'COMPONENT_MISSING' })
})

test('DSH validation in the second settings write reports a durable partial save', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-partial-validation-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  let validationError
  try {
    await app.ctx.settings.mutate('ivoraige-model', [
      { op: 'set', path: ['timeoutMs'], value: -1 },
    ])
  } catch (error) { validationError = error }
  assert.equal(validationError?.name, 'ValidationError')
  const original = app.ctx.settings.mutate
  const secondWrite = t.mock.method(app.ctx.settings, 'mutate', function (namespace, ...args) {
    if (namespace === 'ivoraige-model') throw validationError
    return original.call(this, namespace, ...args)
  })
  const before = await app.settings.get()
  await assert.rejects(app.settings.update({
    provider: 'local', model: 'science', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512,
  }), error => {
    assert.equal(error.code, 'UPSTREAM_FAILURE')
    assert.equal(errorEnvelope(error).status, 502)
    assert.equal(errorEnvelope(error).exitCode, 4)
    assert.deepEqual(error.details.partialSave, {
      persisted: 'routes', failed: 'selected', revisions: { routes: before.revisions.routes + 1 },
    })
    return true
  })
  const after = await app.settings.get()
  assert.ok(after.routes.local)
  assert.equal(after.revisions.routes, before.revisions.routes + 1)
  assert.equal(after.revisions.selected, before.revisions.selected)
  secondWrite.mock.restore()

  const firstWrite = t.mock.method(app.ctx.settings, 'mutate', function (namespace, ...args) {
    if (namespace === 'llm-pi-ai') throw validationError
    return original.call(this, namespace, ...args)
  })
  await assert.rejects(app.settings.update({
    provider: 'other', model: 'science', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512,
  }), { code: 'INVALID_ARGUMENT' })
  firstWrite.mock.restore()
  assert.deepEqual((await app.settings.get()).revisions, after.revisions)

  const ioError = Object.assign(new Error('Injected write failure'), { code: 'EIO' })
  const ioWrite = t.mock.method(app.ctx.settings, 'mutate', function (namespace, ...args) {
    if (namespace === 'llm-pi-ai') throw ioError
    return original.call(this, namespace, ...args)
  })
  await assert.rejects(app.settings.update({
    provider: 'other', model: 'science', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512,
  }), error => error === ioError)
  ioWrite.mock.restore()
  assert.deepEqual((await app.settings.get()).revisions, after.revisions)
})

test('native DSH CAS races map to public conflicts at both settings writes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-settings-cas-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const original = app.ctx.settings.mutate
  await original.call(app.ctx.settings, 'ivoraige-model', [{ op: 'set', path: ['timeoutMs'], value: 120001 }], 0)
  for (const phase of ['routes', 'selected']) {
    const before = await app.settings.get()
    let raced = false
    const mutation = t.mock.method(app.ctx.settings, 'mutate', async function (namespace, ...args) {
      if (namespace === (phase === 'routes' ? 'llm-pi-ai' : 'ivoraige-model') && !raced) {
        raced = true
        if (phase === 'routes') {
          await original.call(this, namespace,
            [{ op: 'set', path: ['providers', 'racer'], value: {
              api: 'openai-completions', baseURL: 'http://127.0.0.1:9998/v1',
              models: [{ id: 'science', contextWindow: 8192, maxTokens: 512 }],
            } }], before.revisions.routes)
        } else {
          await original.call(this, namespace,
            [{ op: 'set', path: ['timeoutMs'], value: 130001 + before.revisions.selected }], before.revisions.selected)
        }
      }
      return original.call(this, namespace, ...args)
    })
    await assert.rejects(app.settings.update({
      provider: 'local', model: 'science', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512,
      routesRevision: before.revisions.routes, selectedRevision: before.revisions.selected,
    }), error => {
      assert.equal(error.code, 'CONFLICT')
      assert.equal(errorEnvelope(error).status, 409)
      assert.equal(errorEnvelope(error).exitCode, 3)
      assert.equal(error.details.expected, before.revisions[phase])
      assert.equal(error.details.actual, before.revisions[phase] + 1)
      if (phase === 'selected') assert.deepEqual(error.details.partialSave, {
        persisted: 'routes', failed: 'selected',
        revisions: { routes: before.revisions.routes + 1 },
      })
      else assert.equal(error.details.partialSave, undefined)
      return true
    })
    mutation.mock.restore()
    const after = await app.settings.get()
    assert.equal(after.revisions.routes, before.revisions.routes + 1)
    assert.equal(after.revisions.selected, before.revisions.selected + (phase === 'selected' ? 1 : 0))
    assert.equal(Boolean(after.routes.local), phase === 'selected')
    assert.deepEqual(after.selected, before.selected)
  }
})

test('independent connections in one provider family keep actual requests and credentials disjoint', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-independent-connections-'))
  const store = join(directory, 'records.sqlite')
  const settingsDir = join(directory, 'settings')
  const requests = []
  const servers = []
  let app
  t.after(async () => {
    if (app) await app.dispose()
    await Promise.all(servers.map(server => {
      server.closeAllConnections()
      return new Promise(resolve => server.close(resolve))
    }))
    await rm(directory, { recursive: true, force: true })
  })
  async function endpoint(name) {
    const server = createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      requests.push([name, request.headers.authorization, JSON.parse(body).model])
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end([
        { choices: [{ delta: { content: name }, index: 0, finish_reason: null }] },
        { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
      ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n')
    })
    servers.push(server)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    return 'http://127.0.0.1:' + server.address().port + '/v1'
  }
  const legacyURL = await endpoint('legacy'), otherURL = await endpoint('other')
  app = await createApp({ store, settingsDir })
  const capacity = { contextWindow: 8192, maxTokens: 512 }
  const legacy = await app.settings.update({ provider: 'local-family', model: 'same-model',
    api: 'openai-completions', baseURL: legacyURL, credentialRef: 'IVORAIGE_A_KEY', ...capacity })
  assert.deepEqual(legacy.connections, [{ id: 'local-family', provider: 'local-family', explicit: false }])
  const newRequest = { provider: 'local-family', model: 'same-model', api: 'openai-completions',
    baseURL: otherURL, credentialRef: 'IVORAIGE_B_KEY', newConnection: true, select: false, ...capacity,
    routesRevision: legacy.revisions.routes, selectedRevision: legacy.revisions.selected }
  const { settings: created } = await app.operations.invoke('updateSettings', newRequest)
  const id = created.createdConnectionId
  assert.notEqual(id, 'local-family')
  assert.deepEqual(created.selected, legacy.selected)
  assert.deepEqual(created.connections.find(connection => connection.id === id),
    { id, provider: 'local-family', explicit: true })
  assert.equal(created.routes['local-family'].baseURL, legacyURL)
  assert.equal(created.routes[id].baseURL, otherURL)
  await assert.rejects(app.operations.invoke('updateSettings', newRequest), { code: 'CONFLICT' })
  const shared = await app.settings.update({ provider: id, model: 'extra-model', select: false, ...capacity })
  assert.deepEqual(shared.routes[id].models.map(item => item.id), ['same-model', 'extra-model'])
  assert.equal(shared.connections.length, 2)
  assert.equal(shared.routes[id].apiKeyEnv, 'IVORAIGE_B_KEY')
  await app.settings.setCredential({ ref: 'IVORAIGE_A_KEY', value: 'fixture-a-key' })
  await app.settings.setCredential({ ref: 'IVORAIGE_B_KEY', value: 'fixture-b-key' })
  const initial = await app.settings.get()
  assert.equal(Object.hasOwn(initial, 'previewDefault'), false)
  assert.ok(initial.previewOptions.some(item => item.connectionId === 'local-family' && item.model === 'same-model'))
  assert.deepEqual(requests, [])
  await app.dispose()
  app = await createApp({ store, settingsDir })
  assert.deepEqual((await app.settings.get()).connections, shared.connections)
  assert.deepEqual(app.settings.resolve(), legacy.selected)
  const basis = { sourceText: 'A test.', sourceLang: 'en', targetLang: 'zh-CN', effectiveContext: {},
    effectiveTarget: {}, termConstraintSetId: 'none' }
  const model = app.ctx.get('ivoraige.translationModel')
  const pinned = await model.preflight({ basis })
  assert.equal((await model.translate({ basis })).text, 'legacy')
  await app.settings.update({ provider: id, model: 'same-model', selectOnly: true })
  assert.notEqual(model.configuration().configurationId, pinned.configurationId)
  await assert.rejects(model.translate({ basis, pinned }), { code: 'PRECONDITION_FAILED' })
  assert.equal((await model.translate({ basis })).text, 'other')
  await app.settings.update({ provider: id, model: 'extra-model', selectOnly: true })
  assert.equal((await model.translate({ basis })).text, 'other')
  assert.deepEqual(requests, [
    ['legacy', 'Bearer fixture-a-key', 'same-model'],
    ['other', 'Bearer fixture-b-key', 'same-model'],
    ['other', 'Bearer fixture-b-key', 'extra-model'],
  ])

  await app.settings.update({ provider: 'local-family', model: 'same-model', selectOnly: true })
  const form = app.ctx.settings.describe().find(item => item.ns === 'llm-pi-ai')
  const { [id]: removed, ...remaining } = form.value.providers
  await app.ctx.settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers'], value: remaining }], form.revision)
  const unavailable = await app.settings.get()
  assert.ok(!unavailable.previewOptions.some(item => item.connectionId === id))
  assert.deepEqual(unavailable.selected, legacy.selected)
  assert.equal(requests.length, 3)
  await app.dispose()
  app = await createApp({ store, settingsDir })
  assert.equal(Object.hasOwn(await app.settings.get(), 'previewDefault'), false)
})

test('retired preview metadata does not block reopening or pin a model', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-retired-preview-'))
  let app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  await app.settings.update({ provider: 'local', model: 'science',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512 })
  const current = await app.settings.update({ provider: 'local', model: 'other', select: false,
    contextWindow: 8192, maxTokens: 512 })
  await app.dispose()
  // The profile may contain a reference written by a retired development build.
  const patchPath = join(directory, 'cordis.patch.yml')
  const patches = parseYaml(await readFile(patchPath, 'utf8'))
  const modelPatch = patches.findLast(row => row.id === 'ivoraige-model' && row.config)
  assert.ok(modelPatch)
  modelPatch.config.previewDefault = { connectionId: 'local', model: 'other' }
  await writeFile(patchPath, stringifyYaml(patches))
  app = await bootModelSettings({ directory })
  const reopened = await app.settings.get()
  assert.equal(Object.hasOwn(reopened, 'previewDefault'), false)
  assert.deepEqual(reopened.selected, current.selected)
  assert.deepEqual(reopened.savedModels, current.savedModels)
  const impact = await app.settings.referenceImpact({ connectionId: 'local', model: 'other' })
  assert.deepEqual(impact.blockers, [])
  assert.equal(Object.hasOwn(impact, 'previewModel'), false)
  const removed = await app.settings.removeReference({ connectionId: 'local', model: 'other',
    routesRevision: impact.revisions.routes, selectedRevision: impact.revisions.selected })
  assert.deepEqual(removed.selected, current.selected)
  assert.ok(!removed.savedModels.some(item => item.model === 'other'))
})

test('first built-in override and existing provider auth require explicit cross-origin confirmation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-catalog-auth-impact-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const builtin = getBuiltinModels('deepseek')[0]
  const selected = { provider: 'deepseek', model: builtin.id }
  const override = 'https://fake-user:secret@other.example/v2?token=hidden'
  const getRevisions = view => ({ routesRevision: view.revisions.routes, selectedRevision: view.revisions.selected })
  const fresh = await app.settings.get()
  assert.equal(fresh.routes.deepseek, undefined)
  const first = await app.settings.referenceImpact({ connectionId: 'deepseek', candidateBaseURL: override })
  assert.deepEqual(first.destination, { requiresConfirmation: true, origins: ['https://other.example'] })
  assert.doesNotMatch(JSON.stringify(first), /fake-user|secret|token=hidden/)
  const change = { ...selected, baseURL: 'https://other.example/v2' }
  await assert.rejects(app.settings.update({ ...change, ...getRevisions(fresh) }), {
    code: 'PRECONDITION_FAILED',
  })
  await assert.rejects(app.settings.update({ ...change, allowCredentialDestinationChange: true }), {
    code: 'PRECONDITION_FAILED',
  })
  assert.equal((await app.settings.get()).routes.deepseek, undefined)
  // An ordinary built-in default or explicit path on the identical origin is
  // not sent through the credential reauthorization gate.
  const sameOrigin = new URL('/some-path', builtin.baseUrl).href
  assert.equal((await app.settings.referenceImpact({ connectionId: 'deepseek', candidateBaseURL: sameOrigin })).destination, null)
  const existing = await app.settings.update({ ...selected, baseURL: sameOrigin })
  assert.equal(existing.routes.deepseek.apiKeyEnv, undefined)
  const explicit = await app.settings.updateConnection({ connectionId: 'deepseek', baseURL: change.baseURL,
    ...getRevisions(existing), allowCredentialDestinationChange: true })
  assert.equal(new URL(explicit.routes.deepseek.baseURL).origin, 'https://other.example')

  // Existing custom routes may also have provider-scoped auth when no
  // apiKeyEnv field exists. New explicit custom identities remain allowed.
  const created = await app.settings.update({ provider: 'fresh-custom', model: 'm', newConnection: true,
    api: 'openai-completions', baseURL: 'http://127.0.0.1:8120', contextWindow: 8192, maxTokens: 256,
    ...getRevisions(await app.settings.get()) })
  const connectionId = created.createdConnectionId
  const edit = { connectionId, baseURL: 'http://127.0.0.1:8121', ...getRevisions(created) }
  assert.equal(created.routes[connectionId].apiKeyEnv, undefined)
  await assert.rejects(app.settings.updateConnection(edit), { code: 'PRECONDITION_FAILED' })
  assert.equal((await app.settings.get()).routes[connectionId].baseURL, 'http://127.0.0.1:8120')
  assert.equal((await app.settings.updateConnection({ ...edit, allowCredentialDestinationChange: true }))
    .routes[connectionId].baseURL, 'http://127.0.0.1:8121')
})


test('a legacy custom identity with retained DSH auth is not treated as a new connection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-retained-provider-auth-'))
  const app = await bootModelSettings({ directory })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const provider = 'removed-local'
  await app.ctx.credentials.modifyRecord('llm-pi-ai/' + provider, () => ({ kind: 'api-key', key: 'synthetic-local-fixture' }))
  const baseURL = 'http://127.0.0.1:8400/v1'
  const { destination, revisions } = await app.settings.referenceImpact({ connectionId: provider, candidateBaseURL: baseURL })
  assert.deepEqual(destination, { requiresConfirmation: true, origins: ['http://127.0.0.1:8400'] })
  const request = { provider, model: 'fixture', api: 'openai-completions', baseURL, contextWindow: 8192, maxTokens: 256,
    routesRevision: revisions.routes, selectedRevision: revisions.selected }
  await assert.rejects(app.settings.update(request), { code: 'PRECONDITION_FAILED' })
  assert.equal((await app.settings.get()).routes[provider], undefined)
  const saved = await app.settings.update({ ...request, allowCredentialDestinationChange: true })
  assert.equal(saved.routes[provider].baseURL, baseURL)
  assert.doesNotMatch(JSON.stringify(saved), /synthetic-local-fixture/)
})
