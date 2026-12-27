// SPDX-License-Identifier: MIT
// Both delivery paths prepare the same verified archives. Neither registers
// a plugin, writes a DSH selection or launches an engine during extraction.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform, Writable } from 'node:stream'
import { KernelError } from './errors.mjs'
import { downloadAsset, extractVerifiedArchive, fetchRelease, findAsset,
  loadManifest, MANIFEST_NAME } from './component-package.mjs'

export async function loadComponentRelease({ directory, releaseTag, pluginRelease, repository, fetcher }, signal) {
  if (!releaseTag) throw new KernelError('COMPONENT_MISSING', 'No official public component catalog is configured')
  if (pluginRelease && releaseTag !== pluginRelease.tag)
    throw new KernelError('INVALID_ARGUMENT', 'Use the published plugin release for this build')
  const release = await fetchRelease(fetcher, repository, releaseTag, signal)
  const manifestAsset = release.assets.find(asset => asset.name === MANIFEST_NAME)
  if (!manifestAsset || !Number.isSafeInteger(manifestAsset.id) ||
      !Number.isSafeInteger(manifestAsset.size) || manifestAsset.size > 1024 * 1024) {
    throw new KernelError('UPSTREAM_FAILURE', 'Component release lacks a valid components-manifest.json asset')
  }
  const temporary = await mkdtemp(join(directory, '.catalog-'))
  try {
    const path = join(temporary, MANIFEST_NAME)
    const { sha256 } = await downloadAsset(fetcher, repository, manifestAsset, path, signal)
    if (pluginRelease && sha256 !== pluginRelease.sha256)
      throw new KernelError('UPSTREAM_FAILURE', 'Plugin manifest does not match this build')
    return { release, manifest: await loadManifest(path) }
  } finally { await rm(temporary, { recursive: true, force: true }) }
}

export async function stageLocal(path, destination, descriptor, signal) {
  const hash = createHash('sha256')
  let size = 0
  const meter = new Transform({ transform(chunk, _encoding, callback) {
    size += chunk.length
    if (size > descriptor.size) return callback(new KernelError('INVALID_ARGUMENT',
      `Local asset ${descriptor.name} exceeds its declared size`))
    hash.update(chunk)
    callback(null, chunk)
  } })
  // Bundled archives have already landed in a private staging directory.
  const output = destination ? createWriteStream(destination, { flags: 'wx' }) :
    new Writable({ write(_bytes, _encoding, done) { done() } })
  await pipeline(createReadStream(path, { signal }), meter, output, { signal })
  if (size !== descriptor.size || hash.digest('hex') !== descriptor.sha256.toLowerCase()) {
    throw new KernelError('INVALID_ARGUMENT', `Local asset ${descriptor.name} failed SHA-256 verification`)
  }
}

export async function stageComponent({ stage, component, manifestPath, release, repository,
  fetcher, signal, progress = () => {}, includeAdapter = false, bundled = false }) {
  const archives = [['package', component.package], ['assets', component.assets]]
  if (includeAdapter) archives.unshift(['adapter', component.adapter])
  for (const [label, descriptor] of archives) {
    if (!descriptor) continue
    if (signal?.aborted) throw signal.reason ?? new Error('Canceled')
    const display = { adapter: '插件', package: '组件', assets: '资源' }[label]
    progress(`正在校验${display}包`, { phase: 'checking' })
    const local = manifestPath && join(dirname(manifestPath), descriptor.name)
    const archive = bundled ? local : join(stage, label + '.tar.gz')
    if (local) await stageLocal(local, bundled ? null : archive, descriptor, signal)
    else await downloadAsset(fetcher, repository, findAsset(release, descriptor),
      archive, signal, descriptor, bytes => progress(
        `${display}下载与校验：${(bytes / 1024 ** 2).toFixed(1)} / ${(descriptor.size / 1024 ** 2).toFixed(1)} MiB`,
        { phase: 'downloading', bytes, totalBytes: descriptor.size }))
    progress(`正在解压${display}包`, { phase: 'unpacking' })
    await extractVerifiedArchive(archive, join(stage, label === 'adapter' ? 'adapter' : 'root'), signal,
      { assetsOnly: label === 'assets' })
    await rm(archive)
  }
  return join(stage, 'root')
}
