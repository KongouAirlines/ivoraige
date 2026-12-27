import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, startHost } from '../src/app.mjs'
import { attachHost } from '../src/host-bootstrap.mjs'
import { runCli } from '../src/cli.mjs'

async function resident(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'iv-h-'))
  let app
  t.after(async () => { await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  const options = { store: join(root, 'db'), registryRoot: join(root, 'r') }
  try { app = await startHost(options) }
  catch (error) {
    if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code)) {
      t.skip('Local sandbox does not permit owner IPC listening'); return null
    }
    throw error
  }
  return { app, options }
}

test('repeated start attaches same owner; MCP bridge and client close preserve ownership', async t => {
  const f = await resident(t)
  if (!f) return
  const { app, options } = f
  const joined = await startHost(options)
  assert.equal(joined.reused, true)
  assert.equal(joined.generation, app.generation)
  assert.equal(joined.ctx, undefined)
  const registry = await joined.client.request('mcp.describe')
  assert.ok(registry.tools.length > 0)
  assert.ok(registry.tools.every(tool => tool.inputSchema.type === 'object'))
  assert.ok(registry.tools.every(tool => !/first_?run/i.test(tool.name)), 'MCP does not control introduction windows')
  assert.ok(registry.tools.every(tool => !/host.*(exit|drain)/i.test(tool.name)))
  const documents = await joined.operations.invoke('listDocuments', {})
  assert.deepEqual(documents, await app.operations.invoke('listDocuments', {}))
  const controller = new AbortController()
  controller.abort()
  for (const entry of [joined.cli, joined.operations])
    await assert.rejects(entry.invoke('listDocuments', {}, { signal: controller.signal }),
      error => error.details?.reason === 'request-cancelled')
  await joined.dispose()
  assert.equal(app.host.closed, false)
  assert.equal(app.host.control.state().storeOwnership, 'held')
  await assert.rejects(createApp(options), { code: 'CONFLICT' })
  await assert.rejects(startHost({ ...options, exportDir: join(options.registryRoot, 'different') }),
    error => error.details?.reason === 'owner-config-mismatch')
  await app.dispose()
  const next = await createApp(options)
  assert.notEqual(next.generation, app.generation)
  assert.equal(next.dataDomainRef, app.dataDomainRef)
  await next.dispose()
})

test('protected exit is accepted before finalization and retires the same generation', async t => {
  const f = await resident(t)
  if (!f) return
  const { app, options } = f
  const joined = await attachHost(options)
  const accepted = await joined.client.request('exit', { budgetMs: 30_000 })
  assert.equal(accepted.accepted, true)
  assert.equal(accepted.generation, app.generation)
  await app.host.control.waitForAttempt()
  assert.equal(app.host.closed, true, JSON.stringify(app.host.control.operation(accepted.operationId,
    { expectedGeneration: app.generation })))
  assert.equal(app.host.control.finalizationReceipt().operationId, accepted.operationId)
  assert.equal(app.host.control.state().storeOwnership, 'released')
  await assert.rejects(joined.client.request('state'), error => error.details?.reason === 'owner-unreachable')
})

test('attached CLI reports missing output plugins and respects a closed owner entry', async t => {
  const f = await resident(t)
  if (!f) return
  const joined = await attachHost(f.options)
  t.after(() => joined.dispose())
  assert.ok(await joined.cli.invoke('capabilities', {}))
  const remove = f.app.outputs.register({ id: 'book', supports: () => true, rebuild: () => 'book' })
  const { document } = await f.app.records.importDocument({ format: 'txt', content: 'A sample.' }, { language: 'en' })
  const snapshot = await f.app.records.createSnapshot(document.id, { contentMode: 'source' })
  remove()
  let stdout = '', stderr = ''
  const exit = await runCli(['--json', 'export', document.id, '--format', 'book', '--content-mode', 'source',
    '--snapshot', snapshot.id],
    { app: joined, stdout: { write: s => { stdout += s } }, stderr: { write: s => { stderr += s } } })
  const { error } = JSON.parse(stdout)
  assert.equal(exit, 3)
  assert.equal(error.code, 'COMPONENT_MISSING')
  assert.deepEqual(error.details, { reason: 'output-adapter-missing' })
  assert.match(error.message, /reinstall the matching plugin.*retry/)
  assert.equal(stderr.trim(), error.message)
  f.app.cli.close()
  await assert.rejects(joined.cli.invoke('capabilities', {}), { code: 'COMPONENT_MISSING' })
  // Closing one entry does not remove the owner's generic operations facade.
  assert.ok(await joined.operations.invoke('capabilities', {}))
})
