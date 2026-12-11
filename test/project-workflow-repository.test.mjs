import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context, Storage, StorageDomain, StorageSqlite } from '../dist/dsh.mjs'
import { KernelError } from '../src/errors.mjs'
import { Records } from '../src/records.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'
import { openProjectWorkflowRepository } from '../src/project-workflow-repository.mjs'

test('project workflow state is atomic, isolated and durable in the existing SQLite owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-workflows-'))
  const store = join(root, 'records.sqlite')
  let ctx, repository
  async function open() {
    ctx = new Context()
    await ctx.plugin(Storage)
    await ctx.plugin(StorageSqlite, { path: store })
    await ctx.plugin(StorageDomain, { backend: 'sqlite' })
    const gate = inspectRetentionDomain(store)
    await ctx.plugin(Records, { storageVersion: gate.version, activateProjects: gate.activateProjects,
      activateDirectTranslation: gate.activateDirectTranslation })
    const records = ctx.get('ivoraige.records')
    await records.ready
    repository = await openProjectWorkflowRepository(ctx.get('storageDomain'), records)
    return records
  }
  async function close() {
    try { await repository?.close() }
    finally { await ctx?.fiber.dispose(); repository = ctx = undefined }
  }
  try {
    const records = await open()
    const p = await records.createProject('Project A')
    const q = await records.createProject('Project B')
    assert.throws(() => repository.get('missing'), { code: 'NOT_FOUND' })
    const results = await Promise.allSettled([
      repository.transact(p.id, state => { state.runs.r1 = { workflowId: 'w1' }; state.requests.key = 'r1'; return { state } }),
      repository.transact(p.id, state => {
        state.runs.failed = {}
        throw new KernelError('CONFLICT', 'Do not commit a failed write')
      }),
      repository.transact(p.id, state => { state.workflows.w1 = { name: 'source only' }; return { state } }),
    ])
    assert.deepEqual(results.map(x => x.status), ['fulfilled', 'rejected', 'fulfilled'])
    assert.equal(repository.get(p.id).runs.failed, undefined)
    assert.deepEqual(repository.get(q.id).runs, {})
    const local = repository.get(p.id)
    delete local.runs.r1
    assert.equal(repository.get(p.id).runs.r1.workflowId, 'w1')
    assert.equal(inspectRetentionDomain(store).version, 4, 'workflow storage does not bump Records')
    await close()
    await open()
    assert.equal(repository.get(p.id).requests.key, 'r1')
    assert.equal(repository.get(p.id).runs.r1.workflowId, 'w1')
    assert.equal(repository.get(p.id).workflows.w1.name, 'source only')
    assert.deepEqual(repository.get(q.id).runs, {})
  } finally {
    await close()
    await rm(root, { recursive: true, force: true })
  }
})
