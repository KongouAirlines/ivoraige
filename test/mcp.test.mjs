import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { PassThrough } from 'node:stream'
import { createMcpHttp, runMcpStdio } from '../src/mcp.mjs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { Service, z } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import { serve } from './fixtures/owner-http.mjs'
import { runCli } from '../src/cli.mjs'
import { KernelError } from '../src/errors.mjs'
import packageInfo from '../package.json' with { type: 'json' }

const targetLang = 'zh'

test('disconnecting an MCP artifact read releases its real Records lease', { timeout: 10_000 }, async t => {
  const f = await fixture(t)
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'Artifact source.' }, { language: 'en' })
  const { artifacts: [artifact] } = await f.app.exporter.exportDocument(document.id,
    { contentMode: 'source', outputs: [{ format: 'md' }] })
  let entered, release
  const started = new Promise(resolve => { entered = resolve })
  const openArtifact = f.app.resources.openArtifact.bind(f.app.resources)
  f.app.resources.openArtifact = async (...args) => {
    const resource = await openArtifact(...args)
    resource.file.readFile = ({ signal } = {}) => new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      release = () => { signal?.removeEventListener('abort', abort); resolve(Buffer.from('released')) }
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
      entered()
    })
    return resource
  }
  t.after(() => release?.())
  const controller = new AbortController()
  const waiting = fetch(`${f.server.url}/mcp`, {
    method: 'POST', signal: controller.signal,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 71, method: 'resources/read',
      params: { uri: `ivoraige://artifacts/${artifact.id}` } }),
  }).catch(() => undefined)
  try {
    await Promise.race([started, waiting.then(async response => { throw new Error(`Read ended before opening: ${response && await response.text()}`) })])
    assert.equal(f.app.records.artifactLeases.get(artifact.id), 1)
    await assert.rejects(f.app.records.deleteArtifact(document.id, artifact.id), { code: 'CONFLICT' })
    controller.abort()
    await waiting
    for (let attempt = 0; f.app.records.artifactLeases.has(artifact.id) && attempt < 50; attempt++)
      await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(f.app.records.artifactLeases.has(artifact.id), false)
    assert.equal(f.app.resources.opened.size, 0)
    await f.app.records.deleteArtifact(document.id, artifact.id)
  } finally { release?.() }
})
const upload = (content, format = 'txt') => ({
  contentBase64: Buffer.from(content).toString('base64'), format, language: 'en', origin: 'mcp',
})
const client = options => new Client({ name: 'ivoraige-integration-test', version: '1.0.0' }, options)
const body = response => {
  assert.equal(response.content?.[0]?.type, 'text')
  const parsed = JSON.parse(response.content[0].text)
  assert.deepEqual(response.structuredContent, parsed)
  return parsed
}
async function call(connection, name, args = {}) {
  const response = await connection.callTool({ name: `ivoraige_${name}`, arguments: args })
  assert.equal(response.isError, undefined, JSON.stringify(body(response)))
  return body(response)
}
async function failure(connection, name, args, code) {
  const response = await connection.callTool({ name: `ivoraige_${name}`, arguments: args })
  assert.equal(response.isError, true)
  const error = body(response)
  assert.equal(error.apiVersion, '2.0')
  assert.equal(error.error.code, code)
  return error.error
}
async function done(connection, taskId) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const { task } = await call(connection, 'task_status', { taskId, waitSeconds: 1 })
    if (['succeeded', 'failed', 'canceled', 'paused'].includes(task.state)) return task
  }
  throw new Error(`Task ${taskId} did not finish`)
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-mcp-'))
  const store = join(directory, 'store.sqlite')
  const exportDir = join(directory, 'exports')
  const appOptions = { ...options, ...(options.settingsDir === true ? { settingsDir: join(directory, 'settings') } : {}) }
  let app = await createApp({ store, exportDir, ...appOptions })
  let server = await serve(app, { port: 0 })
  const connections = []
  t.after(async () => {
    const errors = []
    const attempt = async action => { try { await action() } catch (error) { errors.push(error) } }
    await Promise.all(connections.map(connection => attempt(() => connection.close())))
    await attempt(() => server?.close())
    await attempt(() => app?.dispose())
    await attempt(() => rm(directory, { recursive: true, force: true }))
    if (errors.length) throw new AggregateError(errors, 'MCP fixture cleanup failed')
  })
  return {
    get app() { return app }, get server() { return server }, directory, store, exportDir,
    async connect(options) {
      const connection = client(options)
      await connection.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)))
      connections.push(connection)
      return connection
    },
    async restart() {
      await Promise.all(connections.splice(0).map(connection => connection.close()))
      await server.close(); await app.dispose()
      app = await createApp({ store, exportDir, ...appOptions })
      server = await serve(app, { port: 0 })
    },
  }
}

