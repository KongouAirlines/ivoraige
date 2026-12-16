import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const execute = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')
export const translated = '实验室里很安静。'
const modelName = 'view-lifecycle-model'

export async function bounded(work, label, ms = 10_000) {
  const timer = new AbortController()
  try {
    return await Promise.race([work, delay(ms, undefined, { signal: timer.signal }).then(() => {
      throw new Error(label + ' timed out')
    })])
  } finally { timer.abort() }
}

export async function loopbackModel(cleanup) {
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

export async function pairView(origin, location, application = root) {
  const { attachHost } = await import(pathToFileURL(resolve(application, 'src/host-client.mjs')))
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

export async function seedTranslation(app, model) {
  const credentialRef = 'IVORAIGE_VIEW_LIFECYCLE_TEST_KEY'
  await app.settings.update({ provider: 'view-lifecycle-test', model: modelName, api: 'openai-completions',
    baseURL: model.baseURL, credentialRef, contextWindow: 8192, maxTokens: 512 })
  await app.settings.setCredential({ ref: credentialRef, value: 'synthetic-loopback-only' })
  const { document } = await app.records.importDocument({ format: 'txt', content: 'The laboratory is quiet.' },
    { sourceId: 'view-lifecycle:source', language: 'en' })
  return document
}

export async function submitTranslation(location, settingsDir, document, model,
  { command = (args, options) => [process.execPath, ['src/cli.mjs', ...args], { cwd: root, ...options }] } = {}) {
  const { stdout } = await execute(...command([
    '--store', location.store, '--registry-root', location.registryRoot,
    '--settings-dir', settingsDir, '--json', '--no-wait', 'translate', document.id,
    '--target-lang', 'zh', '--mode', 'fast',
  ], { encoding: 'utf8', windowsHide: true, timeout: 15_000, killSignal: 'SIGKILL' }))
  const { taskId } = JSON.parse(stdout)
  assert.equal(typeof taskId, 'string')
  const pending = await bounded(model.request, 'Model request')
  assert.deepEqual([pending.method, pending.path, pending.model], ['POST', '/v1/chat/completions', modelName])
  assert.equal(model.requests, 1)
  return { taskId, pending }
}
