import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context, Storage, StorageDomain, StorageSqlite } from '../dist/dsh.mjs'
import { Records } from '../src/records.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige-active-counts-'))
  let ctx
  t.after(async () => {
    await ctx?.fiber.dispose()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  return async () => {
    await ctx?.fiber.dispose()
    // Mount Records alone so task recovery cannot rewrite the replayed states.
    ctx = new Context()
    await ctx.plugin(Storage)
    await ctx.plugin(StorageSqlite, { path: join(directory, 'records.sqlite') })
    await ctx.plugin(StorageDomain, { backend: 'sqlite' })
    await ctx.plugin(Records, { storageVersion: 2 })
    const records = ctx.get('ivoraige.records')
    await records.ready
    return { ctx, records }
  }
}

async function createDocument(records) {
  const { document } = await records.persistParsed({}, { language: 'en', origin: 'manual' }, {
    format: 'txt', title: 'Private fixture title', availableOutputs: ['md'],
    sourceBinding: { adapterId: 'txt' }, sourceAdapterId: 'txt', sourceAdapterVersion: 'unversioned',
    bindingSchemaVersion: 1, chapters: [], resources: [],
    units: [{ order: 0, kind: 'body', sourceText: 'Private fixture text.',
      locator: { paragraph: 1 }, translatable: true }],
  })
  return document.id
}

async function createExport(records, docId) {
  const snapshot = await records.createSnapshot(docId, { contentMode: 'source' })
  return records.createOperationTask(docId, {
    kind: 'export', snapshotId: snapshot.id, outputs: [{ format: 'md' }],
  })
}

const setState = (records, id, state) => records.updateTask(id, row => ({ ...row, state }))
const assertCounts = (records, running, queued) => assert.deepEqual(records.activeTaskCounts(), { running, queued })

test('active task totals cover all committed collections, replay and removal', async t => {
  const open = await fixture(t)
  let { records } = await open()
  assertCounts(records, 0, 0)
  const docId = await createDocument(records)
  const inlineImport = await records.createOperationTask(docId, { kind: 'import' })
  assert.equal(inlineImport.state, 'succeeded')
  assertCounts(records, 0, 0)

  const translation = await records.createTranslationTask(docId, { targetLang: 'zh' })
  const output = await createExport(records, docId)
  const queuedImport = await records.createImportTask('Private fixture import')
  assertCounts(records, 0, 3)
  await setState(records, queuedImport.id, 'running')
  await assert.rejects(records.createTranslationTask(docId, { targetLang: 'fr' }), { code: 'CONFLICT' })
  assertCounts(records, 1, 2)

  const reopened = await open()
  records = reopened.records
  assertCounts(records, 1, 2)
  const noScan = () => assert.fail('Reading active totals must not enumerate stored tasks')
  const probes = [
    [records, 'listTasks'], [records.table, 'entries'], [records.importTable, 'entries'],
    [records.ownership.tasks, 'values'], [records.ownership.tasks, 'entries'],
    [records.ownership.tasks, Symbol.iterator],
  ].map(([object, method]) => t.mock.method(object, method, noScan))
  try {
    const returned = records.activeTaskCounts()
    returned.running = 99
    delete returned.queued
    assertCounts(records, 1, 2)
  } finally { for (const probe of probes) probe.mock.restore() }

  await setState(records, translation.id, 'paused')
  assertCounts(records, 1, 1)
  await setState(records, translation.id, 'failed')
  assertCounts(records, 1, 1)
  await setState(records, output.id, 'running')
  assertCounts(records, 2, 0)
  await setState(records, queuedImport.id, 'canceled')
  assertCounts(records, 1, 0)

  const replacementImport = await records.createImportTask('Private replacement import')
  await records.table.delete(docId)
  assertCounts(records, 0, 1)
  await records.importTable.delete(replacementImport.id)
  await records.importTable.delete(queuedImport.id)
  assertCounts(records, 0, 0)
  assertCounts((await open()).records, 0, 0)
})

test('active task totals publish only after a durable task-state commit', { timeout: 15_000 }, async t => {
  const open = await fixture(t)
  const { ctx, records } = await open()
  const docId = await createDocument(records)
  const translation = await records.createTranslationTask(docId, { targetLang: 'zh' })
  const queuedImport = await records.createImportTask('Private queued import')
  const observed = []
  const unsubscribe = ctx.on('domain/changed', change => {
    if (change.domain === 'ivoraige_records')
      observed.push({ table: change.table, counts: records.activeTaskCounts() })
  })
  const backend = records.table.host.unit
  const original = backend.putRecord
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let failNext = true
  backend.putRecord = async function (table, key, value) {
    if (failNext && table === 'documents' && key === docId) {
      failNext = false
      entered.resolve()
      await release.promise
      throw new Error('injected durable failure')
    }
    return original.call(this, table, key, value)
  }
  try {
    const rejected = assert.rejects(setState(records, translation.id, 'running'), /injected durable failure/)
    await Promise.race([entered.promise, rejected.then(() => assert.fail('The write gate was not reached'))])
    const succeeding = setState(records, translation.id, 'running')
    assertCounts(records, 0, 2)
    assert.deepEqual(observed, [])
    release.resolve()
    await Promise.all([rejected, succeeding])
    assertCounts(records, 1, 1)

    await setState(records, queuedImport.id, 'failed')
    assert.deepEqual(observed, [
      { table: 'documents', counts: { running: 1, queued: 1 } },
      { table: 'imports', counts: { running: 1, queued: 0 } },
    ])
  } finally {
    release.resolve()
    backend.putRecord = original
    unsubscribe()
  }
  assertCounts((await open()).records, 1, 0)
})
