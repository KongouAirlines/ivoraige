// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import * as tar from 'tar'
import { Storage, StorageDomain, StorageSqlite } from '../dist/dsh.mjs'
import { Exporter } from '../src/export.mjs'
import { Importer } from '../src/import.mjs'
import { Records } from '../src/records.mjs'
import { SidecarFactory } from '../src/sidecar-factory.mjs'
import { packPluginAdapter } from '../scripts/build-plugin-delivery.mjs'
import { managePluginDelivery, pluginDeliveryStatus, preparePluginDelivery } from '../src/plugin-delivery.mjs'
import { managePlugins } from '../src/plugin-install.mjs'
import { pluginCatalog } from '../src/plugin-catalog.mjs'
import { ownsPluginSource, readPluginManifest } from '../src/plugin-ownership.mjs'
import { bootModelSettings } from '../src/model-settings.mjs'
import { validateManifest } from '../src/component-package.mjs'

const version = '0.7.1+ivoraige.3'
const name = '@ivoraige/babeldoc-source'

// Exercise extraction and the real profile manager without executing a native
// engine from a unit test. The disconnected product journey covers the binary.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ivoraige-packages-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const directory = join(root, '测试 profile')
  const storePath = join(root, 'store.sqlite')
  const manifestPath = join(root, 'components-manifest.json')
  const platform = process.platform, arch = process.arch
  const config = { id: 'babeldoc', version, platform, arch, protocolVersion: 1 }
  await mkdir(join(root, 'assets'))
  await writeFile(join(root, 'component.json'), JSON.stringify({ ...config,
    command: 'engine.exe', args: [], modelDirs: { babeldoc: 'assets' } }))
  await writeFile(join(root, 'engine.exe'), 'inert test data')
  await writeFile(join(root, 'assets/model'), 'inert model')
  const pack = async (label, files) => {
    const name = label + '-' + version + '-' + platform + '-' + arch + '.tar.gz'
    await tar.c({ cwd: root, file: join(root, name), gzip: true }, files)
    const bytes = await readFile(join(root, name))
    return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  const component = { ...config, adapter: await packPluginAdapter({ id: 'babeldoc', output: root }),
    package: await pack('babeldoc', ['component.json', 'engine.exe']),
    assets: await pack('babeldoc-assets', ['assets']) }
  const serialize = async (row = component) =>
    writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, components: [row] }))
  await serialize()
  const options = { directory, storePath, id: 'babeldoc', action: 'install', manifestPath }
  return { root, directory, options, serialize, component, slots: join(directory, '.plugin-runtimes') }
}

test('exact engine build, companion resources and verified bytes are required before activation', async t => {
  const { directory, options, serialize, component, slots } = await fixture(t)
  assert.throws(() => validateManifest({ schemaVersion: 1, components: [{ ...component,
    package: { ...component.package, name: '../engine+build.tar.gz' } }] }), /Invalid package/)
  for (const [candidate, code] of [
    [{ ...component, version: '0.7.1+ivoraige.2' }, 'NOT_FOUND'],
    [{ ...component, assets: undefined }, 'COMPONENT_MISSING'],
    [{ ...component, adapter: undefined }, 'COMPONENT_MISSING'],
    [{ ...component, adapter: { ...component.adapter, sha256: '0'.repeat(64) } }, 'INVALID_ARGUMENT'],
    [{ ...component, assets: { ...component.assets, sha256: '0'.repeat(64) } }, 'INVALID_ARGUMENT'],
  ]) {
    await serialize(candidate)
    await assert.rejects(preparePluginDelivery(options), { code })
  }
  await assert.rejects(preparePluginDelivery({ ...options, id: 'unknown' }), { code: 'COMPONENT_MISSING' })
  assert.deepEqual(await readdir(slots), [])
  assert.deepEqual(await readPluginManifest(directory), {})
})

