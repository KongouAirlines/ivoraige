// SPDX-License-Identifier: MIT
// Build-time only. Use the already populated, locked Windows Cargo cache.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const target = 'x86_64-pc-windows-msvc'
const slint = 'LicenseRef-Slint-Royalty-free-2.0'
const text = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim()
const key = pkg => pkg.name + ' v' + pkg.version

// Cargo metadata can include optional renderers enabled by development dependencies.
// The normal tree keeps the code generators but excludes test and build-tool edges.
function cargo(feature, command, ...args) {
  const desktop = feature === 'desktop'
  const manifest = desktop ? 'desktop/Cargo.toml' : 'installer/Cargo.toml'
  const flags = desktop ? [] : ['--no-default-features', '--features', feature]
  return execFileSync('cargo', [command, '--manifest-path', manifest, '--locked', '--offline', ...flags, ...args], {
    cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  })
}

export function includedPackages(metadata, tree, feature = 'settings') {
  const names = new Set(tree.trim().split(/\r?\n/).map(row => row.split(' (')[0]))
  const packages = new Map()
  for (const pkg of metadata.packages) {
    const id = key(pkg)
    if (!names.has(id)) continue
    if (pkg.id === metadata.resolve.root) {
      names.delete(id)
      continue
    }
    if (!pkg.source?.startsWith('registry+') || !pkg.license || packages.has(id))
      throw new Error('Review Windows dependency ' + id)
    packages.set(id, pkg)
  }
  const crates = new Set([...packages.values()].map(pkg => pkg.name))
  const matches = feature === 'settings' ? crates.has('slint') :
    feature === 'desktop' ? crates.has('tauri') && crates.has('wry') :
    feature === 'maintenance' && crates.has('ed25519-dalek') && !crates.has('slint')
  if (packages.size !== names.size || !matches)
    throw new Error('Incomplete or unexpected ' + feature + ' dependency graph')
  return [...names].sort().map(id => packages.get(id))
}

// As with the JS bundle, use reviewed upstream copies only for exact versions
// whose published crates omit their repository's license files.
const apache = ['accesskit-APACHE.txt', 'LICENSE-APACHE']
const chromium = ['accesskit-chromium-BSD.txt', 'LICENSE.chromium']
const lyon = [['lyon-MIT.txt', 'LICENSE-MIT']]
const webview = [['webview2-rs-MIT.txt', 'LICENSE']]
// The MSVC binding links the loader statically, even without Evergreen media.
const sdk = 'https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47'
const fallback = new Map([
  ['alloc-stdlib v0.3.0', [['alloc-stdlib-BSD.txt', 'LICENSE']]],
  ['webview2-com v0.39.1', webview],
  ['webview2-com-sys v0.39.1', [...webview,
    ['WebView2-SDK-LICENSE.txt', sdk + '/License'], ['WebView2-SDK-NOTICE.txt', sdk + ' (NOTICE.txt)']]],
  ['webview2-com-macros v0.8.1', webview],
  // selectors/lib.rs declares MPL 2.0. The crate and repository omit a copy.
  ['selectors v0.38.0', [['MPL-2.0.txt', 'https://www.mozilla.org/MPL/2.0/']]],
  ['accesskit v0.25.2', [apache, chromium]], ['accesskit_consumer v0.39.3', [apache, chromium]],
  ['accesskit_windows v0.35.3', [apache, chromium]], ['accesskit_winit v0.34.3', [apache]],
  ['lyon_algorithms v1.0.22', lyon], ['lyon_geom v1.0.20', lyon],
  ['lyon_extra v1.1.0', lyon], ['lyon_path v1.0.19', lyon],
  ['clipboard-win v5.5.0', [['clipboard-win-BSL.txt', 'LICENSE']]],
  ['taffy v0.15.1', [['taffy-MIT.txt', 'LICENSE']]],
])

