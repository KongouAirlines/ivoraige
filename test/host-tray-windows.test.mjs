import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { startHost, createApp } from '../src/app.mjs'
import { hostRegistryDirectory } from '../src/host-domain.mjs'
import { serve } from '../src/http.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const run = promisify(execFile)
const windows = { skip: process.platform !== 'win32', timeout: 60_000 }
const executable = resolve(import.meta.dirname, '../dist/tray/ivoraige-tray.exe')
const monitor = resolve(import.meta.dirname, '../dist/test/windows-tray-probe.exe')
const hashed = value => createHash('sha256').update(value).digest('hex').slice(0, 24)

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