test('settings errors map consistently through HTTP, CLI and installed MCP tools', async t => {
  const f = await fixture(t, { settingsDir: true })
  const connection = await f.connect()
  const base = { provider: 'local', model: 'science', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512 }
  async function check(input, code, status, cliExit) {
    const http = await fetch(`${f.server.url}/api/settings/modelconfig`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    })
    assert.equal(http.status, status)
    assert.equal((await http.json()).error.code, code)
    await failure(connection, 'settings_update', input, code)
    let out = ''
    const exit = await runCli(['--json', 'settings', '--set', JSON.stringify(input)], { app: f.app,
      stdout: { write(chunk) { out += chunk } }, stderr: { write() {} },
    })
    assert.equal(exit, cliExit)
    assert.equal(JSON.parse(out).error.code, code)
  }
  await check({ ...base, compat: { supportsStore: 'yes' } }, 'INVALID_ARGUMENT', 400, 2)
  await check({ ...base, compat: { supportsStore: null } }, 'INVALID_ARGUMENT', 400, 2)
  await check({ ...base, compat: { openRouterRouting: {} } }, 'INVALID_ARGUMENT', 400, 2)
  await check({ ...base, reasoningEfforts: {} }, 'INVALID_ARGUMENT', 400, 2)
  assert.deepEqual((await f.app.settings.get()).routes, {})

  t.mock.method(f.app.ctx.settings, 'describe', () => [])
  const http = await fetch(`${f.server.url}/api/settings/modelconfig`)
  assert.equal(http.status, 503)
  assert.equal((await http.json()).error.code, 'COMPONENT_MISSING')
  await failure(connection, 'settings_get', {}, 'COMPONENT_MISSING')
  let out = ''
  const exit = await runCli(['--json', 'settings'], { app: f.app,
    stdout: { write(chunk) { out += chunk } }, stderr: { write() {} },
  })
  assert.equal(exit, 3)
  assert.equal(JSON.parse(out).error.code, 'COMPONENT_MISSING')
})

