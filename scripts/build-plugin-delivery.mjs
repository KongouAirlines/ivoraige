// SPDX-License-Identifier: MIT
// Combine the reviewed Windows x64 component build and the matching DSH
// adapter. No Python SDK or engine execution is needed here. Preserve both
// original archives and the adapter license. Packaging does not establish
// redistribution rights for the engine, SDK dependencies or model assets.
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import * as tar from 'tar'
import pkg from '../plugins/babeldoc/package.json' with { type: 'json' }
import mineru from '../plugins/mineru/package.json' with { type: 'json' }
import { findComponent, loadManifest, MANIFEST_NAME } from '../src/component-package.mjs'
import { stageLocal } from '../src/component-stage.mjs'

const adapters = new Map([['babeldoc', pkg], ['mineru', mineru]])
const contract = pkg.ivoraige.component
const archiveOptions = { portable: true, noMtime: true, strict: true }

export async function packPluginAdapter({ id, output }) {
  const pkg = adapters.get(id)
  if (!pkg || pkg.name !== '@ivoraige/' + id + '-source' ||
      !/^\d+\.\d+\.\d+$/.test(pkg.version))
    throw new Error('Unknown plugin adapter')
  const source = join(import.meta.dirname, '..', 'plugins', id)
  const members = ['package.json', ...pkg.files]
  const seen = new Set()
  for (const file of members) {
    if (typeof file !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(file) ||
        seen.has(file.toLowerCase()) || !(await lstat(join(source, file))).isFile())
      throw new Error('Expected a unique regular adapter file: ' + file)
    seen.add(file.toLowerCase())
  }
  // Only the small, allowlisted JavaScript package is buffered.
  const bytes = await buffer(tar.c({ ...archiveOptions, cwd: source, gzip: true }, members))
  const name = 'ivoraige-' + id + '-adapter-' + pkg.version + '.tar.gz'
  if (output) await writeFile(join(output, name), bytes, { flag: 'wx' })
  return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

async function main() {
  const { values } = parseArgs({ options: {
    manifest: { type: 'string' }, output: { type: 'string' }, adapter: { type: 'string' },
  } })
  if (values.adapter && !values.manifest && values.output) {
    const asset = await packPluginAdapter({ id: values.adapter, output: resolve(values.output) })
    console.log(JSON.stringify(asset))
    return
  }
  if (values.adapter || !values.manifest || !values.output)
    throw new Error('Usage: node scripts/build-plugin-delivery.mjs --manifest <components-manifest.json> --output <new directory> or --adapter <id> --output <directory>')
  const manifest = await loadManifest(values.manifest)
  const component = findComponent(manifest, { id: contract.id, version: contract.version, platform: 'win32', arch: 'x64' })
  if (manifest.components.length !== 1 || component.adapter || !component.assets ||
      component.protocolVersion !== contract.protocolVersion)
    throw new Error('Expected one matching engine and assets pair without an adapter')

  const output = resolve(values.output)
  if (existsSync(output)) throw new Error('Plugin output must be a new directory')
  const stage = await mkdtemp(join(dirname(output), '.ivoraige-plugin-'))
  try {
    component.adapter = await packPluginAdapter({ id: component.id, output: stage })
    const inputs = [component.package, component.assets]
    const names = [component.adapter.name, ...inputs.map(item => item.name)]
    if (new Set(names.map(name => name.toLowerCase())).size !== names.length)
      throw new Error('Duplicate plugin archive name')
    for (const descriptor of inputs) {
      const path = join(dirname(values.manifest), descriptor.name)
      if (!(await lstat(path)).isFile()) throw new Error('Expected a regular component archive')
      await stageLocal(path, join(stage, descriptor.name), descriptor)
    }
    await writeFile(join(stage, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
    // One local import file, without recompressing the engine and models.
    const bundle = 'ivoraige-' + component.id + '-' + pkg.version + '-win32-x64.tar'
    await pipeline(tar.c({ ...archiveOptions, cwd: stage }, [MANIFEST_NAME, ...names]),
      createWriteStream(join(stage, bundle), { flags: 'wx' }))
    if (existsSync(output)) throw new Error('Plugin output must be a new directory')
    await rename(stage, output)
  } catch (error) {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}

if (import.meta.main) await main()
