// SPDX-License-Identifier: MIT
// The catalog names a compatible adapter package. Only DSH activates the
// verified copy installed in the user profile. Engines stay outside
// node_modules, so profile snapshots never copy the models.
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { KernelError } from './errors.mjs'
import { extractVerifiedArchive, findComponent, inspectComponent, loadManifest, MANIFEST_NAME, repositoryPath } from './component-package.mjs'
import { loadComponentRelease, stageComponent } from './component-stage.mjs'
import { managePlugins } from './plugin-install.mjs'
import { readPluginManifest } from './plugin-ownership.mjs'

const sources = new Map([
  ['babeldoc', { name: '@ivoraige/babeldoc-source', directory: 'pdf',
    adapterVersion: '0.1.1', version: '0.7.1+ivoraige.3' }],
])

const fail = (code, message) => { throw new KernelError(code, message) }
function sourceFor(id) {
  const source = sources.get(id)
  if (!source) fail('COMPONENT_MISSING', 'No compatible plugin package is available for this entry')
  return source
}

function selection(profile, name) {
  return {
    dependency: profile.dependencies?.[name],
    enabled: profile.dsh?.profile?.bundles?.includes(name) ?? false,
    delivery: profile.ivoraige?.deliveries?.[name],
  }
}

async function adapterContract(id, source, path) {
  const pkg = await readPluginManifest(path)
  const component = pkg.ivoraige?.component
  if (pkg.name !== source.name || pkg.version !== source.adapterVersion ||
      component?.id !== id || component.version !== source.version ||
      !Array.isArray(component.modelDirs) || !Array.isArray(pkg.files))
    fail('COMPONENT_MISSING', 'The adapter does not match the selected plugin')
  return { pkg, component }
}

// Build metadata is significant (SemVer ordering alone equates .2 and .3).
// Neither archive paths nor a random slot affect replay after reinstallation.
function identity(pkg, component) {
  const digests = [component.adapter, component.package, component.assets].map(asset => asset.sha256.toLowerCase())
  return createHash('sha256').update(JSON.stringify([pkg.name, pkg.version, component.version,
    component.protocolVersion, component.platform, component.arch, ...digests])).digest('hex')
}

async function inspectRuntime(root, component) {
  const runtime = await inspectComponent(root, { ...component, platform: process.platform, arch: process.arch })
  for (const name of component.modelDirs) {
    const path = runtime.modelDirs[name]
    if (!path || !(await lstat(path)).isDirectory())
      fail('COMPONENT_MISSING', 'The plugin resource archive is incomplete')
  }
  return runtime
}

async function runtimeRoot(directory) {
  const root = join(directory, '.plugin-runtimes')
  await mkdir(root, { recursive: true })
  if (!(await lstat(root)).isDirectory()) fail('INVALID_ARGUMENT', 'Plugin resources need a real directory')
  return root
}

// This observation reads the DSH manifest. It does not start an engine,
// enumerate archives, copy the profile or contend with its live readers.
export async function pluginDeliveryStatus({ id, directory }) {
  const source = sourceFor(id)
  const { dependency, enabled, delivery } = selection(await readPluginManifest(directory), source.name)
  return {
    id, name: source.name, installed: Boolean(dependency), enabled: Boolean(dependency && enabled),
    managed: Boolean(dependency && delivery),
    ...(delivery && { version: delivery.version, adapterVersion: delivery.adapterVersion, deliveryId: delivery.deliveryId }),
  }
}