test('native DSH settings CAS races reach HTTP, remote CLI and MCP as conflicts', async t => {
  const f = await fixture(t, { settingsDir: true })
  const connection = await f.connect()
  const original = f.app.ctx.settings.mutate
  await original.call(f.app.ctx.settings, 'ivoraige-model',
    [{ op: 'set', path: ['timeoutMs'], value: 120001 }], 0)
  for (const phase of ['routes', 'selected']) for (const entry of ['http', 'cli', 'mcp']) {
    const before = await f.app.settings.get()
    const input = {
      provider: `cas-${phase}-${entry}`, model: 'science', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512,
      routesRevision: before.revisions.routes, selectedRevision: before.revisions.selected,
    }
    let raced = false
    const mutation = t.mock.method(f.app.ctx.settings, 'mutate', async function (namespace, ...args) {
      if (namespace === (phase === 'routes' ? 'llm-pi-ai' : 'ivoraige-model') && !raced) {
        raced = true
        if (phase === 'routes') {
          await original.call(this, namespace,
            [{ op: 'set', path: ['providers', `racer-${entry}`], value: {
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
    let error
    if (entry === 'http') {
      const response = await fetch(`${f.server.url}/api/settings/modelconfig`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
      })
      assert.equal(response.status, 409)
      error = (await response.json()).error
    } else if (entry === 'cli') {
      let output = ''
      const exit = await runCli(['--json', 'settings', '--set', JSON.stringify(input)], { app: f.app,
        stdout: { write(chunk) { output += chunk } }, stderr: { write() {} },
      })
      assert.equal(exit, 3)
      error = JSON.parse(output).error
    } else {
      error = await failure(connection, 'settings_update', input, 'CONFLICT')
    }
    mutation.mock.restore()
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.details.expected, before.revisions[phase])
    assert.equal(error.details.actual, before.revisions[phase] + 1)
    const after = await f.app.settings.get()
    assert.equal(after.revisions.routes, before.revisions.routes + 1)
    assert.equal(after.revisions.selected, before.revisions.selected + (phase === 'selected' ? 1 : 0))
    if (phase === 'selected') {
      assert.equal(error.details.partialSave.persisted, 'routes')
      assert.equal(error.details.partialSave.failed, 'selected')
      assert.equal(error.details.partialSave.revisions.routes, after.revisions.routes)
      assert.ok(after.routes[input.provider])
    } else {
      assert.equal(error.details.partialSave, undefined)
      assert.equal(after.routes[input.provider], undefined)
    }
  }
})

test('API-specific compat reaches HTTP, remote CLI and MCP as input validation', async t => {
  const f = await fixture(t, { settingsDir: true })
  const connection = await f.connect()
  async function send(entry, input, expectedCode) {
    if (entry === 'http') {
      const response = await fetch(`${f.server.url}/api/settings/modelconfig`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
      })
      assert.equal(response.status, expectedCode ? 400 : 200)
      const result = await response.json()
      if (expectedCode) assert.equal(result.error.code, expectedCode)
      return result
    }
    if (entry === 'cli') {
      let output = ''
      const exit = await runCli(['--json', 'settings', '--set', JSON.stringify(input)], { app: f.app,
        stdout: { write(chunk) { output += chunk } }, stderr: { write() {} },
      })
      assert.equal(exit, expectedCode ? 2 : 0)
      const result = JSON.parse(output)
      if (expectedCode) assert.equal(result.error.code, expectedCode)
      return result
    }
    if (expectedCode) return failure(connection, 'settings_update', input, expectedCode)
    return call(connection, 'settings_update', input)
  }
  for (const entry of ['http', 'cli', 'mcp']) {
    const provider = `compat-${entry}`
    const custom = { provider, model: 'science', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512 }
    const before = await f.app.settings.get()
    await send(entry, { ...custom, compat: { supportsStrictTools: true } }, 'INVALID_ARGUMENT')
    assert.deepEqual((await f.app.settings.get()).revisions, before.revisions)
    assert.equal((await f.app.settings.get()).routes[provider], undefined)

    await send(entry, { ...custom, compat: { supportsStrictMode: true } })
    const saved = await f.app.settings.get()
    assert.equal(saved.routes[provider].compat.supportsStrictMode, true)
    await send(entry, { provider, model: 'science', compat: { supportsStrictTools: true } }, 'INVALID_ARGUMENT')
    assert.deepEqual((await f.app.settings.get()).revisions, saved.revisions)

    const catalogBefore = await f.app.settings.get()
    await send(entry, { provider: 'deepseek', model: 'deepseek-flash',
      compat: { supportsStrictTools: true } }, 'INVALID_ARGUMENT')
    assert.deepEqual((await f.app.settings.get()).revisions, catalogBefore.revisions)

    const anthropic = `anthropic-${entry}`
    await send(entry, { provider: anthropic, model: 'science', api: 'anthropic-messages',
      baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512,
      compat: { supportsStrictTools: true } })
    assert.equal((await f.app.settings.get()).routes[anthropic].compat.supportsStrictTools, true)
  }
})

test('CLI and MCP share editable machine drafts, accepted-only export and frozen current output', async t => {
  const f = await fixture(t)
  const connection = await f.connect()
  const cli = async (...args) => {
    let out = ''
    const exit = await runCli(['--json', ...args], { app: f.app, stdout: { write(chunk) { out += chunk } },
      stderr: { write() {} } })
    assert.equal(exit, 0, out)
    return JSON.parse(out)
  }
  let calls = 0
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    translate({ basis }) { calls++; return { text: '译文 ' + basis.sourceText } }
  }
  await f.app.ctx.plugin(Model)
  const { document: { id: docId } } = await call(connection, 'import', upload('One.\n\nTwo.'))
  const { taskId } = await cli('translate', docId, '--mode', 'careful', '--fill-missing', '--target-lang', targetLang)
  assert.equal((await done(connection, taskId)).fillMissing, true)
  const { items, coverage } = await call(connection, 'units_list', { docId, view: 'current', targetLang })
  assert.equal(coverage.translated, 2)
  assert.equal(items[0].decision.status, 'draft')
  await call(connection, 'unit_update', { unitId: items[0].unit.id, targetLang,
    text: '第一段', baseRevisionId: items[0].decision.revisionId })
  const page = await cli('units', docId, '--view', 'current', '--target-lang', targetLang)
  assert.equal(page.items[0].text, '第一段')
  await failure(connection, 'export', { docId, targetLang, outputs: [{ format: 'md' }] }, 'PRECONDITION_FAILED')
  const { snapshotId } = await cli('export', docId, '--target-lang', targetLang,
    '--content-mode', 'current-translation', '--format', 'md')
  const replay = await call(connection, 'export', { docId, targetLang, contentMode: 'current-translation',
    snapshotId, outputs: [{ format: 'json' }] })
  const rendered = await done(connection, replay.taskId)
  assert.equal(rendered.state, 'succeeded')
  assert.equal(rendered.artifacts[0].snapshotId, snapshotId)
  assert.equal(rendered.stats.llmCalls, 0)
  assert.equal(calls, 2)
})

test('SDK HTTP clients share documents, frozen outputs, and durable tasks', async t => {
  const f = await fixture(t)
  const first = await f.connect()
  assert.deepEqual(first.getServerVersion(), { name: 'ivoraige', version: packageInfo.version })
  const second = await f.connect()
  const listing = await first.listTools()
  const names = listing.tools.map(tool => tool.name)
  const unitTemplate = (await first.listResourceTemplates()).resourceTemplates.find(item => item.name === 'Unit')
  assert.match(unitTemplate.description, /targetLang.*required/)
  for (const name of ['capabilities', 'import', 'units_list', 'unit_update', 'revision_accept',
    'export', 'task_status', 'snapshots_list', 'artifacts_list']) assert.ok(names.includes(`ivoraige_${name}`), name)
  // Known operations stay discoverable so later service mounts need no second
  // tool registry. Absent dependencies must still reject before any mutation.
  for (const [name, input] of [
    ['settings_update', { provider: 'synthetic', model: 'synthetic' }],
    ['credential_set', { ref: 'SYNTHETIC_KEY', value: 'synthetic-no-network' }],
    ['component_install', { id: 'babeldoc' }],
  ]) {
    assert.ok(names.includes(`ivoraige_${name}`), name)
    await failure(first, name, input, 'COMPONENT_MISSING')
  }

  const capabilities = await call(first, 'capabilities')
  for (const id of ['updateSettings', 'setCredential', 'componentInstall'])
    assert.equal(capabilities.operations.find(operation => operation.id === id).available, false, id)
  assert.ok(capabilities.inputFormats.includes('txt'))
  assert.ok(capabilities.outputFormats.includes('md'))
  const imported = await call(first, 'import', upload('A measured result.\n\nA second result.'))
  const docId = imported.document.id
  const documentResource = await first.readResource({ uri: `ivoraige://docs/${docId}` })
  assert.equal(JSON.parse(documentResource.contents[0].text.match(/```json\n([\s\S]*?)\n```/)[1]).document.id, docId)
  assert.equal((await call(second, 'documents_list')).items[0].id, docId)
  const units = (await call(second, 'units_list', { docId, targetLang })).items
  assert.equal(units.length, 2)
  const unitId = units[0].id
  await assert.rejects(first.readResource({ uri: `ivoraige://docs/${docId}/units/${unitId}` }),
    error => error.code === -32602 && /Resource not found/.test(error.message))
  await assert.rejects(first.readResource({ uri: `ivoraige://docs/${docId}/units/${unitId}?targetLang=` }),
    error => error.code === -32602 && /Resource not found/.test(error.message))
  await assert.rejects(first.readResource({ uri: `ivoraige://docs/${docId}/units/${unitId}?targetLang=auto` }),
    error => error.code === -32602 && error.data?.error?.code === 'INVALID_ARGUMENT')
  await assert.rejects(first.readResource({ uri: 'ivoraige://docs/missing-document' }),
    error => /not found/i.test(error.message))
  await assert.rejects(first.readResource({ uri: 'ivoraige://artifacts/missing-artifact' }),
    error => /not found/i.test(error.message))
  const malformed = await first.callTool({ name: 'ivoraige_unit_update', arguments: {
    unitId, targetLang, text: 'Missing required revision lock.',
  } }).catch(error => error)
  assert.ok(malformed instanceof Error || malformed.isError)
  assert.equal((await call(first, 'unit_get', { unitId, targetLang })).draftRevisionId, undefined)
  const edit = await call(first, 'unit_update', { unitId, targetLang, baseRevisionId: null, text: '第一版译文。' })
  await failure(second, 'unit_update', { unitId, targetLang, baseRevisionId: null, text: '过期的修改。' }, 'CONFLICT')
  await call(second, 'revision_accept', { revisionId: edit.revision.id, expectedAcceptedRevisionId: null })
  await failure(first, 'revision_accept', { revisionId: edit.revision.id, expectedAcceptedRevisionId: null }, 'CONFLICT')
  const secondEdit = await call(second, 'unit_update', { unitId: units[1].id, targetLang,
    baseRevisionId: null, text: '第二段译文。' })
  await call(second, 'revision_accept', { revisionId: secondEdit.revision.id, expectedAcceptedRevisionId: null })

  const exported = await call(first, 'export', { docId, targetLang,
    outputs: [{ format: 'md' }, { format: 'json' }] })
  const task = await done(second, exported.taskId)
  assert.equal(task.state, 'succeeded', JSON.stringify(task.error))
  assert.deepEqual(task.artifacts.map(item => item.format), ['md', 'json'])
  assert.ok(task.artifacts.every(item => item.snapshotId === exported.snapshotId))
  const artifacts = await Promise.all(task.artifacts.map(async item => {
    const response = await first.readResource({ uri: `ivoraige://artifacts/${item.id}` })
    return Buffer.from(response.contents[0].blob, 'base64').toString('utf8')
  }))
  assert.match(artifacts[0], /第一版译文/)
  assert.equal(JSON.parse(artifacts[1]).units[0].text, '第一版译文。')

  const newer = await call(second, 'unit_update', { unitId, targetLang,
    baseRevisionId: edit.revision.id, text: '修改后的译文。' })
  await call(second, 'revision_accept', { revisionId: newer.revision.id,
    expectedAcceptedRevisionId: edit.revision.id })
  await f.restart()
  const reopened = await f.connect()
  const replay = await call(reopened, 'export', { docId, targetLang,
    snapshotId: exported.snapshotId, outputs: [{ format: 'md' }, { format: 'json' }] })
  const replayTask = await done(reopened, replay.taskId)
  assert.equal(replayTask.state, 'succeeded', JSON.stringify(replayTask.error))
  assert.equal(replay.snapshotId, exported.snapshotId)
  const replayJson = await reopened.readResource({ uri: `ivoraige://artifacts/${replayTask.artifacts[1].id}` })
  assert.equal(JSON.parse(Buffer.from(replayJson.contents[0].blob, 'base64')).units[0].text, '第一版译文。')
  assert.equal((await call(reopened, 'task_status', { taskId: exported.taskId })).task.state, 'succeeded')
  const taskResource = await reopened.readResource({ uri: `ivoraige://tasks/${exported.taskId}` })
  assert.match(taskResource.contents[0].text, /"state": "succeeded"/)
  assert.ok((await call(reopened, 'snapshots_list', { docId })).items.some(item => item.id === exported.snapshotId))
  await failure(reopened, 'snapshot_delete', { docId, snapshotId: exported.snapshotId }, 'CONFLICT')
})

test('MCP advertises component status but no retired credential tools', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-mcp-components-'))
  let f
  try {
    f = await fixture(t, { settingsDir: join(directory, 'settings'),
      components: { directory: join(directory, 'components') } })
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  // node:test runs after hooks in registration order. The fixture must close
  // its clients, server and profile SQLite lease before this external tree.
  t.after(() => rm(directory, { recursive: true, force: true }))
  const connection = await f.connect()
  const names = (await connection.listTools()).tools.map(tool => tool.name)
  assert.ok(names.includes('ivoraige_component_status'))
  assert.ok(!names.some(name => name.includes('component_credential')))
  assert.equal((await call(connection, 'component_status')).credentialConfigured, false)
})

test('MCP translation uses a local mock model and frozen replay never invokes it', async t => {
  const f = await fixture(t)
  let calls = 0
  class MockModel extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    async translate() {
      calls++
      return { text: '模型译文。', modelId: 'local-test', promptVersion: 'test',
        tokens: { input: null, output: null } }
    }
  }
  await f.app.ctx.plugin(MockModel)
  const connection = await f.connect()
  const { document } = await call(connection, 'import', upload('Translate through MCP.'))
  const translated = await call(connection, 'translate', { docId: document.id, targetLang })
  assert.equal((await done(connection, translated.taskId)).state, 'succeeded')
  assert.equal(calls, 1)
  const output = await call(connection, 'export', { docId: document.id, targetLang,
    outputs: [{ format: 'json' }] })
  assert.equal((await done(connection, output.taskId)).state, 'succeeded')
  const replay = await call(connection, 'export', { docId: document.id, targetLang,
    snapshotId: output.snapshotId, outputs: [{ format: 'md' }] })
  assert.equal((await done(connection, replay.taskId)).state, 'succeeded')
  assert.equal(calls, 1)
})

test('a Cordis plugin adds and removes MCP tools and resources on a live connection', async t => {
  const f = await fixture(t)
  const changes = { tools: 0, resources: 0 }
  const connection = await f.connect({ versionNegotiation: { mode: 'auto' }, listChanged:
    Object.fromEntries(Object.keys(changes).map(kind => [kind, {
      autoRefresh: false, debounceMs: 0, onChanged: error => { assert.ifError(error); changes[kind]++ },
    }])) })
  assert.equal(connection.getServerCapabilities().tools.listChanged, true)
  const waitChanges = async count => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (changes.tools >= count && changes.resources >= count) return
      await new Promise(resolveWait => setTimeout(resolveWait, 20))
    }
    assert.fail(`Missing plugin notifications: ${JSON.stringify(changes)}`)
  }
  const plugin = await f.app.ctx.plugin({
    inject: ['ivoraige.mcp'],
    apply(ctx) {
      const registry = ctx.get('ivoraige.mcp')
      ctx.effect(() => registry.registerTool('test_echo', {
        description: 'Echo a local test value.', inputSchema: z.object({ value: z.string() }),
        invoke: ({ value }) => ({ apiVersion: '2.0', value }),
      }))
      ctx.effect(() => registry.registerResource('Test fixture', {
        template: 'ivoraige://test/{name}', metadata: { mimeType: 'text/plain' },
        read: async (uri, { name }) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: name }] }),
      }))
    },
  })
  try {
    await waitChanges(1)
    assert.ok((await connection.listTools()).tools.some(item => item.name === 'test_echo'))
    assert.equal(body(await connection.callTool({ name: 'test_echo', arguments: { value: 'plugin' } })).value, 'plugin')
    assert.equal((await connection.readResource({ uri: 'ivoraige://test/plugin' })).contents[0].text, 'plugin')
  } finally { await plugin.dispose() }
  await waitChanges(2)
  assert.ok(!(await connection.listTools()).tools.some(item => item.name === 'test_echo'))
  await assert.rejects(connection.readResource({ uri: 'ivoraige://test/plugin' }))
  const legacy = await f.connect()
  assert.equal(legacy.getServerCapabilities().tools.listChanged, false)
  assert.equal(legacy.getServerCapabilities().resources.listChanged, false)
  assert.equal(f.app.mcp.listeners.size, 1, 'requests must not accumulate registry subscriptions')
  await assert.rejects(serve(f.app, { port: Number(new URL(f.server.url).port) }), { code: 'EADDRINUSE' })
  assert.equal(f.app.mcp.listeners.size, 1, 'failed HTTP startup must release its subscription')
  t.after(() => assert.equal(f.app.mcp.listeners.size, 0, 'HTTP shutdown must release registry subscriptions'))
})

