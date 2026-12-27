// Executed outside the checkout against staged npm files and production modules.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { assertProductionSecurityBaseline } from './dependency-security-baseline.mjs'

const root = resolve('node_modules/ivoraige')
const require = createRequire(import.meta.url)
await assertProductionSecurityBaseline(resolve('node_modules'))
for (const name of ['react', 'react-dom', 'esbuild', '@earendil-works/pi-ai',
  '@eslint-community/regexpp', '@standard-schema/spec', 'chokidar', 'execa', 'js-yaml', 'resolve.exports']) {
  assert.throws(() => require.resolve(name), { code: 'MODULE_NOT_FOUND' }, name)
}
const { createApp } = await import('./node_modules/ivoraige/src/app.mjs')
const { serve } = await import('./node_modules/ivoraige/src/http.mjs')
const { bootModelSettings } = await import('./node_modules/ivoraige/src/model-settings.mjs')
const { TranslationModel } = await import('./node_modules/ivoraige/src/translation-model.mjs')
const { JobsLocal, builtinProviders, getBuiltinModels } = await import('./node_modules/ivoraige/dist/dsh.mjs')
const { waitForJob } = await import('./node_modules/ivoraige/src/job-wait.mjs')
assert.ok(builtinProviders().length)
assert.ok(getBuiltinModels('openai').length)

let requests = 0
const mock = createServer(async (req, res) => {
  requests++
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  if (body.model !== 'scientific' || req.headers.authorization !== 'Bearer mock-only-token') {
    res.writeHead(400).end()
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const events = [
    { choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] },
    { choices: [{ delta: { content: 'translation result' }, index: 0, finish_reason: null }] },
    { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
  ]
  res.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n')
})
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
let profile, app, web
try {
  profile = await bootModelSettings({ directory: resolve('runtime-dependency-profile') })
  const route = { provider: 'local', model: 'scientific', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    credentialRef: 'IVORAIGE_TEST_KEY', contextWindow: 8192, maxTokens: 512 }
  await profile.settings.update(route)
  await profile.settings.setCredential({ ref: 'IVORAIGE_TEST_KEY', value: 'mock-only-token' })
  await assert.rejects(profile.settings.update({ ...route, maxTokens: -1 }))
  await profile.ctx.plugin(TranslationModel, {
    select: () => profile.settings.resolve(),
    route: id => profile.ctx.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')?.value?.providers?.[id],
  })
  await profile.ctx.plugin(JobsLocal, { maxConcurrentJobsPerOwner: 1 })
  const jobs = profile.ctx.get('jobs')
  const detach = jobs.attachController('production runtime smoke')
  profile.ctx.effect(() => () => detach())
  let translation
  const id = jobs.start({ kind: 'runtime-probe', label: 'Mock translation', run: () => ({
    done: (async () => {
      translation = await profile.ctx.get('ivoraige.translationModel').translate({ basis: {
        sourceText: 'A cell divides.', sourceLang: 'en', targetLang: 'zh-CN',
        effectiveContext: {}, effectiveTarget: {}, termConstraintSetId: 'none',
      } })
      return { status: 'completed', result: translation }
    })(),
    cancel: () => {},
  }) })
  const job = await waitForJob(jobs, id, 10_000)
  assert.equal(job.status, 'completed')
  assert.equal(translation.text, 'translation result')
  assert.equal(requests, 1)
  await profile.dispose()
  profile = null

  app = await createApp()
  // Host ownership is tested by the existing full package smoke. Use its
  // explicit trusted test-only authorization contract for this no-store probe.
  const facade = new Proxy(app, {
    get(target, key, receiver) {
      if (key === 'host') return undefined
      return Reflect.get(target, key, receiver)
    },
  })
  web = await serve(facade, { port: 0, staticDir: join(root, 'dist/web'), mcp: true, authorizeOwner: () => true })
  for (const file of ['/', '/app.js', '/app.css']) {
    const response = await fetch(new URL(file, web.url), { signal: AbortSignal.timeout(10_000) })
    assert.equal(response.status, 200)
    assert.ok((await response.text()).length > 20)
  }
  const response = await fetch(new URL('/mcp', web.url), {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } }),
  })
  assert.equal(response.status, 200)
  const body = await response.text()
  const reply = JSON.parse(body.startsWith('event:') ? body.split('\n').find(line => line.startsWith('data: ')).slice(6) : body)
  assert.equal(reply.result.serverInfo.name, 'ivoraige')
} finally {
  await web?.close()
  await app?.dispose()
  await profile?.dispose()
  mock.closeAllConnections()
  await new Promise(resolve => mock.close(resolve))
}