// Preparation can run while the workbench owns a shared profile lease.
// A stopped host calls apply(). Call dispose() after cancellation or completion.
export async function preparePluginDelivery({ id, action, directory, storePath, manifestPath,
  releaseTag, repository, fetcher = fetch, signal, progress } = {}) {
  const source = sourceFor(id)
  if (!['install', 'enable', 'disable', 'remove'].includes(action))
    fail('INVALID_ARGUMENT', 'Unsupported plugin operation')
  if (typeof directory !== 'string' || !directory.trim() || typeof storePath !== 'string' || !storePath.trim())
    fail('INVALID_ARGUMENT', 'The plugin needs its profile and document store locations')
  signal?.throwIfAborted()
  directory = resolve(directory)
  storePath = resolve(storePath)
  const name = source.name
  const before = selection(await readPluginManifest(directory), name)
  if (before.dependency && !before.delivery)
    fail('CONFLICT', 'This package is managed separately in your profile. Use its original manager.')
  if (!before.dependency && action !== 'install')
    fail('COMPONENT_MISSING', 'Plugin is not installed')

  let stage, packageDirectory, extracted, destination, delivery, config
  const dispose = async () => {
    if (stage) await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    stage = undefined
  }
  try {
    if (action === 'install') {
      if (manifestPath !== undefined && (typeof manifestPath !== 'string' || !manifestPath.trim()))
        fail('INVALID_ARGUMENT', 'Expected the local components manifest path')
      await mkdir(directory, { recursive: true })
      directory = await realpath(directory)
      const resources = await runtimeRoot(directory)
      stage = await mkdtemp(join(resources, '.prepare-'))
      const bundled = /\.tar$/i.test(manifestPath ?? '')
      if (bundled) {
        const input = join(stage, 'bundle')
        await extractVerifiedArchive(manifestPath, input, signal, { bundle: true })
        manifestPath = join(input, MANIFEST_NAME)
      }
      repository = repositoryPath(repository)
      const { manifest, release } = manifestPath ? { manifest: await loadManifest(manifestPath) } :
        await loadComponentRelease({ directory: stage, releaseTag, repository, fetcher }, signal)
      const component = findComponent(manifest, { id, version: source.version })
      if (!component.adapter || !component.assets)
        fail('COMPONENT_MISSING', 'The adapter, engine and matching resources are all required')
      extracted = await stageComponent({ stage, component, manifestPath, release,
        repository, fetcher, signal, progress, includeAdapter: true, bundled })
      packageDirectory = join(stage, 'adapter')
      const { pkg, component: contract } = await adapterContract(id, source, packageDirectory)
      if (component.protocolVersion !== contract.protocolVersion)
        fail('PRECONDITION_FAILED', 'The plugin and runtime protocols do not match')
      const runtime = await inspectRuntime(extracted, contract)
      const deliveryId = identity(pkg, component)
      const slot = randomUUID()
      delivery = { id, adapterVersion: pkg.version, version: component.version, slot, deliveryId }
      destination = join(resources, slot)
      const relocate = path => join(destination, relative(extracted, path))
      config = {
        directory: join(dirname(storePath), source.directory), command: relocate(runtime.command),
        args: runtime.args, deliveryId,
        modelDirs: Object.fromEntries(Object.entries(runtime.modelDirs).map(([key, path]) => [key, relocate(path)])),
      }
    }
    signal?.throwIfAborted()
  } catch (error) {
    await dispose()
    throw error
  }

  async function beforeChange(profile, actualName, stagedSource) {
    if (actualName !== name || JSON.stringify(selection(profile, name)) !== JSON.stringify(before))
      fail('CONFLICT', 'Plugin selection changed. Refresh and retry.')
    if (action === 'install') {
      if (!stage) fail('PRECONDITION_FAILED', 'Plugin preparation has expired')
      const marker = { slot: delivery.slot, deliveryId: delivery.deliveryId, adapter: basename(stagedSource) }
      await writeFile(join(extracted, '.ivoraige-delivery'), JSON.stringify(marker), { flag: 'wx' })
      await rename(extracted, destination)
    } else if (action === 'enable') {
      const { pkg, component } = await adapterContract(id, source, join(directory, 'node_modules', name))
      const { slot, adapterVersion, version } = before.delivery
      if (!/^[0-9a-f-]{36}$/.test(slot) || adapterVersion !== pkg.version || version !== component.version)
        fail('PRECONDITION_FAILED', 'The installed plugin needs a compatible program or a new installation')
      await inspectRuntime(join(await runtimeRoot(directory), slot), component)
    }
  }
  return {
    id, action, dispose,
    apply: () => managePlugins({ directory, action, name, storePath, delivery, beforeChange, signal,
      ...(action === 'install' && { packageDirectory, config }) }),
  }
}

export async function managePluginDelivery(options) {
  const prepared = await preparePluginDelivery(options)
  try { return await prepared.apply() } finally { await prepared.dispose() }
}