test('aborting MCP task long-poll releases its subscriber but keeps the task', async t => {
  const f = await fixture(t)
  const connection = await f.connect()
  const { document } = await call(connection, 'import', upload('Pending export.'))
  const [unit] = (await call(connection, 'units_list', { docId: document.id, targetLang })).items
  const { revision } = await call(connection, 'unit_update', { unitId: unit.id, targetLang,
    baseRevisionId: null, text: '等待中的译文。' })
  await call(connection, 'revision_accept', { revisionId: revision.id,
    expectedAcceptedRevisionId: null })
  const schedule = f.app.tasks.schedule
  const subscribe = f.app.operations.subscribe
  let active = 0
  f.app.tasks.schedule = () => {}
  f.app.operations.subscribe = function (listener) {
    active++
    const unsubscribe = subscribe.call(this, listener)
    return () => { active--; unsubscribe() }
  }
  try {
    const { taskId } = await call(connection, 'export', { docId: document.id, targetLang,
      outputs: [{ format: 'json' }] })
    const controller = new AbortController()
    const waiting = fetch(`${f.server.url}/mcp`, {
      method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/call',
        params: { name: 'ivoraige_task_status', arguments: { taskId, waitSeconds: 10 } } }),
    }).catch(() => undefined)
    for (let attempt = 0; active === 0 && attempt < 50; attempt++)
      await new Promise(resolveWait => setTimeout(resolveWait, 10))
    assert.equal(active, 1)
    controller.abort()
    await waiting
    for (let attempt = 0; active !== 0 && attempt < 50; attempt++)
      await new Promise(resolveWait => setTimeout(resolveWait, 10))
    assert.equal(active, 0)
    assert.equal((await call(connection, 'task_status', { taskId })).task.state, 'queued')
    assert.equal((await call(connection, 'task_cancel', { taskId })).task.state, 'canceled')
  } finally {
    f.app.tasks.schedule = schedule
    f.app.operations.subscribe = subscribe
  }
})

