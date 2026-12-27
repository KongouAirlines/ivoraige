import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import * as tar from 'tar'
import { valid } from 'semver'
import { KernelError } from './errors.mjs'

export const MANIFEST_NAME = 'components-manifest.json'
const MAX_MANIFEST_BYTES = 1024 * 1024
const HASH = /^[0-9a-f]{64}$/i
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// Archive names include the exact SemVer build metadata, e.g. 0.7.1+ivoraige.3.
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9.+_-]*\.tar\.gz$/
const validVersion = value => typeof value === 'string' &&
  /^[0-9][A-Za-z0-9.+-]*$/.test(value) && valid(value) !== null
const DEFAULT_REPOSITORY = 'KongouAirlines/ivoraige'

const invalid = message => new KernelError('INVALID_ARGUMENT', message)
const upstream = message => new KernelError('UPSTREAM_FAILURE', message)

export function repositoryPath(repository = DEFAULT_REPOSITORY) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw invalid('repository must be an owner/repository pair')
  }
  return repository
}

export function validateManifest(value) {
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.components)) {
    throw invalid('Component manifest requires schemaVersion 1 and components')
  }
  const keys = new Set()
  const components = value.components.map((item, index) => {
    if (!item || typeof item !== 'object') throw invalid(`Invalid component at index ${index}`)
    for (const field of ['id', 'platform', 'arch']) {
      if (typeof item[field] !== 'string' || !SAFE_NAME.test(item[field])) {
        throw invalid(`Invalid component ${field} at index ${index}`)
      }
    }
    if (!validVersion(item.version)) throw invalid(`Invalid component semver at index ${index}`)
    if (item.protocolVersion !== 1) throw invalid(`Unsupported component protocol at index ${index}`)
    const key = [item.id, item.platform, item.arch].join('/')
    if (keys.has(key)) throw invalid(`Only one component version is allowed for ${key}`)
    keys.add(key)
    for (const label of ['package', 'assets', 'adapter']) {
      const asset = item[label]
      if (label !== 'package' && asset === undefined) continue
      if (!asset || typeof asset.name !== 'string' || !ASSET_NAME.test(asset.name) ||
          !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
          typeof asset.sha256 !== 'string' || !HASH.test(asset.sha256)) {
        throw invalid(`Invalid ${label} asset for ${key}`)
      }
    }
    return structuredClone(item)
  })
  return { schemaVersion: 1, components }
}

function requestHeaders(accept) {
  const headers = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ivoraige-components' }
  return headers
}

async function githubFailure(response, subject) {
  const { status, headers } = response
  if (status === 401) return upstream(`${subject} failed (HTTP 401): use an official public release or a local package`)
  if (status === 404) return upstream(`${subject} failed (HTTP 404): check the repository and release version and whether the release is public`)
  if (status === 403 || status === 429) {
    let limited = status === 429 || headers.get('x-ratelimit-remaining') === '0' ||
      headers.has('retry-after')
    if (!limited) {
      try {
        const body = await response.json()
        limited = /rate limit|abuse detection|too many requests/i.test(body?.message ?? '')
      } catch { /* A body is not required for status handling. */ }
    }
    if (limited) return upstream(`${subject} failed (HTTP ${status}): GitHub rate limit reached; retry later`)
    return upstream(`${subject} failed (HTTP 403): GitHub denied access; check whether the release is public`)
  }
  return upstream(`${subject} failed (HTTP ${status})`)
}

function assertGitHubApi(url) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.github.com' || parsed.username || parsed.password) {
    throw invalid('Component API request must use api.github.com over HTTPS')
  }
}

async function fetchChecked(fetcher, url, options, signal) {
  let response
  try { response = await fetcher(url, { ...options, signal, redirect: 'manual' }) } catch (error) {
    if (signal?.aborted) throw error
    throw upstream('Component request failed; check the network or proxy and retry')
  }
  return response
}

