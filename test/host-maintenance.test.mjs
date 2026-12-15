import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createApp, startHost } from '../src/app.mjs'
import { observeHost } from '../src/host-client.mjs'
import { hostRegistryDirectory } from '../src/host-domain.mjs'
import { prepareHostMaintenance, withHostMaintenance } from '../src/host-maintenance.mjs'
import { createPrivateFile } from '../src/host-permissions.mjs'
import { acquireStoreLock } from '../src/store-lock.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const deny = () => assert.fail('An unverified store must not run the commit')
const reason = reason => ({ details: { reason } })

async function fixture(t) {
  const cleanup = createCleanup(t)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'iv-guard-'))
  cleanup(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const data = join(root, 'data')
  await mkdir(data)
  const options = { store: join(data, 'store.sqlite'), registryRoot: join(root, 'registry') }
  const start = async (create = startHost, location = options) => {
    const app = await create(location)
    cleanup(() => app.dispose())
    return app
  }
  return { root, data, options, start, directory: hostRegistryDirectory(options.registryRoot) }
}

test('maintenance selection does not create a store or registry, and cancelled preparation never opens a lease', async t => {
  const { root, data, options } = await fixture(t)
  const cancelled = reason('request-cancelled')
  await assert.rejects(prepareHostMaintenance({ ...options, signal: AbortSignal.abort() }), cancelled)
  for (const extra of [{ signal: {} }, { timeoutMs: 0 }, { timeoutMs: 1.1 }, { store: '' }, { registryRoot: 'relative' }])
    await assert.rejects(prepareHostMaintenance({ ...options, ...extra }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(withHostMaintenance(options, null), { code: 'INVALID_ARGUMENT' })
  const controller = new AbortController()
  const apply = await prepareHostMaintenance({ ...options, signal: controller.signal })
  controller.abort()
  await assert.rejects(apply(deny), cancelled)
  await assert.rejects(apply(deny), reason('maintenance-already-attempted'))
  assert.deepEqual(await readdir(root), ['data'])
  assert.deepEqual(await readdir(data), [])

  const commit = await prepareHostMaintenance(options)
  assert.deepEqual(await readdir(data), [])
  const returned = await commit(async () => {
    await assert.rejects(acquireStoreLock(options.store), { code: 'CONFLICT' })
    await assert.rejects(commit(deny), reason('maintenance-already-attempted'))
    return 42
  })
  assert.equal(returned, 42)
  assert.deepEqual(await readdir(data), ['store.sqlite.owner.sqlite'])
  assert.deepEqual(await readdir(root), ['data'])
})

test('selection cannot be redirected or reused after a fresh store gains a registration', async t => {
  const { root, data, options, start } = await fixture(t)
  const selected = await prepareHostMaintenance(options)
  await rename(data, join(root, 'original'))
  await mkdir(data)
  await assert.rejects(selected(deny), reason('maintenance-selection-changed'))
  assert.deepEqual(await readdir(data), [])
  const prepared = await prepareHostMaintenance(options)
  const owner = await start()
  await owner.dispose()
  await assert.rejects(prepared(deny), reason('maintenance-selection-changed'))
  assert.equal(await withHostMaintenance(options, () => 'new-selection'), 'new-selection')
})

test('maintenance refuses a live, unpublished or stale owner and never uses summary absence as a lease', async t => {
  const { options, directory, start } = await fixture(t)
  for (const create of [startHost, createApp]) {
    const commit = await prepareHostMaintenance(options)
    const owner = await start(create)
    await assert.rejects(commit(deny), { code: 'CONFLICT' })
    await assert.rejects(withHostMaintenance(options, deny), reason('maintenance-owner-published'))
    const name = (await readdir(directory)).find(name => /^host-[0-9a-f]{24}\.json$/.test(name))
    const file = join(directory, name)
    const publication = await readFile(file, 'utf8')
    await rename(file, file + '.retired')
    try {
      assert.deepEqual(await observeHost(options), { status: 'absent' })
      await assert.rejects(withHostMaintenance(options, deny), reason('maintenance-owner-busy'))
    } finally { await rename(file + '.retired', file) }
    await owner.dispose()
    await createPrivateFile(file, publication)
    try {
      await assert.rejects(withHostMaintenance(options, deny), reason('maintenance-owner-published'))
      await writeFile(file, '{')
      await assert.rejects(withHostMaintenance(options, deny), reason('maintenance-owner-published'))
    } finally { await rm(file) }
  }
  assert.equal(await withHostMaintenance(options, () => 'safe'), 'safe')
})

test('retired stores require matching private registration, file identity and DSH metadata', async t => {
  const { root, options, start } = await fixture(t)
  await (await start()).dispose()
  const staged = await prepareHostMaintenance(options)
  await assert.rejects(withHostMaintenance({ ...options, registryRoot: join(root, 'another-registry') }, deny),
    reason('domain-registration-mismatch'))
  const other = { ...options, store: join(root, 'other.sqlite') }
  await (await start(createApp, other)).dispose()
  const original = await readFile(options.store)
  // Rewriting the bytes keeps the path and file number. Only the DSH
  // authority can distinguish this copy from the selected retired store.
  await writeFile(options.store, await readFile(other.store))
  try { await assert.rejects(staged(deny), reason('domain-registration-mismatch')) }
  finally { await writeFile(options.store, original) }
  const next = await prepareHostMaintenance(options)
  await rename(options.store, options.store + '.saved')
  await writeFile(options.store, original)
  await assert.rejects(next(deny), reason('domain-registration-mismatch'))
})

test('a missing store and its writing intent cannot be bypassed with a different case on the same volume', async t => {
  const { options, directory, data, start } = await fixture(t)
  await (await start()).dispose()
  const alias = { ...options, store: join(data, 'STORE.sqlite') }
  const sameStore = await realpath(alias.store).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })
  const registry = join(directory, 'domains.json')
  const record = JSON.parse(await readFile(registry, 'utf8')).domains[0]
  await rename(options.store, options.store + '.saved')
  async function check(reasonCode) {
    if (sameStore) {
      assert.deepEqual(await observeHost(alias), { status: 'unknown' })
      await assert.rejects(withHostMaintenance(alias, deny), reason(reasonCode))
      await assert.rejects(createApp(alias), reason(reasonCode))
    } else {
      assert.deepEqual(await observeHost(alias), { status: 'absent' })
      assert.equal(await withHostMaintenance(alias, () => 'independent'), 'independent')
    }
    await assert.rejects(realpath(alias.store), { code: 'ENOENT' })
  }
  await check('domain-registration-mismatch')
  await rm(registry)
  const intent = { version: 3, mode: 'initialize', phase: 'writing', transactionId: randomUUID(),
    record, source: null, targetBefore: null }
  const digest = createHash('sha256').update(record.canonicalStore).digest('hex')
  await createPrivateFile(join(directory, 'domain-intent-' + digest + '.json'), JSON.stringify(intent))
  await check('registry-intent-pending')
})