test('MCP reports absent PDF support and controls queued export lifecycle', async t => {
  const f = await fixture(t)
  const connection = await f.connect()
  assert.ok(!(await call(connection, 'capabilities')).inputFormats.includes('pdf'))
  const pendingPdf = await call(connection, 'import', upload('%PDF-1.4\n', 'pdf'))
  const failedPdf = await done(connection, pendingPdf.taskId)
  assert.equal(failedPdf.state, 'failed')
  assert.equal(failedPdf.error.message, 'Unsupported source format')

  const { document } = await call(connection, 'import', upload('Lifecycle source.'))
  const docId = document.id
  const [unit] = (await call(connection, 'units_list', { docId, targetLang })).items
  const { revision } = await call(connection, 'unit_update', { unitId: unit.id, targetLang,
    baseRevisionId: null, text: '任务译文。' })
  await call(connection, 'revision_accept', { revisionId: revision.id,
    expectedAcceptedRevisionId: null })

  const schedule = f.app.tasks.schedule
  f.app.tasks.schedule = () => {}
  try {
    const first = await call(connection, 'export', { docId, targetLang, outputs: [{ format: 'json' }] })
    assert.equal((await call(connection, 'task_status', { taskId: first.taskId })).task.state, 'queued')
    assert.equal((await call(connection, 'task_pause', { taskId: first.taskId })).task.state, 'paused')
    assert.equal((await call(connection, 'task_resume', { taskId: first.taskId })).task.state, 'queued')
    assert.equal((await call(connection, 'task_cancel', { taskId: first.taskId })).task.state, 'canceled')
    const second = await call(connection, 'export', { docId, targetLang, outputs: [{ format: 'md' }] })
    assert.equal((await call(connection, 'task_status', { taskId: first.taskId })).task.state, 'canceled')
    f.app.tasks.schedule = schedule
    schedule.call(f.app.tasks)
    assert.equal((await done(connection, second.taskId)).state, 'succeeded')
    await failure(connection, 'task_resume', { taskId: first.taskId }, 'PRECONDITION_FAILED')
  } finally { f.app.tasks.schedule = schedule }
})