function documents(pkg) {
  const dir = dirname(pkg.manifest_path)
  const read = path => text(join(dir, path))
  const files = readdirSync(dir).filter(name => /^(?:licen[cs]e|copying|copyright|notice|authors|unlicense)/i.test(name))
  const docs = []
  for (const file of files.sort()) {
    if (file !== 'LICENSES') docs.push([file, read(file)])
    else {
      const licenses = pkg.license.includes(slint) ? [slint + '.md'] : readdirSync(join(dir, file)).sort()
      for (const name of licenses) docs.push([file + '/' + name, read(file + '/' + name)])
    }
  }
  if (fallback.has(key(pkg))) {
    const revision = JSON.parse(read('.cargo_vcs_info.json')).git.sha1
    if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Missing upstream revision for ' + key(pkg))
    if (pkg.name === 'selectors') docs.push(['MPL source code', 'https://github.com/servo/stylo/tree/' + revision + '/selectors'])
    for (const [local, file] of fallback.get(key(pkg))) {
      const url = file.startsWith('https:') ? file : pkg.repository + '/blob/' + revision + '/' + file
      docs.push([url, text(join(root, 'scripts/licenses/0.1.0', local))])
    }
  }
  if (!docs.some(([name]) => /licen[cs]e|copying|mozilla\.org\/MPL\//i.test(name)))
    throw new Error('Missing license for ' + key(pkg))
  if (pkg.name === 'tracing-core') docs.push(['src/spin/LICENSE', read('src/spin/LICENSE')])
  if (pkg.name === 'winit' || pkg.name === 'cursor-icon') {
    const file = pkg.name === 'winit' ? 'src/keyboard.rs' : 'src/lib.rs'
    const notice = read(file).match(/\/\/ This file contains [\s\S]+?END OF W3C SHORT NOTICE[^\n]*/)?.[0]
    if (!notice) throw new Error('Missing W3C notice for ' + key(pkg))
    docs.push([file, notice.replace(/^\/\/ ?/gm, '')])
  }
  // Some crates place the attribution only in source headers, including
  // AccessKit's Chromium and kurbo derivatives and Slint's authored files.
  const credits = new Set()
  const library = pkg.targets.find(target => target.kind.some(kind => ['lib', 'proc-macro'].includes(kind)))
  for (const entry of readdirSync(dirname(library?.src_path ?? pkg.manifest_path), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:rs|slint)$/.test(entry.name)) continue
    const header = readFileSync(join(entry.parentPath, entry.name), 'utf8').slice(0, 2048)
    for (const [, line] of header.matchAll(/^\/\/ ((?:Copyright |SPDX-FileCopyrightText: )[^\r\n]+)/gm))
      credits.add(line.trim().replace(/ See the(?: COPYRIGHT)?$/, ''))
  }
  if (credits.size) docs.push(['Source attributions', [...credits].sort().join('\n')])
  return docs
}

export function windowsNotices(packages, feature = 'settings') {
  const sections = ['ivoraige Windows ' + feature + ' | ' + target,
    'Normal Cargo dependencies, including code generators. Matching texts share a numbered reference.']
  if (feature === 'settings') sections.push('The settings window uses the Slint royalty-free desktop license. See Help > About ivoraige.')
  const texts = new Map()
  for (const pkg of packages) {
    const license = pkg.license.includes(slint) ? slint : pkg.license
    const lines = [key(pkg) + ' (' + license + ')', 'https://crates.io/crates/' + pkg.name + '/' + pkg.version]
    for (const [source, body] of documents(pkg)) {
      if (!body) throw new Error('Empty notice for ' + key(pkg))
      if (!texts.has(body)) texts.set(body, texts.size + 1)
      lines.push('  [' + texts.get(body) + '] ' + source)
    }
    sections.push(lines.join('\n'))
  }
  for (const [body, number] of texts) sections.push('[' + number + ']\n' + body)
  return sections.join('\n\n') + '\n'
}

export function windowsPackages(feature) {
  const metadata = JSON.parse(cargo(feature, 'metadata', '--format-version', '1', '--filter-platform', target))
  const tree = cargo(feature, 'tree', '--target', target, '--edges', 'normal', '--prefix', 'none', '--format', '{p}')
  return includedPackages(metadata, tree, feature)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const feature = process.argv[2]
  if (!['settings', 'desktop'].includes(feature)) throw new Error('Specify settings or desktop')
  const packages = windowsPackages(feature)
  const notices = windowsNotices(packages, feature)
  const folder = feature === 'desktop'
    ? resolve(process.env.CARGO_TARGET_DIR ?? join(root, 'desktop/target'), 'release') : join(root, 'dist/tray')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, feature.toUpperCase() + '-NOTICES.txt'), notices)
  console.log('Windows ' + feature + ' notices for ' + packages.length + ' crates')
}