async function followAsset(fetcher, url, signal) {
  assertGitHubApi(url)
  let redirected = false
  let response = await fetchChecked(fetcher, url,
    { headers: requestHeaders('application/octet-stream') }, signal)
  for (let hops = 0; hops < 5 && response.status >= 300 && response.status < 400; hops++) {
    const location = response.headers.get('location')
    if (!location) throw upstream('Component asset redirect lacks a location')
    const next = new URL(location, url)
    if (next.protocol !== 'https:' || next.username || next.password) {
      throw upstream('Component asset redirect is not a safe HTTPS URL')
    }
    // GitHub may send signed URLs to a separate host. Never forward credentials.
    response.body?.cancel().catch(() => {})
    redirected = true
    url = next.href
    response = await fetchChecked(fetcher, url,
      { headers: { 'User-Agent': 'ivoraige-components' } }, signal)
  }
  if (!response.ok || response.status >= 300) {
    if (redirected) throw upstream(`Component asset download link failed (HTTP ${response.status}); retry to obtain a fresh link or install the package locally`)
    throw await githubFailure(response, 'Component asset request')
  }
  return response
}

export async function fetchRelease(fetcher, repository, releaseTag, signal) {
  repository = repositoryPath(repository)
  if (typeof releaseTag !== 'string' || !releaseTag.trim()) throw invalid('releaseTag is required for remote catalog')
  const url = `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(releaseTag)}`
  const response = await fetchChecked(fetcher, url,
    { headers: requestHeaders('application/vnd.github+json') }, signal)
  if (!response.ok) throw await githubFailure(response, 'Component release request')
  const release = await response.json()
  if (!Array.isArray(release.assets)) throw upstream('Component release has no assets')
  return release
}

export async function downloadAsset(fetcher, repository, asset, path, signal, expected, onProgress) {
  const url = `https://api.github.com/repos/${repositoryPath(repository)}/releases/assets/${asset.id}`
  const response = await followAsset(fetcher, url, signal)
  if (!response.body) throw upstream('Component asset response is empty')
  const hash = createHash('sha256')
  let size = 0
  let nextProgress = 0
  const limit = expected?.size ?? MAX_MANIFEST_BYTES
  const meter = new Transform({ transform(chunk, _encoding, callback) {
    size += chunk.length
    if (size > limit) return callback(upstream('Component asset exceeds manifest size'))
    hash.update(chunk)
    if (onProgress && size >= nextProgress) {
      onProgress(size)
      nextProgress = size + 4 * 1024 ** 2
    }
    callback(null, chunk)
  } })
  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(path, { flags: 'wx' }),
      { signal })
  } catch (error) {
    if (signal?.aborted || error instanceof KernelError || error.code === 'ENOSPC') throw error
    throw upstream('组件下载或写入中断，请检查网络、代理和磁盘权限后重试。也可从同一 Release 下载完整归档后选择本地安装。')
  }
  const digest = hash.digest('hex')
  onProgress?.(size)
  if (expected && (size !== expected.size || digest !== expected.sha256.toLowerCase())) {
    throw upstream(`Component asset ${asset.name} failed size or SHA-256 verification`)
  }
  return { size, sha256: digest }
}

export async function loadManifest(path) {
  const info = await stat(path)
  if (info.size > MAX_MANIFEST_BYTES) throw invalid('Component manifest is too large')
  return validateManifest(JSON.parse(await readFile(path, 'utf8')))
}

export function findComponent(manifest, { id = 'babeldoc', version, platform = process.platform,
  arch = process.arch } = {}) {
  const matches = manifest.components.filter(row => row.id === id && row.platform === platform &&
    row.arch === arch && (version === undefined || row.version === version))
  if (matches.length !== 1) throw new KernelError('NOT_FOUND',
    matches.length ? 'Component manifest must contain one version per platform and architecture' :
      `No ${id} component matches ${platform}/${arch}${version ? ` version ${version}` : ''}`)
  return matches[0]
}