test('HTTP MCP obeys Host and Origin gates and can be disabled', async t => {
  const f = await fixture(t)
  for (const headers of [{ Host: 'evil.example' }, { Origin: 'http://evil.example' }]) {
    const response = await new Promise((resolveResponse, rejectResponse) => {
      const pending = request(`${f.server.url}/mcp`, { method: 'POST',
        headers: { 'content-type': 'application/json', ...headers } }, incoming => {
        const chunks = []
        incoming.on('data', chunk => chunks.push(chunk))
        incoming.on('end', () => resolveResponse({ status: incoming.statusCode,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
      })
      pending.on('error', rejectResponse)
      pending.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }))
    })
    assert.equal(response.status, 403)
    assert.equal(response.body.error.code, 'FORBIDDEN_HOST')
  }
  const disabled = await serve(f.app, { port: 0, mcp: false })
  try {
    const response = await fetch(`${disabled.url}/mcp`, { method: 'POST' })
    assert.equal(response.status, 404)
  } finally { await disabled.close() }
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-without-mcp-'))
  const app = await createApp({ store: join(directory, 'store.sqlite'), mcp: false })
  try {
    assert.equal(app.mcp, undefined)
    assert.throws(() => createMcpHttp(app), error => error instanceof KernelError && error.code === 'COMPONENT_MISSING')
    assert.ok((await app.operations.invoke('capabilities')).inputFormats.includes('txt'))
    const listener = await serve(app, { port: 0, mcp: false })
    try { assert.equal((await fetch(`${listener.url}/mcp`, { method: 'POST' })).status, 404) }
    finally { await listener.close() }
  } finally { await app.dispose(); await rm(directory, { recursive: true, force: true }) }
})

