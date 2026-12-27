// SPDX-License-Identifier: MIT
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { runCli } from '../../src/cli.mjs'
import { createApp, startHost } from '../../src/app.mjs'

export async function execute(args, input = [], options = {}) {
  let stdout = '', stderr = ''
  const stdin = Array.isArray(input) ? Readable.from(input) : input
  const code = await runCli(args, { stdin, stdout: { write(value) { stdout += value } },
    stderr: { write(value) { stderr += value } }, ...options })
  return { code, stdout, stderr }
}

export async function textFixture(t, releaseTag) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-text 路径-'))
  const store = join(directory, 'store.sqlite')
  const options = { store, settingsDir: join(directory, 'settings'), components: { directory: join(directory, 'components'), releaseTag } }
  const requests = []
  let app, respond = ({ sourceText }) => '译 ' + sourceText
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const content = JSON.parse(body).messages.at(-1).content
    const payload = JSON.parse(typeof content === 'string' ? content : content[0].text)
    requests.push(payload)
    const result = await respond(payload)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end([
      { choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: { content: result }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
    ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const config = { provider: 'local', model: 'test', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', credentialRef: 'IVORAIGE_TEXT_TEST',
    contextWindow: 8192, maxTokens: 512 }
  async function close() { await app?.dispose(); app = null }
  t.after(async () => {
    await close()
    server.closeAllConnections()
    await new Promise(done => server.close(done))
    await rm(directory, { recursive: true, force: true })
  })
  return { directory, store, requests, config, close, respond(fn) { respond = fn },
    async configure() {
      app = await createApp(options)
      await app.settings.update(config)
      await app.settings.setCredential({ ref: config.credentialRef, value: 'test-only' })
      await close()
    },
    async start(overrides = {}) { app = await startHost({ ...options, ...overrides }); return app },
    cli: (args, input, io) => execute(['--store', store, ...(releaseTag ? ['--plugin-release', releaseTag] : []), ...args], input, io) }
}
