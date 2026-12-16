import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { startHost, createApp } from '../src/app.mjs'
import { observeHostSummary } from '../src/host-client.mjs'
import { shellKey } from '../src/host-notification.mjs'
import { createPrivateFile, ensurePrivateDirectory } from '../src/host-permissions.mjs'
import { windowsNative } from '../src/windows-native.mjs'
import { acquireStoreLock, canonicalStorePath } from '../src/store-lock.mjs'
import { createHostTransport } from '../src/host-transport.mjs'
import { hostRegistryDirectory, readHostCandidate } from '../src/host-domain.mjs'
import { serve } from '../src/http.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const run = promisify(execFile)
const windows = { skip: process.platform !== 'win32', timeout: 60_000 }
const executable = resolve(import.meta.dirname, '../dist/tray/ivoraige-tray.exe')
const monitor = resolve(import.meta.dirname, '../dist/test/windows-tray-probe.exe')
const digest = value => createHash('sha256').update(value).digest('hex')
const hashed = value => digest(value).slice(0, 24)
const intentName = store => `domain-intent-${digest(store)}.json`
const intentLayout = { version: 3, layout: 'per-store' }

async function fixture(t) {
  const cleanup = createCleanup(t)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'iv-tray-'))
  cleanup(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const data = join(root, '文档 and spaces')
  const registryRoot = join(root, 'registry')
  const directory = hostRegistryDirectory(registryRoot)
  async function query(expected, path = data, registry = registryRoot) {
    const { stdout } = await run(monitor, [executable, path], {
      windowsHide: true, timeout: 15_000,
      env: { ...process.env, PATH: join(process.env.SystemRoot, 'System32'), IVORAIGE_HOST_REGISTRY_ROOT: registry },
    })
    const info = JSON.parse(stdout)
    assert.equal(info.processes, 1)
    assert.ok(info.peakPrivateBytes > 0 && info.elapsedMs > 0)
    assert.equal(info.output, expected)
    return info
  }
  async function start(create = startHost) {
    await mkdir(data, { recursive: true })
    const app = await create({ store: join(data, 'store.sqlite'), registryRoot })
    cleanup(() => app.dispose())
    return app
  }
  return { root, data, registryRoot, directory, start, query }
}

async function assertStatus(f, status, data = f.data, registryRoot = f.registryRoot) {
  assert.deepEqual(await observeHostSummary({ store: join(data, 'store.sqlite'), registryRoot }), { status })
  await f.query(status, data, registryRoot)
}

async function emptyRegistry(f) {
  await mkdir(f.registryRoot)
  await ensurePrivateDirectory(f.directory)
}

async function journalTarget(data) {
  await mkdir(data)
  const store = join(data, 'store.sqlite')
  await writeFile(store, '', { flag: 'wx' })
  const canonicalStore = await canonicalStorePath(store)
  const info = await stat(canonicalStore, { bigint: true })
  return { canonicalStore, fileIdentity: {
    platform: process.platform, dev: String(info.dev), ino: String(info.ino),
    ...(info.birthtimeNs > 0n ? { birthtimeNs: String(info.birthtimeNs) } : {}),
  } }
}

function registration(canonicalStore, fileIdentity) {
  return { canonicalStore, fileIdentity, domainId: randomUUID(), registrationId: randomUUID(),
    ownerConfigBinding: '0'.repeat(64), status: 'completed' }
}

test('the native tray can check a fresh or temporary store without a child, database or launcher', windows, async t => {
  const f = await fixture(t)
  const info = await f.query('absent')
  t.diagnostic(JSON.stringify({ coldAbsent: info }))
  assert.deepEqual(await readdir(f.root), [])
  await mkdir(f.data)
  await f.query('absent')
  assert.deepEqual(await readdir(f.data), [])
  await f.query('unknown', f.data, 'relative')
  await f.start(createApp)
  await f.query('temporary')
})

test('the native observer checks prepared and writing journals before registry publication', windows, async t => {
  const f = await fixture(t)
  const other = join(f.root, 'independent-data')
  const { canonicalStore, fileIdentity } = await journalTarget(f.data)
  await mkdir(other)
  await emptyRegistry(f)
  await createPrivateFile(join(f.directory, 'domain-intent.json'), JSON.stringify(intentLayout))
  const journal = join(f.directory, intentName(canonicalStore))
  const pending = { version: 3, mode: 'initialize', transactionId: randomUUID(), phase: 'prepared',
    record: registration(canonicalStore, fileIdentity), source: null, targetBefore: null }
  await createPrivateFile(journal, JSON.stringify(pending))
  await assertStatus(f, 'unknown')
  await assertStatus(f, 'absent', other)
  const writing = JSON.stringify({ ...pending, phase: 'writing' })
  await writeFile(journal, writing)
  await assertStatus(f, 'unknown')
  // An existing parent still identifies the target when no database can be opened.
  await rm(canonicalStore)
  await assertStatus(f, 'unknown')
  await assertStatus(f, 'absent', other)
  assert.deepEqual(await readdir(f.data), [])
  await rm(f.data, { recursive: true })
  await assertStatus(f, 'unknown')
  await assertStatus(f, 'absent', other)
  await assert.rejects(stat(f.data), { code: 'ENOENT' })
  assert.deepEqual(await readdir(other), [])
  assert.equal(await readFile(journal, 'utf8'), writing)
  await assert.rejects(stat(join(f.directory, 'domains.json')), { code: 'ENOENT' })
})