test('owner toggles HTTP MCP independently of the WebUI and continues with a fresh MCP transport', async t => {
  const f = await fixture(t)
  const listener = await serve(f.app, { port: 0, mcp: false })
  t.after(() => listener.close())
  const read = async () => (await (await fetch(listener.url + '/api/entries')).json()).mcp
  const change = async enabled => {
    const response = await fetch(listener.url + '/api/entries/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) })
    assert.equal(response.status, 200)
    return (await response.json()).mcp
  }
  assert.deepEqual(await read(), { available: true, enabled: false, busy: false, address: null })
  for (const value of [true, false, true]) {
    const current = await change(value)
    assert.equal(current.enabled, value)
    assert.equal(current.address, value ? listener.url + '/mcp' : null)
    assert.equal((await fetch(listener.url + '/api/capabilities')).status, 200)
    if (value) {
      const client = new Client({ name: 'entry-toggle', version: '1.0' })
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(current.address)))
        assert.ok((await client.listTools()).tools.length)
      } finally { await client.close() }
    } else assert.equal((await fetch(listener.url + '/mcp', { method: 'POST' })).status, 404)
  }
})

test('CLI stdio requires a resident owner and leaves an absent store untouched', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-mcp-stdio-'))
  const store = join(directory, 'store.sqlite')
  t.after(() => rm(directory, { recursive: true, force: true }))
  let out = '', err = ''
  const code = await runCli(['mcp', '--stdio', '--store', store], {
    stdout: { write: chunk => { out += chunk } }, stderr: { write: chunk => { err += chunk } },
  })
  assert.equal(code, 3)
  assert.equal(out, '', 'stdio stdout must contain protocol messages only')
  assert.match(err, /No host owner|owner/i)
  await assert.rejects(stat(store), { code: 'ENOENT' })
})


test('discovery listener failure does not break registration or disposal', async t => {
  const f = await fixture(t)
  const warnings = []
  t.mock.method(console, 'warn', (...args) => warnings.push(args))
  const changes = []
  const unsubFail = f.app.mcp.subscribe(() => { throw new Error('Disconnected subscriber') })
  const unsubOk = f.app.mcp.subscribe(kind => changes.push(kind))
  try {
    const dispose = f.app.mcp.registerTool('test_listener', { description: 'test' })
    assert.ok(f.app.mcp.tools.has('test_listener'))
    dispose()
    assert.equal(f.app.mcp.tools.has('test_listener'), false)
    assert.deepEqual(changes, ['tools', 'tools'])
    assert.equal(warnings.length, 2)
  } finally { unsubFail(); unsubOk() }
})

test('stdio reports a recoverable stream error and keeps serving until EOF', async t => {
  const f = await fixture(t)
  const stdin = new PassThrough(), stdout = new PassThrough()
  const errors = []
  t.mock.method(console, 'error', (...args) => errors.push(args))
  let output = ''
  stdout.on('data', chunk => { output += chunk.toString() })
  const running = runMcpStdio(f.app, { stdin, stdout })
  try {
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    } }) + '\n')
    for (let i = 0; i < 100 && !output.includes('"id":1'); i++) await new Promise(r => setTimeout(r, 10))
    assert.ok(output.split('\n').filter(Boolean).map(line => JSON.parse(line)).some(message => message.id === 1 && message.result))
    stdin.emit('error', new Error('Recoverable input error'))
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n')
    for (let i = 0; i < 100 && !output.includes('"id":2'); i++) await new Promise(r => setTimeout(r, 10))
    assert.ok(errors.length > 0)
    assert.ok(output.split('\n').filter(Boolean).map(line => JSON.parse(line)).some(message => message.id === 2 && message.result.tools.length))
  } finally { stdin.end(); await running; stdout.destroy() }
})


test('fixture releases server, store and directory after client cleanup fails', async () => {
  let cleanup
  const f = await fixture({ after: callback => { cleanup = callback } })
  const connection = await f.connect()
  const close = connection.close.bind(connection)
  connection.close = async () => { await close(); throw new Error('Injected close failure') }
  await assert.rejects(cleanup, /MCP fixture cleanup failed/)
  await assert.rejects(stat(f.directory), { code: 'ENOENT' })
  await assert.rejects(fetch(f.server.url))
})


test('stdio stops when the SDK closes a broken output transport', async t => {
  const f = await fixture(t)
  const stdin = new PassThrough(), stdout = new PassThrough()
  t.mock.method(console, 'error', () => {})
  const running = runMcpStdio(f.app, { stdin, stdout })
  let timeout
  try {
    stdout.emit('error', new Error('Broken output'))
    await Promise.race([running, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('stdio did not stop after transport close')), 1000)
    })])
  } finally { clearTimeout(timeout); stdin.end(); await running; stdout.destroy() }
})


test('preview reference is written through the model settings API and cleared through the same kernel operation', async t => {
  const f = await fixture(t, { settingsDir: true })
  const connection = await f.connect()
  const initial = await f.app.settings.update({ provider: 'local', model: 'science', select: false,
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9999/v1', contextWindow: 8192, maxTokens: 512 })
  const reference = { connectionId: 'local', model: 'science' }
  const response = await fetch(f.server.url + '/api/settings/modelconfig/preview', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reference, selectedRevision: initial.revisions.selected }),
  })
  assert.equal(response.status, 200)
  const { settings } = await response.json()
  assert.deepEqual(settings.previewDefault, { ...reference, unavailableReason: null })
  assert.equal(settings.selected, null)
  await failure(connection, 'settings_preview_update', {
    reference: null, selectedRevision: initial.revisions.selected,
  }, 'CONFLICT')
  const { settings: cleared } = await call(connection, 'settings_preview_update', {
    reference: null, selectedRevision: settings.revisions.selected,
  })
  assert.equal(cleared.previewDefault, null)
  assert.equal(cleared.selected, null)
})

