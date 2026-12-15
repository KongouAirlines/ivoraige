import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { startHost } from '../src/app.mjs'
import { attachHost, observeHost } from '../src/host-client.mjs'
import { serve } from '../src/http.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const execute = promisify(execFile)
const root = resolve(import.meta.dirname, '..')
const translated = '实验室里很安静。'
const modelName = 'view-lifecycle-model'

async function bounded(work, label, ms = 10_000) {
  const timer = new AbortController()
  try {
    return await Promise.race([work, delay(ms, undefined, { signal: timer.signal }).then(() => {
      throw new Error(label + ' timed out')
    })])
  } finally { timer.abort() }
}

async function loopbackModel(cleanup) {
  const received = Promise.withResolvers()
  const release = Promise.withResolvers()
  let requests = 0
  async function handle(request, response) {
    requests++
    let body = ''
    for await (const chunk of request) body += chunk
    received.resolve({ response, method: request.method, path: request.url, model: JSON.parse(body).model })
    await release.promise
    if (response.destroyed) return
    const frames = [
      { choices: [{ delta: { role: 'assistant', content: translated }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
    ]
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n')
  }
  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      received.reject(error)
      response.destroy()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup(async () => {
    release.resolve()
    const closed = new Promise((done, fail) => server.close(error => error ? fail(error) : done()))
    server.closeAllConnections()
    await closed
  })
  return { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
    request: received.promise, release: release.resolve, get requests() { return requests } }
}

async function pairView(origin, location) {
  const owner = await attachHost(location)
  let grant
  try { grant = await owner.client.request('ownerBootstrap') }
  finally { await owner.dispose() }
  assert.equal(grant.origin, origin)
  const exchange = await fetch(origin + '/api/host/session', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: grant.credential }), signal: AbortSignal.timeout(5000),
  })
  assert.equal(exchange.status, 200, 'The workbench must pair with the selected resident')
  const cookie = exchange.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const { dataDomainRef, generation } = await exchange.json()
  const read = (path, signal = AbortSignal.timeout(5000)) =>
    fetch(new URL(path, origin), { headers: { Cookie: cookie }, signal })
  return { dataDomainRef, generation, read }
}

async function openTaskView(view, taskId, cleanup) {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const stream = await bounded(view.read('/api/events/state?taskId=' + encodeURIComponent(taskId),
    controller.signal), 'View events connection')
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/)
  const reader = stream.body.getReader()
  const decoder = new TextDecoder()
  let frame = ''
  while (!frame.includes('\n\n')) {
    const { value, done } = await bounded(reader.read(), 'View ready event')
    assert.equal(done, false)
    frame += decoder.decode(value, { stream: true })
  }
  reader.releaseLock()
  const [event, payload] = frame.slice(0, frame.indexOf('\n\n')).split('\n')
  assert.equal(event, 'event: state.ready')
  assert.ok(payload.startsWith('data: '))
  const ready = JSON.parse(payload.slice(6))
  assert.deepEqual(ready.scope, { taskId })
  assert.equal(ready.generation, view.generation)
  const snapshot = await view.read('/api/state?subscriptionId=' + encodeURIComponent(ready.subscriptionId))
  assert.equal(snapshot.status, 200)
  const { state, generation } = await snapshot.json()
  assert.equal(generation, view.generation)
  assert.deepEqual(state.tasks.map(task => task.id), [taskId])
  return { task: state.tasks[0], subscriptionId: ready.subscriptionId, close: () => controller.abort() }
}

