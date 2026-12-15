import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { renameSync } from 'node:fs'
import { KernelError } from '../src/errors.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createApp, startHost } from '../src/app.mjs'
import { observeHostSummary } from '../src/host-client.mjs'
import { hostRegistryDirectory, readHostCandidate } from '../src/host-domain.mjs'
import { createPrivateFile, ensurePrivateDirectory } from '../src/host-permissions.mjs'
import { exchangeHostFrame, HOST_INTERFACE_MINOR, HOST_INTERFACE_VERSION } from '../src/host-transport.mjs'
import { serve } from '../src/http.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const root = resolve(import.meta.dirname, '..')
const execute = promisify(execFile)
const guard = './test/fixtures/host-observation-guard.mjs'

async function fixture(t) {
  const cleanup = createCleanup(t)
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'iv-summary-'))
  const store = join(directory, 'data', 'store.sqlite')
  const registryRoot = join(directory, 'registry')
  cleanup(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }))
  const cli = async (action, { code = 0, flags = [] } = {}) => {
    const result = await execute(process.execPath, [
      ...(action === 'summary' ? ['--import', guard] : []),
      'src/cli.mjs', 'host', action, ...flags, '--store', store, '--registry-root', registryRoot, '--json',
    ], { cwd: root, windowsHide: true, timeout: 15_000 }).then(
      output => ({ ...output, code: 0 }),
      error => {
        if (typeof error.code !== 'number' || error.killed) throw error
        return error
      })
    assert.equal(result.code, code, 'Host ' + action + ': ' + result.stderr)
    assert.equal(result.stderr, '')
    return JSON.parse(result.stdout)
  }
  const start = async (create = startHost, options) => {
    await mkdir(dirname(store), { recursive: true })
    const app = await create({ store, registryRoot, ...options })
    cleanup(() => app.dispose())
    return app
  }
  return { directory, store, registryRoot, cli, start }
}

const response = observation => ({ apiVersion: '2.0', observation })
const ready = (app, { mcp = null, running = 0, queued = 0 } = {}) =>
  ({ status: 'ready', generation: app.generation, mcp, running, queued, ownerPid: process.pid })

test('real CLI summary identifies an absent or temporary owner without opening the store', { timeout: 30_000 }, async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.cli('summary'), response({ status: 'absent' }))
  assert.deepEqual(await readdir(f.directory), [])
  await mkdir(dirname(f.store))
  assert.deepEqual(await f.cli('summary'), response({ status: 'absent' }))
  assert.deepEqual(await readdir(dirname(f.store)), [])
  assert.deepEqual(await readdir(f.directory), ['data'])

  await f.start(createApp)
  assert.deepEqual(await f.cli('summary'), response({ status: 'temporary' }))
})

test('summary checks a writing intent even after its data directory disappeared', async t => {
  const f = await fixture(t)
  const dir = hostRegistryDirectory(f.registryRoot)
  await mkdir(f.registryRoot)
  await ensurePrivateDirectory(dir)
  const digest = createHash('sha256').update(f.store).digest('hex')
  const journal = join(dir, 'domain-intent-' + digest + '.json')
  const record = { canonicalStore: f.store, fileIdentity: { platform: process.platform, dev: '1', ino: '2' },
    domainId: randomUUID(), registrationId: randomUUID(), ownerConfigBinding: '0'.repeat(64), status: 'completed' }
  const writing = JSON.stringify({ version: 3, mode: 'initialize', transactionId: randomUUID(), phase: 'writing',
    record, source: null, targetBefore: null })
  await createPrivateFile(journal, writing)
  await assert.rejects(readHostCandidate(f), { code: 'CONFLICT' })
  assert.deepEqual(await f.cli('summary', { code: 3 }), response({ status: 'unknown' }))
  assert.equal(await readHostCandidate({ store: join(f.directory, 'other', 'store.sqlite'),
    registryRoot: f.registryRoot }), null)
  assert.deepEqual(await readdir(f.directory), ['registry'])
  assert.equal(await readFile(journal, 'utf8'), writing)
})

async function pair(app, origin) {
  const { credential } = app.host.browserBootstrap()
  const session = await fetch(origin + '/api/host/session', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }), signal: AbortSignal.timeout(5000),
  })
  assert.equal(session.status, 200)
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const { csrfToken } = await session.json()
  return async enabled => {
    const result = await fetch(origin + '/api/entries/mcp', {
      method: 'POST', headers: { Origin: origin, Cookie: cookie, 'X-Ivoraige-CSRF': csrfToken,
        'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }), signal: AbortSignal.timeout(5000),
    })
    assert.equal(result.status, 200)
    return (await result.json()).mcp
  }
}

