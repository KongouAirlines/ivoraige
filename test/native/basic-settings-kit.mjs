// SPDX-License-Identifier: MIT
// Run with the installed runtime in a fresh core slot. No graphical entry,
// registry preference writes, external service or system Node is required.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const dataDir = process.env.IVORAIGE_DATA_DIR
assert.ok(dataDir && process.env.IVORAIGE_HOST_REGISTRY_ROOT)
const command = promisify(execFile)
const inspect = async () => (await command(resolve('../ivoraige-tray.exe'), ['--probe-status', dataDir],
  { timeout: 10000, windowsHide: true })).stdout.trim().split(' ')[0]
const send = async input => {
  const result = command(process.execPath, ['src/tray-setup.mjs', dataDir], { timeout: 30000, windowsHide: true })
  result.child.stdin.end(JSON.stringify(input))
  const { stdout, stderr } = await result
  assert.equal(stderr, '')
  return JSON.parse(stdout)
}

assert.equal(await inspect(), 'absent')
assert.equal((await send({ action: 'load' })).status, 'unknown')
assert.equal(await inspect(), 'absent')
let calls = 0
const server = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  const content = JSON.parse(body).messages.at(-1).content
  const prompt = JSON.parse(typeof content === 'string' ? content : content[0].text)
  assert.equal(prompt.sourceText, 'The afternoon train leaves at three.')
  calls++
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const [delta, finish_reason] of [[{ role: 'assistant', content: '' }, null],
    [{ content: '下午三点发车。' }, null], [{}, 'stop']]) {
    response.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason, index: 0 }] }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let host
try {
  const { launch } = await import(pathToFileURL(resolve('src/launch.mjs')))
  host = await launch({ dataDir, open: false, port: 0 })
  assert.equal(await inspect(), 'ready')
  const { settings } = host.app
  const key = 'IVORAIGE_TEST_BASIC_LOCAL'
  await settings.update({ provider: 'local', model: 'test', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', credentialRef: key,
    contextWindow: 8192, maxTokens: 512, select: false })
  await settings.setCredential({ ref: key, value: 'local-fixture' })
  const { view } = await send({ action: 'load' })
  assert.equal(view.sample, '')
  assert.equal(view.progress, 'pending')
  const item = view.services.find(row => row.kind === 'saved')
  const saved = await send({ action: 'save', version: view.version, confirmed: true, locale: 'zh',
    languages: { source: 'en', target: 'zh-CN' }, service: { key: item.key } })
  assert.equal(saved.status, 'saved')
  assert.equal(saved.view.progress, 'complete')
  assert.equal(calls, 0)
  const { translation } = await send({ action: 'sample', confirmed: true, version: saved.view.version })
  assert.equal(translation, '下午三点发车。')
  const taskId = host.app.records.listTasks().find(item => item.kind === 'translate').id
  assert.equal((await send({ action: 'result', taskId })).translation, translation)
  assert.equal(calls, 1)
  assert.equal(await inspect(), 'ready')
  const progress = await host.app.operations.invoke('getFirstRun')
  assert.equal(progress.progress.translated, true)
  assert.equal(progress.progress.setup, 'welcome')
} finally {
  await host?.close()
  server.closeAllConnections()
  await new Promise(done => server.close(done))
}
assert.equal(await inspect(), 'absent')
console.log('Installed core native probe, private-pipe settings and one loopback translation passed')