test('an in-flight rollback keeps ownership, forwards its original error and never repeats the commit', async t => {
  const { options } = await fixture(t)
  const controller = new AbortController()
  const commit = await prepareHostMaintenance({ ...options, signal: controller.signal })
  const failed = new Error('pointer transaction failed')
  let attempts = 0
  await assert.rejects(commit(async () => {
    attempts++
    try { throw failed }
    finally {
      controller.abort()
      await assert.rejects(acquireStoreLock(options.store), { code: 'CONFLICT' })
    }
  }), error => error === failed)
  assert.equal(attempts, 1)
  await assert.rejects(commit(deny), reason('maintenance-already-attempted'))
  const retry = await acquireStoreLock(options.store)
  retry.release()
})

test('an unconfirmed release preserves commit outcome and never silently retries a pointer switch', async t => {
  const { options } = await fixture(t)
  const close = DatabaseSync.prototype.close
  let pending
  const interrupted = t.mock.method(DatabaseSync.prototype, 'close', function () {
    if (!pending) {
      pending = this
      throw new Error('test release failure')
    }
    return close.call(this)
  })
  let writes = 0
  try {
    await assert.rejects(withHostMaintenance(options, () => ++writes), {
      code: 'PRECONDITION_FAILED', details: { reason: 'maintenance-release-unconfirmed', committed: true },
    })
    assert.equal(writes, 1)
    await assert.rejects(acquireStoreLock(options.store), { code: 'CONFLICT' })
  } finally {
    interrupted.mock.restore()
    if (pending) close.call(pending)
  }
})

test('a delayed admission deadline cannot start a new ownership transaction or switch', async t => {
  const { data, options } = await fixture(t)
  const commit = await prepareHostMaintenance({ ...options, timeoutMs: 30_000 })
  // Advance monotonic time even if the event loop could not run a timer.
  let now = 0
  const clock = t.mock.method(performance, 'now', () => { const value = now; now += 20_000; return value })
  try { await assert.rejects(commit(deny), reason('maintenance-admission-expired')) }
  finally { clock.mock.restore() }
  assert.deepEqual(await readdir(data), [])
})