test('real CLI summary exposes only committed task counts and projected HTTP MCP state', { timeout: 30_000 }, async t => {
  const f = await fixture(t)
  const app = await f.start(startHost, { settingsDir: join(f.directory, 'private-settings') })
  assert.deepEqual(await f.cli('summary'), response(ready(app)))

  const { document } = await app.records.importDocument(
    { format: 'txt', content: 'Private summary fixture text.', title: 'Private summary fixture document' },
    { sourceId: 'summary-private-source', language: 'en' })
  const task = await app.records.createTranslationTask(document.id, { targetLang: 'zh' })
  await app.records.updateTask(task.id, row => ({ ...row, state: 'running' }))
  await app.records.createImportTask('Private summary fixture import')
  const credentialRef = 'IVORAIGE_SUMMARY_TEST_KEY'
  await app.settings.update({ provider: 'summary-test', model: 'private-summary-model',
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', credentialRef,
    contextWindow: 8192, maxTokens: 512 })
  await app.settings.setCredential({ ref: credentialRef, value: 'private-summary-test-value' })
  assert.deepEqual(await f.cli('summary'), response(ready(app, { running: 1, queued: 1 })))

  const { url } = await serve(app, { port: 0 })
  const mcpOff = { available: true, enabled: false, busy: false }
  const mcpOn = { ...mcpOff, enabled: true }
  assert.deepEqual(await f.cli('summary'), response(ready(app, { mcp: mcpOff, running: 1, queued: 1 })))
  const setMcp = await pair(app, url)
  assert.deepEqual(await setMcp(true), { ...mcpOn, address: url + '/mcp' })
  assert.deepEqual(await f.cli('summary'), response(ready(app, { mcp: mcpOn, running: 1, queued: 1 })))
  assert.deepEqual(await setMcp(false), { ...mcpOff, address: null })
  assert.deepEqual(await f.cli('summary'), response(ready(app, { mcp: mcpOff, running: 1, queued: 1 })))

  const drained = await f.cli('drain', { flags: ['--expected-generation', app.generation] })
  assert.equal(drained.accepted, true)
  assert.deepEqual(await f.cli('summary'), response({ ...ready(app), status: 'draining', running: null, queued: null }))
})

test('summary rejects a previous generation and a different registration on the real owner transport',
  { timeout: 30_000 }, async t => {
    const f = await fixture(t)
    const previous = await f.start()
    await previous.dispose()
    const app = await f.start()
    assert.notEqual(app.generation, previous.generation)
    assert.equal(app.dataDomainRef, previous.dataDomainRef)
    const { directory, record } = await readHostCandidate(f)
    const entries = await readdir(directory)
    const endpoints = entries.filter(name => /^host-[a-f0-9]{24}\.json$/.test(name))
    assert.equal(endpoints.length, 1)
    const endpoint = JSON.parse(await readFile(join(directory, endpoints[0]), 'utf8'))
    let capability
    if (process.platform === 'win32') {
      const capabilities = entries.filter(name => /^host-[a-f0-9]{24}-[a-f0-9]{24}\.cap$/.test(name))
      assert.equal(capabilities.length, 1)
      capability = (await readFile(join(directory, capabilities[0]), 'utf8')).trim()
    }
    const request = (expectedGeneration, registrationId) => exchangeHostFrame(endpoint.address, {
      interfaceVersion: HOST_INTERFACE_VERSION, minor: HOST_INTERFACE_MINOR,
      requestId: randomUUID(), action: 'summary', expectedGeneration,
      params: { dataDomainRef: record.domainId, registrationId }, ...(capability ? { capability } : {}),
    }, { timeoutMs: 5000 })
    const stale = { code: 'CONFLICT', details: { reason: 'stale-generation' } }
    await assert.rejects(request(previous.generation, record.registrationId), stale)
    await assert.rejects(request(app.generation, randomUUID()), stale)
    assert.deepEqual(await f.cli('summary'), response(ready(app)))

    const registry = join(directory, 'domains.json')
    const original = await readFile(registry, 'utf8')
    const changed = JSON.parse(original)
    changed.domains[0].registrationId = randomUUID()
    try {
      await writeFile(registry, JSON.stringify(changed))
      assert.deepEqual(await f.cli('summary', { code: 3 }), response({ status: 'unknown' }))
    } finally { await writeFile(registry, original) }
    assert.deepEqual(await f.cli('summary'), response(ready(app)))
  })

test('cancelling summary during real owner projection does not report absence or stop the owner',
  { timeout: 30_000 }, async t => {
    const f = await fixture(t)
    const app = await f.start()
    const canceled = { code: 'CONFLICT', details: { reason: 'request-cancelled' } }
    await assert.rejects(observeHostSummary({ ...f, signal: AbortSignal.abort() }), canceled)

    const controller = new AbortController()
    const count = app.records.activeTaskCounts.bind(app.records)
    const observe = t.mock.method(app.records, 'activeTaskCounts', () => {
      controller.abort()
      return count()
    })
    try {
      await assert.rejects(observeHostSummary({ ...f, signal: controller.signal }), canceled)
      assert.equal(observe.mock.callCount(), 1)
    } finally { observe.mock.restore() }
    assert.deepEqual(await f.cli('summary'), response(ready(app)))
  })

test('a resident that rejects summary or retires in flight is unverifiable, not absent',
  { timeout: 30_000 }, async t => {
    const f = await fixture(t)
    const app = await f.start()
    const { directory } = await readHostCandidate(f)
    const publication = join(directory, (await readdir(directory)).find(name => /^host-[a-f0-9]{24}\.json$/.test(name)))
    const retired = publication + '.retired'
    let moved = false
    for (const reason of ['invalid-request', 'owner-absent', 'request-cancelled', 'retired']) {
      const count = t.mock.method(app.records, 'activeTaskCounts', () => {
        if (reason === 'retired') {
          renameSync(publication, retired)
          moved = true
          return { running: 0, queued: 0 }
        }
        // An older owner rejects the unknown action at the protocol boundary.
        throw new KernelError('INVALID_ARGUMENT', reason, { reason })
      })
      try {
        assert.deepEqual(await f.cli('summary', { code: 3 }), response({ status: 'unknown' }))
        assert.equal(count.mock.callCount(), 1)
      } finally {
        count.mock.restore()
        if (moved) renameSync(retired, publication)
      }
    }
    await assert.rejects(observeHostSummary({ ...f, timeoutMs: 0 }), { code: 'INVALID_ARGUMENT' })
    assert.deepEqual(await f.cli('summary'), response(ready(app)))
    await app.dispose()
    assert.deepEqual(await f.cli('summary'), response({ status: 'absent' }))
  })
