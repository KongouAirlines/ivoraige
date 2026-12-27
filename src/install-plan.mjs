// SPDX-License-Identifier: MIT
import { windowsComponentFiles } from './host-artifacts.mjs'

const required = windowsComponentFiles()
const entryIds = ['web', 'desktop', 'tray']
const sized = (n, limit) => Number.isSafeInteger(n) && n > 0 && n <= limit
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key))
const switches = value => exact(value, entryIds) && entryIds.every(id => typeof value[id] === 'boolean')

function numericVersion(value, count) {
  if (typeof value !== 'string') return false
  const parts = value.split('.')
  return parts.length === count && parts.every(part => /^(0|[1-9]\d{0,7})$/.test(part))
}

function check(ok, detail) {
  if (!ok) throw new Error('Invalid component manifest: ' + detail)
}

function archives({ web, desktop, tray }) {
  const ids = ['runtime', 'cli']
  if (web || desktop) ids.push('pages')
  if (desktop) ids.push('desktop')
  if (tray) ids.push('tray')
  return ids
}

// The allowed trees are disjoint. Shared pages belong to neither individual entry.
function extraFile(id, path) {
  if (id === 'pages') return path.startsWith('app/dist/web/')
  return id === 'cli' && /^app\/(?:(?:src|node_modules|docs)\/|(?:README(?:\.zh-CN)?|THIRD_PARTY|CONTRIBUTING|SECURITY)\.md$)/.test(path)
}

function safePart(part) {
  return part.length > 0 && part.length <= 255 && !/[\x00-\x1f<>:"\\|?*]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part)
}

function archiveSize(id, asset, version) {
  check(exact(asset, ['file', 'bytes', 'sha256', 'files']) &&
    asset.file === 'ivoraige-' + version + '-win32-x64-' + id + '.tgz' &&
    Array.isArray(asset.files) && asset.files.length <= 100_000, id + ' archive')

  const missing = new Set(required[id])
  const paths = new Set()
  let total = 0
  for (const member of asset.files) {
    check(exact(member, ['path', 'bytes']) ||
      (exact(member, ['path', 'bytes', 'sha256']) && digest(member.sha256)), id + ' member')
    const { path, bytes } = member
    check(typeof path === 'string' && path.length <= 32767 && path.split('/').every(safePart), id + ' path')
    const key = path.toUpperCase()
    check(!paths.has(key), id + ' duplicate path')
    paths.add(key)
    const mandatory = missing.delete(path)
    check(mandatory || extraFile(id, path), id + ' file outside its component')
    check(Number.isSafeInteger(bytes) && bytes >= (mandatory ? 1 : 0), id + ' file size')
    total += bytes
    check(total <= 2 * 1024 ** 3, id + ' expanded size')
  }
  // Reject file/directory conflicts regardless of archive order.
  for (const path of paths) {
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1))
      check(!paths.has(path.slice(0, i)), id + ' file/directory conflict')
  }
  check(missing.size === 0, id + ' missing ' + missing.values().next().value)
  return total
}

function checkWebView2(asset, offline) {
  check(exact(asset, ['file', 'bytes', 'sha256', 'kind', 'version']) &&
    typeof asset.file === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.exe$/i.test(asset.file) && safePart(asset.file) &&
    numericVersion(asset.version, 4) && asset.kind === (offline ? 'standalone' : 'bootstrapper'), 'WebView2 installer')
}

// The caller authenticates the signed bytes. Check their purpose and layout before use.
function inspect(manifest, { offline = false, version, now = Date.now() }) {
  check(typeof offline === 'boolean' &&
    exact(manifest, ['product', 'format', 'version', 'platform', 'arch', 'entries', 'assets', offline ? 'offline' : 'expires']) &&
    manifest.product === 'ivoraige' && manifest.format === 2 && manifest.platform === 'win32' && manifest.arch === 'x64',
    'identity or purpose')
  check(numericVersion(manifest.version, 3) && (version === undefined || version === manifest.version), 'version')
  check(offline ? manifest.offline === true : Number.isSafeInteger(now) &&
    Number.isSafeInteger(manifest.expires) && manifest.expires > now, 'offline flag or expiration')
  const { entries, assets } = manifest
  check(switches(entries) && record(assets), 'entries or assets')
  const ids = archives(entries)
  if (entries.desktop && Object.hasOwn(assets, 'webview2')) ids.push('webview2')
  check(exact(assets, ids), 'asset selection')
  const sizes = {}
  for (const id of ids) {
    const asset = assets[id]
    check(record(asset) && sized(asset.bytes, 512 * 1024 ** 2) && digest(asset.sha256), id + ' size or digest')
    if (id === 'webview2') checkWebView2(asset, offline)
    else sizes[id] = archiveSize(id, asset, manifest.version)
  }
  return sizes
}

export function validateManifest(manifest, options = {}) {
  inspect(manifest, options)
  return manifest
}

export function planInstallation({ manifest, selection, webview2Installed = false, local = {}, ...unknown }) {
  const sizes = inspect(manifest, { offline: manifest?.offline === true })
  const { entries, assets, version } = manifest
  if (selection === undefined) selection = { ...entries, web: entries.web && !entries.desktop }
  if (!switches(selection) || typeof webview2Installed !== 'boolean' || !record(local) || Object.keys(unknown).length)
    throw new Error('Invalid component selection')
  for (const id of entryIds) {
    if (selection[id] && !entries[id]) throw new Error('Use a package containing ' + id + ' or deselect it.')
  }
  const components = archives(selection)
  if (selection.desktop && !webview2Installed) {
    if (!assets.webview2) throw new Error('Install WebView2 first, use the full installer or deselect desktop.')
    components.push('webview2')
  }
  let bytes = 0, download = 0, installedBytes = 0
  for (const id of components) {
    const asset = assets[id]
    bytes += asset.bytes
    // The shared Microsoft runtime is outside the managed application tree.
    installedBytes += sizes[id] ?? 0
    // The online installer embeds the WebView2 bootstrapper. Its later runtime download is unknown.
    if (manifest.offline || id === 'webview2') continue
    if (local[id]?.bytes !== asset.bytes || local[id]?.sha256 !== asset.sha256)
      download += asset.bytes
  }
  return { version, selection: { ...selection }, components, bytes, download, installedBytes }
}