test('a missing database keeps its registered spelling and unfinished intent on a case-insensitive volume', windows, async t => {
  const f = await fixture(t)
  await mkdir(f.data)
  const store = join(f.data, 'STORE.sqlite')
  const selected = join(f.data, 'store.sqlite')
  const owner = await createApp({ store, registryRoot: f.registryRoot })
  await owner.dispose()
  const sameStore = await realpath(selected).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })
  const status = sameStore ? 'unknown' : 'absent'
  const registry = join(f.directory, 'domains.json')
  const record = JSON.parse(await readFile(registry, 'utf8')).domains[0]
  await rm(store)
  await assertStatus(f, status)
  await rm(registry)
  await createPrivateFile(join(f.directory, intentName(record.canonicalStore)), JSON.stringify({
    version: 3, mode: 'initialize', phase: 'writing', transactionId: randomUUID(),
    record, source: null, targetBefore: null,
  }))
  await assertStatus(f, status)
  await assert.rejects(stat(selected), { code: 'ENOENT' })
})

test('the native observer checks migration journals before reporting a temporary owner', windows, async t => {
  const f = await fixture(t)
  await f.start(createApp)
  await assertStatus(f, 'temporary')
  const { record: source } = await readHostCandidate({ store: join(f.data, 'store.sqlite'), registryRoot: f.registryRoot })
  const target = join(f.root, 'migration-target')
  const targetRecord = { ...source, ...await journalTarget(target) }
  const other = join(f.root, 'independent-data')
  await mkdir(other)
  const pending = { version: 3, mode: 'migrate', phase: 'writing', transactionId: randomUUID(),
    record: targetRecord, source, targetBefore: null }
  const journal = join(f.directory, intentName(targetRecord.canonicalStore))
  await createPrivateFile(journal, JSON.stringify(pending))
  try {
    await assertStatus(f, 'unknown')
    await assertStatus(f, 'unknown', target)
    await assertStatus(f, 'absent', other)
    const copied = { ...targetRecord, domainId: randomUUID(), registrationId: randomUUID() }
    await writeFile(journal, JSON.stringify({ ...pending, mode: 'copy', record: copied }))
    await assertStatus(f, 'temporary')
    await assertStatus(f, 'unknown', target)
  } finally { await rm(journal) }
  await assertStatus(f, 'temporary')
  await assertStatus(f, 'absent', target)
})

test('the native observer distinguishes legacy journals, corruption and unpublished journal files', windows, async t => {
  const f = await fixture(t)
  const other = join(f.root, 'independent-data')
  await mkdir(f.data)
  await mkdir(other)
  await emptyRegistry(f)
  const canonicalStore = await canonicalStorePath(join(f.data, 'store.sqlite'))
  const current = intentName(canonicalStore)
  const legacy = join(f.directory, 'domain-intent.json')
  await createPrivateFile(join(f.directory, `.${current}.${randomUUID()}.tmp`), '{')
  await assertStatus(f, 'absent')
  const pending = { version: 1, mode: 'initialize', transactionId: randomUUID(),
    beforeRevision: digest(JSON.stringify({ schemaVersion: 1, domains: [] })),
    record: registration(canonicalStore, null), source: null }
  await createPrivateFile(legacy, JSON.stringify(pending))
  await assertStatus(f, 'unknown')
  await assertStatus(f, 'absent', other)
  await writeFile(legacy, '{')
  await assertStatus(f, 'unknown', other)
  await writeFile(legacy, JSON.stringify(intentLayout))
  await assertStatus(f, 'absent')
  await createPrivateFile(join(f.directory, current), JSON.stringify({ ...pending, phase: 'writing', version: 3 }))
  await assertStatus(f, 'unknown', other)
  await assertStatus(f, 'absent', other, join(f.root, 'independent-registry'))
  assert.deepEqual(await readdir(f.data), [])
  assert.deepEqual(await readdir(other), [])
})

test('the shipped tray authenticates one narrow summary, separates directories and rediscovers after exit', windows, async t => {
  const f = await fixture(t)
  const app = await f.start()
  const generation = app.generation
  const ready = flags => 'ready ' + generation + ' ' + flags + ' ' + process.pid
  const info = await f.query(ready('-1 0 0'))
  t.diagnostic(JSON.stringify({ coldResidentMs: info.elapsedMs, peakPrivateBytes: info.peakPrivateBytes, processes: info.processes }))
  const other = await fixture(t)
  await other.query('absent', other.data, f.registryRoot)
  await f.query('absent', f.data, other.registryRoot)
  await serve(app, { port: 0, mcp: true })
  await app.records.createImportTask('Private title must never reach the tray')
  await f.query(ready('1 0 1'))
  const accepted = app.host.control.drain({ expectedGeneration: generation, budgetMs: 15_000 })
  assert.equal(accepted.accepted, true)
  await f.query('draining ' + generation)
  await app.dispose()
  await f.query('absent')
  const next = await f.start()
  assert.notEqual(next.generation, generation)
  const { running, queued } = next.records.activeTaskCounts()
  await f.query(['ready', next.generation, -1, running, queued, process.pid].join(' '))
})