test('connection impact and removal retain recorded references and shared credentials', async t => {
  const f = await fixture(t, { settingsDir: true })
  const connection = await f.connect()
  const route = { api: 'openai-completions', baseURL: 'http://127.0.0.1:9999/v1',
    credentialRef: 'SHARED_KEY', contextWindow: 8192, maxTokens: 512 }
  await f.app.settings.setCredential({ ref: 'SHARED_KEY', value: 'local-test-key' })
  let settings = await f.app.settings.update({ ...route, provider: 'local', model: 'common', select: true })
  settings = await f.app.settings.update({ provider: 'local', model: 'another', select: false,
    contextWindow: 8192, maxTokens: 512 })
  settings = await f.app.settings.update({ ...route, provider: 'other', model: 'common', select: false })
  const reference = { connectionId: 'local', model: 'common' }
  settings = await f.app.settings.updatePreview({ reference, selectedRevision: settings.revisions.selected })
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'Evidence.' },
    { sourceId: 'settings:impact', language: 'en' })
  const pending = await f.app.records.createTranslationTask(document.id, { targetLang: 'zh-CN' })
  const history = await f.app.records.updateTask(pending.id, prev => ({ ...prev, state: 'paused',
    promptSelection: { provider: 'local', model: 'common', configurationId: 'recorded-config' } }))

  const response = await fetch(f.server.url + '/api/settings/modelconfig/impact', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ connectionId: 'local' }),
  })
  assert.equal(response.status, 200)
  const { impact } = await response.json()
  assert.deepEqual(impact.models.toSorted(), ['another', 'common'])
  assert.deepEqual(impact.tasks, [{ id: history.id, model: 'common', state: 'paused' }])
  assert.equal(impact.taskReferencesAvailable, true)
  assert.deepEqual(impact.blockers, ['formal-default'])
  assert.doesNotMatch(JSON.stringify(impact), /local-test-key|Evidence/)
  const remove = (target, view = impact) => ({ ...target, routesRevision: view.revisions.routes,
    selectedRevision: view.revisions.selected })
  await failure(connection, 'settings_model_remove', remove(reference), 'PRECONDITION_FAILED')
  const endpoint = 'http://127.0.0.1:9898/v1'
  await failure(connection, 'settings_connection_update',
    { ...remove({ connectionId: 'local' }), baseURL: endpoint }, 'PRECONDITION_FAILED')
  await failure(connection, 'settings_update',
    { provider: 'local', model: 'common', baseURL: endpoint }, 'PRECONDITION_FAILED')
  assert.equal((await f.app.settings.get()).routes.local.baseURL, route.baseURL)
  const edited = await call(connection, 'settings_connection_update',
    { ...remove({ connectionId: 'local' }), baseURL: endpoint, allowCredentialDestinationChange: true })
  assert.equal(edited.settings.routes.local.baseURL, endpoint)
  assert.deepEqual(edited.settings.routes.local.models.map(item => item.id).toSorted(), ['another', 'common'])
  assert.equal(edited.settings.routes.other.baseURL, route.baseURL)
  assert.equal(edited.settings.selected.provider, 'local')
  assert.equal(edited.settings.previewDefault.connectionId, 'local')
  assert.deepEqual(f.app.records.getTask(history.id), history)
  const clear = await call(connection, 'settings_model_clear_selection',
    { selectedRevision: edited.settings.revisions.selected })
  assert.equal(clear.settings.selected, null)
  assert.equal(clear.settings.previewDefault.connectionId, 'local')
  await failure(connection, 'settings_model_remove', remove(reference), 'CONFLICT')
  // The retained legacy metadata doesn't have to be cleared to remove the
  // model. It is no longer a source of live preview routing or a deletion pin.
  const { impact: afterClear } = await call(connection, 'settings_model_impact', reference)
  assert.deepEqual(afterClear.blockers, [])
  const { settings: oneRemoved } = await call(connection, 'settings_model_remove', remove(reference, afterClear))
  assert.deepEqual(oneRemoved.routes.local.models.map(item => item.id), ['another'])
  assert.deepEqual(oneRemoved.previewDefault, { ...reference, unavailableReason: 'model-missing' })
  assert.ok(oneRemoved.savedModels.some(row => row.provider === 'other' && row.model === 'common'))
  assert.equal(oneRemoved.credentials.local.configured, true)
  assert.deepEqual(f.app.records.getTask(history.id), history)
  const { impact: lastModel } = await call(connection, 'settings_model_impact', { connectionId: 'local', model: 'another' })
  assert.deepEqual(lastModel.blockers, ['last-declared-model'])
  const { impact: whole } = await call(connection, 'settings_model_impact', { connectionId: 'local' })
  const { settings: removed } = await call(connection, 'settings_model_remove', remove({ connectionId: 'local' }, whole))
  assert.equal(Object.hasOwn(removed.routes, 'local'), false)
  assert.equal(removed.savedModels.some(row => row.provider === 'local'), false)
  assert.equal(removed.credentials.other.configured, true)
  assert.deepEqual(f.app.records.getTask(history.id), history)
  assert.equal(f.app.records.getTask(history.id).stats.llmCalls, 0)
})