test('a live host can prepare a verified plugin but only a stopped profile can activate it', async t => {
  const { root, options, directory, slots, component } = await fixture(t)
  const open = () => bootModelSettings({ directory, storePath: options.storePath })
  const change = action => managePluginDelivery({ ...options, action })
  const state = () => pluginDeliveryStatus(options)
  const bundle = join(root, 'ivoraige-plugin.tar')
  await tar.c({ cwd: root, file: bundle },
    ['components-manifest.json', component.adapter.name, component.package.name, component.assets.name])
  const host = await open()
  let plan
  try {
    plan = await preparePluginDelivery({ ...options, manifestPath: bundle })
    await assert.rejects(plan.apply(), { code: 'CONFLICT' })
    assert.equal((await state()).installed, false)
  } finally { await host.dispose() }
  try { await plan.apply() } finally { await plan.dispose() }
  const original = await state()
  assert.ok(original.managed && original.installed && original.enabled)
  assert.match(original.deliveryId, /^[a-f0-9]{64}$/)
  assert.equal(original.version, version)
  await assert.rejects(managePluginDelivery({ ...options, action: 'restore' }), { code: 'PRECONDITION_FAILED' })
  const overlay = await readFile(join(directory, 'cordis.patch.yml'), 'utf8')
  const replace = spawnSync(process.execPath, [join(import.meta.dirname, '../src/plugin-install.mjs'),
    'install', directory, join(import.meta.dirname, '../plugins/babeldoc'), JSON.stringify({ storePath: options.storePath })],
  { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  assert.equal(replace.status, 1, replace.stderr)
  assert.equal(JSON.parse(replace.stderr.trim().split('\n').at(-1)).code, 'CONFLICT')
  assert.equal(await readFile(join(directory, 'cordis.patch.yml'), 'utf8'), overlay)
  assert.deepEqual(await state(), original)
  const [slot] = await readdir(slots)
  const runtime = join(slots, slot)
  assert.equal(await readFile(join(runtime, 'assets/model'), 'utf8'), 'inert model')
  const boot = await open()
  try {
    assert.equal(boot.ctx.get('ivoraige.parse').adapters.get('babeldoc').version, original.adapterVersion)
    assert.equal(boot.ctx.get('ivoraige.outputs').adapters.get('pdf').version, original.adapterVersion)
  } finally { await boot.dispose() }

  const stale = await preparePluginDelivery({ ...options, action: 'remove' })
  await change('disable')
  await assert.rejects(stale.apply(), { code: 'CONFLICT' })
  assert.equal((await state()).enabled, false)
  const disabled = await open()
  try {
    const parser = disabled.ctx.get('ivoraige.parse')
    const row = (await pluginCatalog(parser.componentStatus(), null, parser)).find(item => item.id === options.id)
    assert.deepEqual([row.installed, row.enabled, row.active, row.ready, row.actions], [true, false, false, false, []])
  } finally { await disabled.dispose() }
  await change('enable')
  assert.deepEqual(await state(), original)
  const off = await preparePluginDelivery({ ...options, action: 'disable' })

  // The release transport reuses the exact same archives. A different slot
  // and a different transport must not change the saved replay identity.
  const names = ['components-manifest.json', component.package.name, component.assets.name, component.adapter.name]
  const assets = await Promise.all(names.map(async (name, id) => ({
    name, id: id + 1, size: (await readFile(join(root, name))).length })))
  const pluginRelease = { tag: 'v0.1.0',
    sha256: createHash('sha256').update(await readFile(options.manifestPath)).digest('hex') }
  const requests = []
  let replaced = true
  const fetcher = async url => {
    requests.push(url)
    if (url.endsWith('/releases/tags/v0.1.0')) return Response.json({ assets })
    const asset = assets.find(row => url.endsWith('/releases/assets/' + row.id))
    assert.ok(asset)
    const bytes = await readFile(join(root, asset.name))
    if (replaced && asset.name === 'components-manifest.json')
      return new Response(bytes.toString().replace('ivoraige.3', 'ivoraige.2'))
    return new Response(bytes)
  }
  const online = { ...options, manifestPath: undefined, pluginRelease, fetcher }
  const list = await pluginCatalog({}, online)
  assert.ok(list.find(item => item.id === options.id).installMethods.includes('catalog'))
  await assert.rejects(preparePluginDelivery({ ...online, releaseTag: 'v0.2.0' }), { code: 'INVALID_ARGUMENT' })
  assert.equal(requests.length, 0)
  await assert.rejects(preparePluginDelivery(online), { code: 'UPSTREAM_FAILURE' })
  assert.equal(requests.length, 2) // Release metadata and manifest only.
  replaced = false
  requests.length = 0
  await managePluginDelivery(online)
  assert.equal(requests.length, 5) // The same two requests and one per archive.
  assert.deepEqual(await state(), original)
  await assert.rejects(off.apply(), { code: 'CONFLICT' })
  assert.equal((await readdir(slots)).length, 2)
  await change('remove')
  assert.equal((await state()).installed, false)
  assert.equal(await ownsPluginSource(directory, name), true)
  assert.equal((await readdir(slots)).length, 1)
  await managePlugins({ directory, action: 'rollback' })
  assert.deepEqual(await state(), original)
  const [kept] = await readdir(slots)
  await change('disable')
  await rm(join(slots, kept, 'engine.exe'))
  await assert.rejects(change('enable'))
  assert.equal((await state()).enabled, false)
  await change('remove')
})

test('CLI only confirms an applied plugin and a failed runtime check keeps the profile usable', async t => {
  const { options, directory, slots } = await fixture(t)
  // The fixture has intact hashes and a valid DSH bundle, but its engine is
  // inert. Accepting a prepared job as installed would mask this failure.
  const { runCli } = await import('../src/cli.mjs')
  const command = async (...args) => {
    let out = '', err = ''
    const status = await runCli(['--json', '--store', options.storePath, '--settings-dir', directory,
      'plugins', ...args], { stdout: { write: s => { out += s } }, stderr: { write: s => { err += s } } })
    return { status, err, result: out.trim().split('\n').map(line => JSON.parse(line)).at(-1) }
  }
  const attempt = await command('install', 'babeldoc', '--file', options.manifestPath)
  assert.equal(attempt.status, 4, attempt.err)
  assert.equal(attempt.result.task.state, 'completed')
  assert.equal(attempt.result.activationResult.applied, false)
  assert.deepEqual(await readdir(slots), [])
  const { result, status, err } = await command('list')
  assert.equal(status, 0, err)
  const row = result.plugins.find(item => item.id === 'babeldoc')
  assert.deepEqual(row.lastError, { action: 'install', code: 'PRECONDITION_FAILED' })
  assert.ok(!row.installed && !row.pendingRestart && row.actions.includes('install'))
})

test('a failed update preserves both deliveries and the previous one can be restored offline', async t => {
  const { root, options, directory, slots, serialize, component } = await fixture(t)
  await managePluginDelivery(options)
  const [first] = await readdir(slots)
  const original = await pluginDeliveryStatus(options)
  const receipt = JSON.parse(await readFile(join(slots, first, '.ivoraige-delivery'), 'utf8'))
  await writeFile(join(root, 'assets/model'), 'test model revision')
  const path = join(root, component.assets.name)
  await tar.c({ cwd: root, file: path, gzip: true }, ['assets'])
  const bytes = await readFile(path)
  component.assets = { ...component.assets, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  await serialize()
  await managePluginDelivery(options)
  const second = await pluginDeliveryStatus(options)
  assert.notEqual(original.deliveryId, second.deliveryId)
  await managePluginDelivery({ ...options, action: 'disable' })
  assert.equal(await readFile(join(slots, first, 'assets/model'), 'utf8'), 'inert model')
  const source = join(directory, '.plugin-packages', receipt.adapter)
  assert.equal((await readPluginManifest(source)).name, name)

  // An invalid adapter can pass the archive hash. The isolated DSH probe
  // must still reject it, leaving the disabled selection and both versions.
  const failed = join(root, 'invalid')
  await mkdir(failed)
  for (const file of ['package.json', 'cordis.patch.yml'])
    await writeFile(join(failed, file), await readFile(join(source, file)))
  await writeFile(join(failed, 'index.mjs'), 'throw new Error("activation failed")')
  const adapter = join(root, component.adapter.name)
  await tar.c({ cwd: failed, file: adapter, gzip: true }, ['package.json', 'cordis.patch.yml', 'index.mjs'])
  const bad = await readFile(adapter)
  component.adapter = { ...component.adapter, size: bad.length, sha256: createHash('sha256').update(bad).digest('hex') }
  await serialize()
  await assert.rejects(managePluginDelivery(options), { code: 'PRECONDITION_FAILED' })
  assert.equal((await readdir(slots)).length, 2)
  assert.deepEqual(await pluginDeliveryStatus(options), { ...second, enabled: false })

  // The profile rollback point has moved. Restore just this plugin from its
  // retained copy, without reading the now-invalid download or its manifest.
  const row = (await pluginCatalog({}, { settingsDir: directory })).find(item => item.id === options.id)
  assert.ok(row.actions.includes('restore'))
  assert.equal(row.previousVersion, original.version)
  const restore = () => managePluginDelivery({ ...options, action: 'restore', manifestPath: undefined,
    fetcher: () => assert.fail('restore must be offline') })
  await restore()
  assert.deepEqual(await pluginDeliveryStatus(options), original)
  await restore()
  assert.deepEqual(await pluginDeliveryStatus(options), second)
  assert.equal((await readdir(slots)).length, 2)
  await rm(join(slots, first, 'engine.exe'))
  await assert.rejects(restore())
  assert.deepEqual(await pluginDeliveryStatus(options), second)
})

test('stores sharing a profile retain their own PDF originals and frozen replay after reinstall from the other store', async t => {
  const { root, directory, options, component } = await fixture(t)
  const bundle = join(root, 'plugin.tar')
  await tar.c({ cwd: root, file: bundle },
    ['components-manifest.json', component.adapter.name, component.package.name, component.assets.name])
  const a = join(root, 'A', 'records.sqlite')
  const b = join(root, 'B', 'records.sqlite')
  for (const store of [a, b]) await mkdir(dirname(store))
  const change = (storePath, action) => managePluginDelivery({ ...options, manifestPath: bundle, storePath, action })

  // Only replace the inert engine. Use the delivered bundle, DSH loader and
  // on-disk records for both capture and replay.
  t.mock.method(SidecarFactory.prototype, 'create', () => ({
    close() {},
    async request(method, params) {
      if (method === 'parse') {
        const sourceText = await readFile(params.path, 'utf8')
        return { doc: { format: 'pdf', chapters: [], resources: [],
          units: [{ order: 0, kind: 'body', sourceText, translatable: true }],
          sourceBinding: { adapterId: 'babeldoc', engineVersion: version,
            captureConfig: { babeldoc: version, layoutFitPolicy: 'fit-box-v1', underscoreLinePolicy: 'ascii-alnum-base-v1' },
            records: [{ order: 0, requestText: sourceText }] } } }
      }
      assert.equal(method, 'rebuild')
      const { units, sourceBinding } = JSON.parse(await readFile(params.revisionsRef))
      const original = await readFile(sourceBinding.sourcePath, 'utf8')
      await writeFile(params.out, original + ':' + units[0].text)
      return { path: params.out }
    },
  }))

  async function withStore(storePath, run) {
    const host = await bootModelSettings({ directory, storePath })
    const { ctx } = host
    try {
      await ctx.plugin(Storage)
      await ctx.plugin(StorageSqlite, { path: storePath })
      await ctx.plugin(StorageDomain, { backend: 'sqlite' })
      await ctx.plugin(Records, { storageVersion: 2 })
      const records = ctx.get('ivoraige.records')
      await records.ready
      await ctx.plugin(Importer)
      await ctx.plugin(Exporter, { root: join(dirname(storePath), 'exports') })
      return await run(records, ctx.get('ivoraige.export'))
    } finally { await host.dispose() }
  }

  await change(a, 'install')
  const { deliveryId } = await pluginDeliveryStatus(options)
  const saved = []
  for (const store of [a, b]) {
    const original = store === a ? '%PDF-A' : '%PDF-B'
    await withStore(store, async records => {
      const { document: { id } } = await records.importDocument({ format: 'pdf', content: Buffer.from(original) },
        { sourceId: 'shared', language: 'en' })
      const binding = records.record(id).sourceBinding
      assert.equal(dirname(binding.sourcePath), join(dirname(store), 'pdf', 'sources'))
      assert.equal(binding.deliveryId, deliveryId)
      const [unit] = records.listUnits(id, { targetLang: 'zh' })
      const revision = await records.writeRevision(unit.id, { targetLang: 'zh', text: '译文', baseRevisionId: null })
      await records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
      const snapshot = await records.createSnapshot(id, { targetLang: 'zh' })
      saved.push({ store, original, id, snapshot, binding })
    })
  }

  await change(b, 'remove')
  await change(b, 'install')
  assert.equal((await pluginDeliveryStatus(options)).deliveryId, deliveryId)
  const config = JSON.parse(await readFile(join(directory, '.plugin-config.json')))[name].config
  assert.equal(config.directory, undefined)
  for (const { store, original, id, snapshot, binding } of saved) {
    await withStore(store, async (records, exporter) => {
      assert.deepEqual(records.record(id).sourceBinding, binding)
      const render = async mode => {
        const { artifacts } = await exporter.exportDocument(id, { ...mode, outputs: [{ format: 'pdf' }] })
        return readFile(artifacts[0].path, 'utf8')
      }
      assert.equal(await render({ contentMode: 'source' }), original)
      assert.equal(await render({ targetLang: 'zh', snapshotId: snapshot.id }), original + ':译文')
    })
  }
})