export function findAsset(release, descriptor) {
  const match = release.assets.filter(row => row.name === descriptor.name)
  if (match.length !== 1 || !Number.isSafeInteger(match[0].id)) {
    throw upstream(`Release asset ${descriptor.name} is missing or duplicated`)
  }
  if (match[0].size !== descriptor.size) throw upstream(`Release asset ${descriptor.name} has an unexpected size`)
  return match[0]
}

export function inside(root, member) {
  if (typeof member !== 'string' || !member || isAbsolute(member) || member.includes('\\') ||
      member.includes(':') || member.includes('\0') ||
      member.split('/').some(part => part === '..' || part === '')) throw invalid('Unsafe component path')
  const target = resolve(root, member)
  const rel = relative(root, target)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) throw invalid('Unsafe component path')
  return target
}

export async function extractVerifiedArchive(archive, stage, signal, { assetsOnly = false, bundle = false } = {}) {
  await mkdir(stage, { recursive: true })
  let total = 0
  let entries = 0
  let violation
  const names = new Set()
  await tar.x({ file: archive, cwd: stage, strict: true, preservePaths: false,
    filter: (path, entry) => {
      if (violation) return false
      try {
        if (signal?.aborted) throw signal.reason ?? new Error('Canceled')
        const member = path.replace(/^\.\//, '').replace(/\/$/, '')
        if (member && member !== '.') inside(stage, member)
        else if (entry.type !== 'Directory') throw invalid('Unsafe component path')
        if (bundle) {
          if (entry.type !== 'File' || (member !== MANIFEST_NAME && !ASSET_NAME.test(member)) ||
              names.has(member.toLowerCase()) || names.size >= 4)
            throw invalid('A plugin bundle must contain one manifest and three distinct archives')
          names.add(member.toLowerCase())
        }
        if (assetsOnly && member && member !== '.' && member !== 'assets' &&
            !member.startsWith('assets/')) throw invalid('Component assets archive contains a non-assets path')
        if (!['File', 'Directory'].includes(entry.type)) throw invalid('Component archive contains a link or special file')
        entries++
        total += entry.size ?? 0
        if (entries > 100_000 || total > 8 * 1024 ** 3) throw invalid('Component archive exceeds extraction limits')
        return true
      } catch (error) { violation = error; return false }
    } })
  if (violation) throw violation
  if (bundle && names.size !== 4) throw invalid('Incomplete plugin bundle')
}

export async function inspectComponent(root, expected) {
  const config = JSON.parse(await readFile(join(root, 'component.json'), 'utf8'))
  for (const field of ['id', 'platform', 'arch']) {
    if (typeof config[field] !== 'string' || !SAFE_NAME.test(config[field])) {
      throw invalid(`Invalid installed component ${field}`)
    }
  }
  if (!validVersion(config.version)) throw invalid('Invalid installed component semver')
  for (const field of ['id', 'version', 'platform', 'arch', 'protocolVersion']) {
    if (config[field] !== expected[field]) throw invalid(`Installed component ${field} differs from release manifest`)
  }
  if (config.id !== 'babeldoc' || config.protocolVersion !== 1 ||
      typeof config.command !== 'string' || !Array.isArray(config.args) ||
      config.args.some(arg => typeof arg !== 'string') ||
      !config.modelDirs || typeof config.modelDirs !== 'object') {
    throw invalid('Invalid BabelDOC component.json')
  }
  const command = inside(root, config.command)
  if (!(await lstat(command)).isFile()) throw invalid('Component command is not a file')
  const modelDirs = {}
  for (const [key, value] of Object.entries(config.modelDirs)) {
    if (!SAFE_NAME.test(key) || typeof value !== 'string') throw invalid('Invalid component model directory')
    const path = inside(root, value)
    // Missing model assets are allowed; BabelDOC can manage its own cache.
    modelDirs[key] = path
  }
  return { command, args: config.args, modelDirs, root,
    id: config.id, version: config.version, platform: config.platform, arch: config.arch,
    protocolVersion: config.protocolVersion }
}
