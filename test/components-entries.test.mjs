import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as tar from 'tar'
import { createApp } from '../src/app.mjs'
import { serve } from './fixtures/owner-http.mjs'
import { runCli } from '../src/cli.mjs'

async function directory(label) {
  return mkdtemp(join(await realpath(tmpdir()), `components-entries-0.1.0-${label}-`))
}

async function packageFixture(root, { wrongDigest = false } = {}) {
  const source = join(root, 'package-source')
  await mkdir(source)
  await writeFile(join(source, 'babeldoc-sidecar.exe'), 'inert test sidecar')
  await writeFile(join(source, 'component.json'), JSON.stringify({
    id: 'babeldoc', version: '0.6.4', platform: process.platform, arch: process.arch,
    protocolVersion: 1, command: 'babeldoc-sidecar.exe', args: [], modelDirs: { babeldoc: 'assets' },
  }))
  const archive = join(root, 'babeldoc.tar.gz')
  await tar.c({ file: archive, gzip: true, cwd: source }, ['component.json', 'babeldoc-sidecar.exe'])
  const bytes = await readFile(archive)
  const manifestPath = join(root, 'components-manifest.json')
  await writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, components: [{
    id: 'babeldoc', version: '0.6.4', platform: process.platform, arch: process.arch,
    protocolVersion: 1, package: { name: 'babeldoc.tar.gz', size: bytes.length,
      sha256: wrongDigest ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex') },
  }] }))
  return manifestPath
}

const sink = () => {
  const stdout = [], stderr = []
  return { stdout: { write: value => stdout.push(value) }, stderr: { write: value => stderr.push(value) },
    lines: () => stdout.join('').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
    errors: () => stderr.join('') }
}

test('HTTP cleans rejected and admitted plugin uploads and exposes component task state', async t => {
  const root = await directory('http')
  const manifestPath = await packageFixture(root)
  const app = await createApp({ store: join(root, 'records.sqlite'), settingsDir: join(root, 'settings'),
    components: { directory: join(root, 'components'), fetcher: async () => new Response(null, { status: 404 }) } })
  const server = await serve(app, { port: 0 })
  t.after(async () => { await server.close(); await app.dispose(); await rm(root, { recursive: true, force: true }) })

  const before = await (await fetch(`${server.url}/api/components`)).json()
  assert.equal(before.installed, null)
  assert.equal(Object.hasOwn(before, 'credentialConfigured'), false)
  const catalog = await fetch(`${server.url}/api/components/catalog`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(catalog.status, 503)
  const catalogError = (await catalog.json()).error
  assert.equal(catalogError.code, 'COMPONENT_MISSING')
  assert.match(catalogError.message, /official public component catalog/)

  const change = t.mock.method(app.components, 'changePlugin')
  const upload = metadata => fetch(`${server.url}/api/plugins/change`, { method: 'POST',
    headers: { 'content-type': 'application/octet-stream',
      'X-Ivoraige-Import': encodeURIComponent(JSON.stringify(metadata)) }, body: Buffer.from('incomplete TAR') })
  const input = { id: 'babeldoc', action: 'install' }
  assert.equal((await upload({ ...input, path: manifestPath })).status, 400)
  assert.equal((await upload({ ...input, action: 'remove' })).status, 400)
  assert.equal((await upload({ ...input, id: 'missing' })).status, 503)
  const rejected = change.mock.calls[0].arguments[0].path
  await assert.rejects(readFile(rejected), { code: 'ENOENT' })
  const { taskId } = await (await upload(input)).json()
  assert.ok(taskId)
  await app.components.jobs.wait(taskId, 30_000)
  assert.equal(app.components.getTask(taskId).state, 'failed')
  const admitted = change.mock.calls[1].arguments[0].path
  await assert.rejects(readFile(admitted), { code: 'ENOENT' })

  const started = app.components.installLocal({ manifestPath })
  await app.components.jobs.wait(started.taskId, 30_000)
  const task = await (await fetch(`${server.url}/api/components/tasks/${started.taskId}`)).json()
  assert.equal(task.task.state, 'completed', task.task.error)
  assert.equal(task.task.restartRequired, true)
  const after = await (await fetch(`${server.url}/api/components`)).json()
  assert.equal(after.installed.version, '0.6.4')
  assert.equal(after.task.taskId, started.taskId)
  assert.equal(Object.hasOwn(after, 'credentialConfigured'), false)
  const canceled = await (await fetch(`${server.url}/api/components/tasks/${started.taskId}/cancel`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()
  assert.equal(canceled.task.state, 'completed')
  const retired = await fetch(`${server.url}/api/components/credential`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'legacy-client-token' }) })
  assert.equal(retired.status, 404)
  assert.equal(Object.hasOwn((await app.components.status()), 'credentialConfigured'), false)
})