test('the native observer rejects stale, inaccessible or inconsistent publications without starting a host', windows, async t => {
  const f = await fixture(t)
  const app = await f.start()
  const registry = join(f.directory, 'domains.json')
  const record = join(f.directory, 'host-' + hashed(app.dataDomainRef) + '.json')
  const capability = join(f.directory, 'host-' + hashed(app.dataDomainRef) + '-' + hashed(app.generation) + '.cap')
  const expected = ['ready', app.generation, -1, 0, 0, process.pid].join(' ')
  for (const [path, change] of [
    [registry, () => 'not json'],
    [registry, value => { const json = JSON.parse(value); json.domains[0].registrationId = randomUUID(); return JSON.stringify(json) }],
    [registry, value => { const json = JSON.parse(value); json.domains[0].fileIdentity.ino = '0'; return JSON.stringify(json) }],
    [record, value => JSON.stringify({ ...JSON.parse(value), generation: randomUUID() })],
    [record, value => JSON.stringify({ ...JSON.parse(value), address: 'not a local pipe' })],
    [record, () => ' '.repeat(4097)],
    [capability, () => 'x'.repeat(43)],
  ]) {
    const original = await readFile(path, 'utf8')
    try { await writeFile(path, change(original)); await f.query('unknown') }
    finally { await writeFile(path, original) }
  }
  await f.query(expected)
})

test('Windows task and owner notifications only wake the matching session for a fresh authenticated read',
  windows, async t => {
    const f = await fixture(t)
    const key = shellKey(f.data)
    const native = windowsNative()
    assert.equal(native.signalTray(key), false, 'no event is created by the notifier')
    assert.throws(() => native.signalTray('not-a-key'))
    async function change(action) {
      const child = spawn(monitor, ['--wait-hint', key], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const exited = once(child, 'exit')
      try {
        const ready = await Promise.race([once(child.stdout, 'data').then(([bytes]) => bytes.toString().trim()),
          exited.then(([code]) => { throw new Error('Tray hint monitor exited early: ' + code) })])
        assert.equal(ready, 'ready')
        assert.equal(native.signalTray(shellKey(f.root)), false)
        const answer = await action()
        assert.deepEqual(await exited, [0, null])
        return answer
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill()
        await exited
      }
    }
    await mkdir(f.data)
    const app = await change(() => f.start())
    await change(() => serve(app, { port: 0 }))
    await change(() => app.records.createImportTask('This task title is private'))
    await f.query(['ready', app.generation, 0, 0, 1, process.pid].join(' '))
    await change(() => app.dispose())
    await f.query('absent')
    const temporary = await change(() => f.start(createApp))
    await f.query('temporary')
    await change(() => temporary.dispose())
    await f.query('absent')
  })

test('the native worker expires a silent summary and drops a late answer after publication changes', windows, async t => {
  const f = await fixture(t)
  const initial = await f.start()
  await initial.dispose()
  const store = join(f.data, 'store.sqlite')
  const { record } = await readHostCandidate({ store, registryRoot: f.registryRoot })
  const lease = await acquireStoreLock(store)
  const dataDomainRef = record.domainId, generation = randomUUID()
  let hold, entered
  const transport = createHostTransport({
    directory: f.directory, dataDomainRef, generation, lifetime: 'resident', registrationId: record.registrationId,
    getState: () => ({ generation, dataDomainRef, lifetime: 'resident', storeOwnership: 'held',
      state: 'ready', acceptingBusiness: true }),
    handleControl: () => assert.fail('The observer must not send a control command'),
    async getSummary() {
      entered.resolve()
      await hold.promise
      return { mcp: null, running: 1, queued: 0 }
    },
  })
  try {
    await transport.start()
    const file = join(f.directory, 'host-' + hashed(dataDomainRef) + '.json')
    const original = await readFile(file, 'utf8')
    for (const action of ['replace', 'timeout']) {
      hold = Promise.withResolvers()
      entered = Promise.withResolvers()
      const pending = f.query('unknown')
      try {
        await Promise.race([entered.promise, pending.then(() => assert.fail('Owner did not receive the query'))])
        if (action === 'replace') {
          await writeFile(file, JSON.stringify({ ...JSON.parse(original), generation: randomUUID() }))
          hold.resolve()
        }
        await pending
      } finally {
        hold.resolve()
        await writeFile(file, original)
      }
    }
    await f.query(['ready', generation, -1, 1, 0, process.pid].join(' '))
    await assert.rejects(acquireStoreLock(store), { code: 'CONFLICT' })
  } finally {
    hold?.resolve()
    try { await transport.cleanupDiscovery() }
    finally { await transport.close(); lease.release() }
  }
})
