// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createApp } from '../src/app.mjs'
import { serve } from '../src/http.mjs'
import { KernelError } from '../src/errors.mjs'
import { mcpConfiguration } from '../src/mcp-configuration.mjs'
import { textFixture } from './fixtures/text-cli.mjs'
import { connectMcp } from './fixtures/mcp-client.mjs'

const path = '/api/entries/mcp/configuration'

async function paired(t, app) {
  const server = await serve(app, { port: 0 })
  t.after(() => server.close())
  const origin = server.url
  assert.equal((await fetch(origin + path)).status, 401)
  const { credential } = app.host.browserBootstrap()
  const exchange = await fetch(origin + '/api/host/session', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) })
  assert.equal(exchange.status, 200)
  const cookie = exchange.headers.get('set-cookie').split(';')[0]
  const { csrfToken } = await exchange.json()
  const headers = { Origin: origin, Cookie: cookie, 'X-Ivoraige-CSRF': csrfToken, 'Content-Type': 'application/json' }
  return endpoint => fetch(origin + endpoint, { headers })
}

test('stdio configuration checks local files without creating a host and diagnoses absent or temporary owners', async t => {
  const f = await textFixture(t)
  const config = await mcpConfiguration(f.store)
  assert.deepEqual(config, { mcpServers: { ivoraige: { command: process.execPath,
    args: [resolve('src/cli.mjs'), 'mcp', '--stdio', '--store', f.store,
      '--registry-root', process.env.IVORAIGE_HOST_REGISTRY_ROOT] } } })
  for (const options of [{ folder: f.directory }, { runtime: f.store }, { managedOnly: true }])
    await assert.rejects(mcpConfiguration(f.store, options), { code: 'COMPONENT_MISSING' })
  const attempt = async () => {
    const { stdout, stderr, code } = await f.cli(['mcp', '--stdio', '--json'])
    assert.notEqual(code, 0)
    assert.equal(stdout, '')
    assert.match(stderr, /ivoraige serve.*--store/)
  }
  await attempt()
  assert.equal(existsSync(f.store), false)
  const app = await createApp({ store: f.store })
  try { await attempt() } finally { await app.dispose() }
})

test('installed clients use the stable path and refuse stale or incomplete slots when copying again', async t => {
  const { directory, store } = await textFixture(t)
  const id = 'release-00000000-0000-0000-0000-000000000000'
  const slot = join(directory, id)
  const folder = join(slot, 'app')
  const command = join(directory, 'ivoraige-cli.exe')
  await mkdir(join(folder, 'src'), { recursive: true })
  for (const file of [command, join(slot, 'node.exe'), join(folder, 'src/cli.mjs'), join(folder, 'src/mcp.mjs')])
    await writeFile(file, '', { mode: 0o755 })
  const receipt = active => writeFile(join(directory, 'installation.json'), JSON.stringify({
    product: 'ivoraige', format: 1, active,
  }))
  const copy = () => mcpConfiguration(store, { folder })
  const unavailable = () => assert.rejects(copy(), { code: 'COMPONENT_MISSING' })
  await receipt({ id, mcp: true })
  await unavailable()
  await writeFile(join(folder, 'desktop-channel.json'), JSON.stringify({ managed: true, mcp: true }))
  assert.deepEqual((await copy()).mcpServers.ivoraige, { command,
    args: ['mcp', '--stdio', '--store', store, '--registry-root', process.env.IVORAIGE_HOST_REGISTRY_ROOT] })
  await receipt({ id: 'other', mcp: true })
  await unavailable()
  await receipt({ id, mcp: false })
  await unavailable()
  await receipt({ id, mcp: true })
  await rename(command, command + '.off')
  await unavailable()
})

test('MCP not installed has no copyable configuration and does not implicitly start a transport', async t => {
  const f = await textFixture(t)
  const app = await f.start({ mcp: false })
  const get = await paired(t, app)
  const reply = await get(path)
  assert.equal(reply.status, 503)
  assert.equal((await reply.json()).error.code, 'COMPONENT_MISSING')
  const attempt = await f.cli(['mcp', '--stdio'])
  assert.equal(attempt.stdout, '')
  assert.match(attempt.stderr, /MCP component/)
  assert.equal((await (await get('/api/entries')).json()).mcp.enabled, false)
})

test('copy from a paired host, use SDK stdio, edit without a model and reconnect to the same export', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  const get = await paired(t, app)
  const { configuration } = await (await get(path)).json()
  assert.deepEqual(configuration, await mcpConfiguration(await realpath(f.store)))
  assert.equal((await (await get('/api/entries')).json()).mcp.address, null)
  let client = await connectMcp(configuration, f.directory)
  try {
    const { settings } = await client.read('settings_get')
    assert.equal(settings.selected, null)
    const { document } = await client.read('import', { format: 'txt', origin: 'mcp', language: 'en',
      contentBase64: Buffer.from('The train is on time.').toString('base64') })
    const docId = document.id, targetLang = 'zh-CN'
    const { items } = await client.read('units_list', { docId, targetLang })
    await client.read('unit_update', { unitId: items[0].id, baseRevisionId: null, targetLang, text: '列车准时。' })
    const { taskId } = await client.read('export', { docId, targetLang, contentMode: 'current-translation',
      outputs: [{ format: 'md' }] })
    await client.close()
    client = await connectMcp(configuration, f.directory)
    const { task } = await client.read('task_status', { taskId, waitSeconds: 5 })
    assert.equal(task.state, 'succeeded')
    assert.equal(task.stats.llmCalls, 0)
    const { progress } = await app.operations.invoke('getFirstRun')
    assert.equal(progress.setup, 'welcome')
    assert.equal(progress.translated, false)
    assert.equal((await (await get('/api/entries')).json()).mcp.enabled, false)
  } finally { await client.close() }
})

test('the SDK observes denied settings, refusal and explicit preset selection without a model call', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  const client = await connectMcp(await mcpConfiguration(f.store), f.directory)
  try {
    const { settings } = await client.read('settings_get')
    const request = { presetId: settings.publicPresets[0].id, selectedRevision: settings.revisions.selected,
      routesRevision: settings.revisions.routes, confirmed: true }
    const operation = 'settings_select_preset'
    assert.equal((await client.call(operation, { ...request, confirmed: false })).isError, true)
    assert.equal((await client.read('settings_get')).settings.selected, null)
    const write = app.mcp.tools.get('ivoraige_' + operation)
    const denied = t.mock.method(write, 'invoke', () => { throw new KernelError('UNAUTHORIZED', 'Read only') })
    const failure = await client.call(operation, request)
    assert.equal(failure.isError, true)
    assert.equal(failure.structuredContent.error.code, 'UNAUTHORIZED')
    assert.equal((await client.read('settings_get')).settings.selected, null)
    denied.mock.restore()
    await client.read(operation, request)
    assert.equal((await client.read('settings_get')).settings.selected.model, settings.publicPresets[0].model)
    assert.deepEqual(app.records.listTasks(), [])
  } finally { await client.close() }
})

test('copied MCP arguments select the actual custom registry from an independent client', async t => {
  const f = await textFixture(t)
  const registryRoot = join(f.directory, '登记 入口')
  const app = await f.start({ registryRoot })
  const get = await paired(t, app)
  const { configuration } = await (await get(path)).json()
  const args = configuration.mcpServers.ivoraige.args
  assert.ok(args.includes('--registry-root'))
  assert.equal(args[args.indexOf('--registry-root') + 1], registryRoot)
  const client = await connectMcp(configuration, f.directory)
  try { assert.equal((await client.read('settings_get')).settings.selected, null) }
  finally { await client.close() }
})