test('the local-runtime adapter requires consent and matches the same pin online and from disk', async t => {
  const root = await directory('pinned')
  const received = []
  let asset
  const fetcher = async url => {
    received.push(url)
    if (url.includes('/releases/tags/')) return Response.json({ assets: [{ ...asset, id: 17 }] })
    if (url.endsWith('/releases/assets/17')) return new Response(Buffer.alloc(asset.size))
    throw new Error('Unverified adapter ran before its digest matched')
  }
  const app = await createApp({ store: join(root, 'records.sqlite'), settingsDir: join(root, 'settings'),
    components: { directory: join(root, 'components'), fetcher } })
  const server = await serve(app, { port: 0 })
  t.after(async () => { await server.close(); await app.dispose(); await rm(root, { recursive: true, force: true }) })
  const list = async () => (await app.operations.invoke('pluginList')).plugins.find(row => row.id === 'mineru')
  const plugin = await list()
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    assert.equal(plugin.installable, false)
    return
  }
  const { downloadBytes } = await import('../plugins/mineru/prepare-runtime.mjs')
  assert.equal(plugin.download.bytes, downloadBytes)
  assert.deepEqual(plugin.installMethods, ['local', 'catalog'])
  const input = { id: plugin.id, action: 'install' }
  await assert.rejects(app.operations.invoke('pluginChange', input), { code: 'PRECONDITION_FAILED' })
  assert.equal(received.length, 0)
  const { packPluginAdapter } = await import('../scripts/build-plugin-delivery.mjs')
  asset = await packPluginAdapter({ id: plugin.id })
  const rejected = async ({ taskId }) => {
    await app.components.jobs.wait(taskId, 30_000)
    assert.equal(app.components.getTask(taskId).state, 'failed')
    assert.equal((await list()).installed, false)
  }
  await rejected(await app.operations.invoke('pluginChange', { ...input, confirm: true }))
  assert.equal(received.length, 2)
  const response = await fetch(server.url + '/api/plugins/change', { method: 'POST',
    headers: { 'content-type': 'application/octet-stream',
      'X-Ivoraige-Import': encodeURIComponent(JSON.stringify({ ...input, confirm: true })) },
    body: Buffer.alloc(asset.size) })
  assert.ok(response.ok)
  await rejected(await response.json())
  assert.equal(received.length, 2)
})

test('HTTP lists plugins without an installer and never accepts local paths or external sources', async t => {
  const app = await createApp()
  const server = await serve(app, { port: 0 })
  t.after(async () => { await server.close(); await app.dispose() })
  const post = (route, body) => fetch(`${server.url}/api/${route}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  for (const route of ['plugins/change', 'operations/pluginChange']) {
    for (const extra of [{ path: 'manifest.json' }, { repository: 'other/source' }])
      assert.equal((await post(route, { id: 'babeldoc', action: 'install', ...extra })).status, 400)
  }
  assert.equal((await post('operations/componentLocal', { path: 'manifest.json' })).status, 400)
  assert.equal((await post('components/local', { path: 'manifest.json' })).status, 404)
  const listing = await (await fetch(`${server.url}/api/plugins`)).json()
  assert.deepEqual(listing.plugins, (await app.operations.invoke('capabilities')).plugins)
  for (const response of [await fetch(`${server.url}/api/components`),
    await post('plugins/change', { id: 'babeldoc', action: 'install' })]) {
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error.code, 'COMPONENT_MISSING')
  }
})

test('local CLI waits for installer success and exits 4 on verified package failure', async t => {
  const good = await directory('cli-good')
  const bad = await directory('cli-bad')
  t.after(async () => { await rm(good, { recursive: true, force: true }); await rm(bad, { recursive: true, force: true }) })
  const goodPath = await packageFixture(good)
  const goodOutput = sink()
  const goodExit = await runCli(['--store', join(good, 'records.sqlite'), 'components', 'local',
    '--path', goodPath], goodOutput)
  assert.equal(goodExit, 0, goodOutput.errors())
  assert.equal(goodOutput.lines().length, 2)
  assert.equal(goodOutput.lines()[1].task.state, 'completed')
  assert.equal(goodOutput.lines()[1].task.restartRequired, true)

  const badPath = await packageFixture(bad, { wrongDigest: true })
  const badOutput = sink()
  const badExit = await runCli(['--store', join(bad, 'records.sqlite'), 'components', 'local',
    '--path', badPath], badOutput)
  assert.equal(badExit, 4, badOutput.errors())
  assert.equal(badOutput.lines().length, 2)
  assert.equal(badOutput.lines()[1].task.state, 'failed')
  assert.match(badOutput.lines()[1].task.error, /SHA-256/)
})

test('app shutdown cancels an in-flight component download before disposing DSH', async t => {
  const root = await directory('shutdown')
  let started
  const requested = new Promise(resolve => { started = resolve })
  let aborted = false
  const fetcher = (_url, { signal }) => new Promise((resolve, reject) => {
    started()
    if (signal.aborted) { aborted = true; reject(signal.reason ?? new Error('Canceled')); return }
    signal.addEventListener('abort', () => {
      aborted = true
      reject(signal.reason ?? new Error('Canceled'))
    }, { once: true })
  })
  const config = { store: join(root, 'records.sqlite'), settingsDir: join(root, 'settings'),
    components: { directory: join(root, 'components'), releaseTag: 'v1.0.0', fetcher } }
  let app = await createApp(config)
  t.after(async () => { if (app) await app.dispose(); await rm(root, { recursive: true, force: true }) })
  app.components.install()
  await requested
  await app.dispose()
  app = null
  assert.equal(aborted, true)
  const reopened = await createApp({ ...config, components: { directory: config.components.directory } })
  app = reopened
  assert.equal((await reopened.components.status()).installed, null)
  assert.equal((await reopened.components.status()).task, null)
})