test('a detached CLI translation survives a paired HTTP view disconnect and reopens on the same host',
  { timeout: 45_000 }, async t => {
    const cleanup = createCleanup(t)
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'iv-view-'))
    cleanup(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }))
    const model = await loopbackModel(cleanup)
    const location = { store: join(directory, 'store.sqlite'), registryRoot: join(directory, 'registry') }
    const settingsDir = join(directory, 'settings')
    const app = await startHost({ ...location, settingsDir,
      components: { directory: join(directory, 'components') } })
    cleanup(() => app.dispose())
    cleanup(model.release)
    const http = await serve(app, { port: 0 })

    const credentialRef = 'IVORAIGE_VIEW_LIFECYCLE_TEST_KEY'
    await app.settings.update({ provider: 'view-lifecycle-test', model: modelName, api: 'openai-completions',
      baseURL: model.baseURL, credentialRef, contextWindow: 8192, maxTokens: 512 })
    await app.settings.setCredential({ ref: credentialRef, value: 'synthetic-loopback-only' })
    const { document } = await app.records.importDocument({ format: 'txt', content: 'The laboratory is quiet.' },
      { sourceId: 'view-lifecycle:source', language: 'en' })

    const { stdout } = await execute(process.execPath, [
      'src/cli.mjs', '--store', location.store, '--registry-root', location.registryRoot,
      '--settings-dir', settingsDir, '--json', '--no-wait', 'translate', document.id,
      '--target-lang', 'zh', '--mode', 'fast',
    ], { cwd: root, windowsHide: true, timeout: 15_000, killSignal: 'SIGKILL' })
    const { taskId } = JSON.parse(stdout)
    assert.equal(typeof taskId, 'string')
    const pending = await bounded(model.request, 'Model request')
    assert.deepEqual([pending.method, pending.path, pending.model], ['POST', '/v1/chat/completions', modelName])
    assert.equal(model.requests, 1)

    const first = await pairView(http.url, location)
    assert.deepEqual([first.dataDomainRef, first.generation], [app.dataDomainRef, app.generation])
    const live = await openTaskView(first, taskId, cleanup)
    assert.equal(live.task.docId, document.id)
    assert.equal(live.task.state, 'running')
    assert.ok(app.events.sessions.has(live.subscriptionId))

    // Closing the browser's state stream releases its HTTP subscription.
    // The native window and WebView lifecycle are outside this test boundary.
    live.close()
    const disconnectDeadline = performance.now() + 5000
    while (app.events.sessions.has(live.subscriptionId) && performance.now() < disconnectDeadline)
      await delay(20)
    assert.equal(app.events.sessions.has(live.subscriptionId), false)
    assert.deepEqual(await observeHost(location), { status: 'ready', generation: first.generation })
    assert.equal((await app.tasks.get(taskId)).state, 'running')
    assert.equal(pending.response.destroyed, false, 'Closing the view must leave the model connection alive')
    assert.equal(pending.response.writableEnded, false)

    model.release()
    const finished = await bounded(app.tasks.wait(taskId), 'Translation completion')
    assert.equal(finished.state, 'succeeded', JSON.stringify(finished.error))
    assert.equal(finished.stats.llmCalls, 1)

    const second = await pairView(http.url, location)
    assert.deepEqual([second.dataDomainRef, second.generation], [first.dataDomainRef, first.generation])
    const reopened = await openTaskView(second, taskId, cleanup)
    assert.notEqual(reopened.subscriptionId, live.subscriptionId)
    assert.equal(reopened.task.docId, document.id)
    assert.equal(reopened.task.state, 'succeeded')
    const detail = await second.read('/api/tasks/' + encodeURIComponent(taskId))
    assert.equal(detail.status, 200)
    const { task } = await detail.json()
    assert.equal(task.id, taskId)
    assert.equal(task.state, 'succeeded')
    assert.equal(task.stats.llmCalls, 1)
    assert.equal(finished.checkpoints.length, 1)
    const unitId = encodeURIComponent(finished.checkpoints[0].unitId)
    const revision = await second.read('/api/units/' + unitId + '?targetLang=zh')
    assert.equal(revision.status, 200)
    assert.equal((await revision.json()).accepted?.text, translated)
    assert.deepEqual(app.records.listTasks().filter(row => row.kind === 'translate').map(row => row.id), [taskId])
    assert.equal(model.requests, 1)
    reopened.close()
  })
