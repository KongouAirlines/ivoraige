// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import * as tar from 'tar'
import { packPluginAdapter } from '../scripts/build-plugin-delivery.mjs'
import pkg from '../plugins/babeldoc/package.json' with { type: 'json' }
import mineru from '../plugins/mineru/package.json' with { type: 'json' }
import { prepareRuntime } from '../plugins/mineru/prepare-runtime.mjs'
import { MANIFEST_NAME } from '../src/component-package.mjs'
import { pluginRelease } from '../src/plugin-delivery.mjs'

const sha256 = data => createHash('sha256').update(data).digest('hex')
const script = join(import.meta.dirname, '../scripts/build-plugin-delivery.mjs')
const run = (manifest, output) => promisify(execFile)(process.execPath,
  [script, '--manifest', manifest, '--output', output], { windowsHide: true })

async function work(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-插件包-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

async function checkMembers(file, directory, expected) {
  const actual = []
  await tar.t({ file, strict: true, async onEntry(entry) {
    assert.equal(entry.type, 'File')
    assert.ok(expected.includes(entry.path))
    actual.push(entry.path)
    assert.deepEqual(Buffer.from(await entry.bytes()), await readFile(join(directory, entry.path)))
  } })
  assert.deepEqual(actual.sort(), [...expected].sort())
}

test('adapter is reproducible, flat, allowlisted and never replaces an existing file', async t => {
  const output = await work(t)
  const asset = await packPluginAdapter({ id: 'babeldoc', output })
  const file = join(output, asset.name)
  const bytes = await readFile(file)
  assert.equal(asset.size, bytes.length)
  assert.equal(asset.sha256, sha256(bytes))
  await checkMembers(file, join(import.meta.dirname, '../plugins/babeldoc'), ['package.json', ...pkg.files])
  assert.deepEqual(await packPluginAdapter({ id: 'babeldoc', output: await work(t) }), asset)
  await assert.rejects(packPluginAdapter({ id: 'babeldoc', output }), { code: 'EEXIST' })
  await assert.rejects(packPluginAdapter({ id: 'unknown', output }), /Unknown plugin/)
})

test('MinerU ships the adapter and pinned recipe independently from third-party binaries', async t => {
  const output = await work(t)
  const { stdout } = await promisify(execFile)(process.execPath,
    [script, '--adapter', 'mineru', '--output', output], { windowsHide: true })
  const asset = JSON.parse(stdout)
  assert.deepEqual(asset, await packPluginAdapter({ id: 'mineru' }))
  await checkMembers(join(output, asset.name), join(import.meta.dirname, '../plugins/mineru'), ['package.json', ...mineru.files])
  assert.equal(mineru.files.some(path => /\.(exe|whl|zip|onnx|dll)$/i.test(path)), false)
})

test('MinerU checks VC runtime files before downloading and can retry without replacing existing data', {
  skip: process.platform !== 'win32' || process.arch !== 'x64',
}, async t => {
  const root = await work(t)
  const directory = join(root, 'runtime')
  const original = process.env.SystemRoot
  const systemRoot = await work(t)
  const system32 = join(systemRoot, 'System32')
  await mkdir(system32)
  process.env.SystemRoot = systemRoot
  t.after(() => { process.env.SystemRoot = original })
  let requests = 0
  const fetcher = async () => {
    requests++
    return new Response('truncated')
  }
  await writeFile(join(root, 'saved'), 'keep')
  const libraries = ['MSVCP140.dll', 'MSVCP140_1.dll'].map(file => join(system32, file))
  for (const file of libraries) await writeFile(file, 'fixture')
  for (const file of libraries) {
    await rm(file)
    await assert.rejects(prepareRuntime({ directory, fetcher }), { code: 'WINDOWS_VC_RUNTIME_REQUIRED' })
    assert.equal(requests, 0)
    await writeFile(file, 'fixture')
  }
  await assert.rejects(prepareRuntime({ directory, fetcher }), /integrity check/)
  assert.ok(requests > 0)
  assert.deepEqual(await readdir(root), ['saved'])
  await assert.rejects(prepareRuntime({ directory: root, fetcher }), { code: 'EEXIST' })
  assert.equal(await readFile(join(root, 'saved'), 'utf8'), 'keep')
})

test('plugin CLI stages the exact Windows pair and leaves inputs and existing output untouched', async t => {
  const root = await work(t)
  const manifest = join(root, MANIFEST_NAME)
  const output = join(root, 'offline import')
  async function archive(label) {
    const name = label + '-0.7.1+ivoraige.3.tar.gz'
    await writeFile(join(root, label), 'inert ' + label)
    await tar.c({ cwd: root, file: join(root, name), gzip: true }, [label])
    const data = await readFile(join(root, name))
    return { name, size: data.length, sha256: sha256(data) }
  }
  const component = { id: 'babeldoc', version: '0.7.1+ivoraige.3', protocolVersion: 1,
    platform: 'win32', arch: 'x64', package: await archive('engine'), assets: await archive('models') }
  const serialize = row => JSON.stringify({ schemaVersion: 1, components: [row] })
  for (const [bad, reason] of [
    [{ ...component, version: '0.7.1+ivoraige.2' }, /No babeldoc component/],
    [{ ...component, assets: undefined }, /matching engine/],
    [{ ...component, package: { ...component.package, size: 1 } }, /declared size/],
    [{ ...component, assets: { ...component.assets, sha256: '0'.repeat(64) } }, /SHA-256 verification/],
  ]) {
    await writeFile(manifest, serialize(bad))
    const before = await readdir(root)
    await assert.rejects(run(manifest, output), reason)
    assert.deepEqual(await readdir(root), before)
  }
  await writeFile(manifest, serialize(component))
  await run(manifest, output)
  assert.equal(await readFile(manifest, 'utf8'), serialize(component))
  await assert.rejects(pluginRelease(manifest, '0.1.0'), { code: 'COMPONENT_MISSING' })
  const catalog = await readFile(join(output, MANIFEST_NAME))
  assert.deepEqual(await pluginRelease(join(output, MANIFEST_NAME), '0.1.0'),
    { tag: 'v0.1.0', sha256: sha256(catalog) })
  const { adapter } = JSON.parse(catalog).components[0]
  assert.deepEqual(adapter, await packPluginAdapter({ id: 'babeldoc', output: await work(t) }))
  for (const { name } of [component.package, component.assets])
    assert.deepEqual(await readFile(join(output, name)), await readFile(join(root, name)))
  const bundle = 'ivoraige-babeldoc-0.1.1-win32-x64.tar'
  const files = [MANIFEST_NAME, adapter.name, component.package.name, component.assets.name]
  assert.deepEqual((await readdir(output)).sort(), [...files, bundle].sort())
  await checkMembers(join(output, bundle), output, files)
  await writeFile(join(output, 'unrelated'), 'keep')
  await assert.rejects(run(manifest, output), /new directory/)
  assert.equal(await readFile(join(output, 'unrelated'), 'utf8'), 'keep')
})
