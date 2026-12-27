// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as tar from 'tar'
import { packPluginAdapter } from '../scripts/build-plugin-delivery.mjs'
import { managePluginDelivery, pluginDeliveryStatus, preparePluginDelivery } from '../src/plugin-delivery.mjs'
import { managePlugins } from '../src/plugin-install.mjs'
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
  await assert.rejects(preparePluginDelivery({ ...options, id: 'mineru' }), { code: 'COMPONENT_MISSING' })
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
  await change('enable')
  assert.deepEqual(await state(), original)
  const off = await preparePluginDelivery({ ...options, action: 'disable' })

  // The release transport reuses the exact same archives. A different slot
  // and a different transport must not change the saved replay identity.
  const names = ['components-manifest.json', component.package.name, component.assets.name, component.adapter.name]
  const assets = await Promise.all(names.map(async (name, id) => ({
    name, id: id + 1, size: (await readFile(join(root, name))).length })))
  const fetcher = async url => {
    if (url.endsWith('/releases/tags/v0.1.0')) return Response.json({ assets })
    const asset = assets.find(row => url.endsWith('/releases/assets/' + row.id))
    assert.ok(asset)
    return new Response(await readFile(join(root, asset.name)))
  }
  await managePluginDelivery({ ...options, manifestPath: undefined, releaseTag: 'v0.1.0', fetcher })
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

test('distinct deliveries survive the rollback window, failed activation leaves no published slot', async t => {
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
})
