import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { promisify } from 'node:util'
import { createApp, startHost } from '../src/app.mjs'
import { observeHost } from '../src/host-client.mjs'
import { withHostMaintenance } from '../src/host-maintenance.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const root = resolve(import.meta.dirname, '..')
const execute = promisify(execFile)
const command = args => execute(process.execPath, args, {
  cwd: root, windowsHide: true, timeout: 20_000, killSignal: 'SIGKILL',
})

async function cliImport(target, input, expectedCode = 0) {
  const result = await command(['src/cli.mjs', '--store', target.store, '--registry-root', target.registryRoot,
    '--json', 'import', '--path', input, '--source-lang', 'en']).then(
    output => ({ ...output, code: 0 }),
    error => {
      if (typeof error.code !== 'number' || error.signal || error.killed) throw error
      return error
    })
  assert.equal(result.code, expectedCode, result.stderr)
  const payload = JSON.parse(result.stdout)
  assert.equal(payload.apiVersion, '2.0')
  return payload
}

// Each probe runs against the actual store in a second process. A successful
// claim is always reported after cleanup, never inferred from a timeout.
const probeSource = String.raw`
  import { KernelError } from './src/errors.mjs'
  const [operation, raw] = process.argv.slice(1)
  const target = JSON.parse(raw)
  let result
  try {
    if (operation === 'lease') {
      const { acquireStoreLock } = await import('./src/store-lock.mjs')
      const lease = await acquireStoreLock(target.store)
      lease.release()
    } else if (operation === 'start') {
      const { startHost } = await import('./src/app.mjs')
      const owner = await startHost(target)
      await owner.dispose()
    } else throw new Error('Unknown maintenance probe operation')
    result = { acquired: true }
  } catch (error) {
    if (!(error instanceof KernelError)) throw error
    result = { acquired: false, code: error.code }
  }
  process.stdout.write(JSON.stringify(result))
`

async function probe(operation, target) {
  const { stdout } = await command(['--input-type=module', '--eval', probeSource,
    '--', operation, JSON.stringify(target)])
  return JSON.parse(stdout)
}

function commitMarker(store) {
  const db = new DatabaseSync(store)
  try {
    db.exec('BEGIN IMMEDIATE')
    db.exec('CREATE TABLE maintenance_fixture (marker TEXT NOT NULL)')
    db.prepare('INSERT INTO maintenance_fixture VALUES (?)').run('committed')
    db.exec('COMMIT')
  } finally { db.close() }
}

function readMarker(store) {
  const db = new DatabaseSync(store, { readOnly: true })
  try { return db.prepare('SELECT marker FROM maintenance_fixture').get().marker }
  finally { db.close() }
}

for (const abortActive of [false, true]) {
  const name = abortActive
    ? 'cancelling after maintenance admission holds ownership through the real commit'
    : 'maintenance excludes only the selected writer until its callback commits'
  test(name, { timeout: 45_000 }, async t => {
    const cleanup = createCleanup(t)
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'iv-maint-'))
    cleanup(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }))
    const registryRoot = join(directory, 'registry')
    const domain = name => {
      const data = join(directory, name)
      return { store: join(data, 'store.sqlite'), registryRoot, settingsDir: join(data, 'settings'),
        components: { directory: join(data, 'components') } }
    }
    const target = domain('selected')
    const other = domain('other')
    await mkdir(join(directory, 'selected'))
    const input = join(directory, 'source.txt')
    await writeFile(input, 'A synthetic maintenance probe.\n')

    const seed = await createApp(target)
    const domainRef = seed.dataDomainRef
    await seed.dispose()
    assert.deepEqual(await observeHost(target), { status: 'absent' })

    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const controller = new AbortController()
    const channel = join(directory, 'channel.sqlite')
    const result = { marker: 'committed' }
    let settled = false
    const maintenance = withHostMaintenance({ store: target.store, registryRoot, signal: controller.signal }, async () => {
      entered.resolve()
      await release.promise
      // Leave SQLite idle while the gate is shut. Contending processes must
      // be blocked by the host lease, not a transaction started by the test.
      commitMarker(channel)
      return result
    })
    const settlement = maintenance.finally(() => { settled = true })
    cleanup(async () => {
      release.resolve()
      await settlement.catch(() => {})
    })
    await Promise.race([entered.promise, settlement.then(() => assert.fail('Maintenance settled before entering its callback'))])
    if (abortActive) controller.abort()

    const attempts = await Promise.allSettled([
      cliImport(target, input, 3),
      probe('start', target),
      probe('lease', target),
      cliImport(other, input),
    ])
    const [blockedCli, blockedStart, lease, independent] = attempts.map(outcome => {
      if (outcome.status === 'rejected') throw outcome.reason
      return outcome.value
    })
    assert.equal(blockedCli.error.code, 'CONFLICT')
    assert.deepEqual(blockedStart, { acquired: false, code: 'CONFLICT' })
    assert.deepEqual(lease, { acquired: false, code: 'CONFLICT' })
    assert.ok(independent.document.id, 'Another data directory can still accept a write')
    assert.equal(settled, false, 'Maintenance must await the callback even after cancellation')

    release.resolve()
    assert.equal(await settlement, result)
    assert.equal(readMarker(channel), result.marker)
    assert.deepEqual(await probe('lease', target), { acquired: true })
    const resident = await startHost(target)
    cleanup(() => resident.dispose())
    assert.equal(resident.reused, false)
    assert.equal(resident.dataDomainRef, domainRef)
    assert.deepEqual(resident.records.listDocuments(), [])
    const imported = await cliImport(target, input)
    assert.deepEqual(resident.records.listDocuments().map(document => document.id), [imported.document.id])
    assert.deepEqual(await observeHost(target), { status: 'ready', generation: resident.generation })
  })
}
