import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createApp } from '../src/app.mjs'
import { KernelError } from '../src/errors.mjs'

test('run options freeze a saved DSH reference and timeout without making it the default', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-explicit-model-'))
  const app = await createApp({ store: join(directory, 'records.sqlite'), settingsDir: join(directory, 'profile') })
  t.after(async () => { await app.dispose(); await rm(directory, { recursive: true, force: true }) })
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push(JSON.parse(body))
    response.setHeader('content-type', 'text/event-stream')
    response.end([
      { choices: [{ delta: { role: 'assistant', content: '图书馆九点开门。' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => { server.closeAllConnections(); server.close() })
  const route = (provider, model, select, port = 37031) => ({
    provider, model, select, api: 'openai-completions', baseURL: `http://127.0.0.1:${port}/v1`,
    contextWindow: 8192, maxTokens: 256, timeoutMs: 4000, credentialRef: 'IVORAIGE_LOCAL_RUN_FIXTURE',
  })
  for (const config of [route('default', 'first', true), route('local', 'second', false, server.address().port)])
    await app.operations.invoke('updateSettings', config)
  await app.operations.invoke('setCredential', { ref: 'IVORAIGE_LOCAL_RUN_FIXTURE', value: 'local-test-only' })
  const model = app.ctx.get('ivoraige.translationModel')
  assert.ok((await app.operations.invoke('capabilities', {})).features.includes('translation-run-overrides'))
  const modelRef = { connectionId: 'local', model: 'second' }
  const admitted = model.freezeAdmission({ modelRef, timeoutMs: 8100 })
  assert.equal(model.freezeAdmission({ modelRef }).timeoutMs, 4000)
  assert.deepEqual([admitted.provider, admitted.model, admitted.timeoutMs, admitted.timeoutSource], ['local', 'second', 8100, 'run'])
  const reading = model.configuration()
  assert.equal(reading.provider, 'default')
  assert.equal(reading.model, 'first')
  assert.throws(() => model.freezeAdmission({ modelRef: { connectionId: 'missing', model: 'second' } }), KernelError)

  // Replacing the selected global model must not substitute the model of a pending explicit run.
  await app.operations.invoke('updateSettings', route('default', 'third', true))
  const result = await model.resolvePromptSelection({ pinned: admitted })
  assert.deepEqual([result.provider, result.model, result.timeoutMs, result.explicitModel], ['local', 'second', 8100, true])
  const { document } = await app.records.importDocument({ format: 'txt', content: 'The library opens at nine.' },
    { sourceId: 'fixture:run', language: 'en' })
  app.tasks.scheduling = true
  const { taskId } = await app.operations.invoke('translate', {
    docId: document.id, targetLang: 'zh-CN', mode: 'careful', modelRef, timeoutMs: 8100,
  })
  assert.deepEqual(app.records.getTask(taskId).modelAdmission, admitted)
  assert.equal((await app.tasks.pause(taskId)).state, 'paused')
  app.tasks.scheduling = false
  await app.tasks.resume(taskId)
  const finished = await app.tasks.wait(taskId)
  assert.equal(finished.state, 'succeeded', JSON.stringify(finished.error))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].model, 'second')
  assert.equal(JSON.parse(requests[0].messages.at(-1).content).sourceText, 'The library opens at nine.')

  const { revisions } = await app.operations.invoke('getSettings', {}).then(result => result.settings)
  await app.operations.invoke('updateSettings', { ...route('local', 'second', false, 37032),
    allowCredentialDestinationChange: true, routesRevision: revisions.routes, selectedRevision: revisions.selected })
  await assert.rejects(model.resolvePromptSelection({ pinned: admitted }), /Model configuration changed/)
})
