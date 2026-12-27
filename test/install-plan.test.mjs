// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import { evergreenText, setupUrl, wizardInput } from '../scripts/build-windows-installer.mjs'
import webview from '../scripts/windows-webview2.json' with { type: 'json' }
import { applicationEntryFiles, shellLauncherFiles, windowsComponentFiles } from '../src/host-artifacts.mjs'
import { planInstallation, validateManifest } from '../src/install-plan.mjs'

const entries = (web, desktop, tray) => ({ web, desktop, tray })

test('the two x64 wizards share selection predicates but only the offline EXE contains program archives', () => {
  for (const offline of [false, true]) {
    const manifest = release({ offline })
    const kind = offline ? 'standalone' : 'bootstrapper'
    const { source, ...pin } = webview[kind]
    manifest.assets.webview2 = { ...pin, kind }
    const url = 'https://software.example/releases/current.json'
    const { files, config, code, embedded } = wizardInput(manifest, url, 8400, 400, 900)
    assert.equal(embedded.filter(file => file.endsWith('.tgz')).length, offline ? 5 : 0)
    assert.equal(embedded.filter(file => file.includes('-runtime.tgz')).length, Number(offline))
    assert.ok(embedded.includes(pin.file))
    assert.match(config, /#define HasWebView2 1/)
    assert.match(files, /DestName: "worker.exe"; Flags: dontcopy/)
    assert.ok(!files.includes('node.exe'))
    assert.equal((code.match(/FetchSetupFile\(/g) ?? []).length, offline ? 0 : 6)
    assert.match(code, /if \(Web or Desktop\) then (?:FetchSetupFile|StageSetupFile)\(.*-pages\.tgz'/)
    assert.match(code, /if Tray then (?:FetchSetupFile|StageSetupFile)\(.*-tray\.tgz'/)
    assert.equal((code.match(/-pages\.tgz'\);/g) ?? []).length, 1)
    assert.ok(code.includes(offline ? 'Download := 0;' : "Download := PendingDownload('catalog', 'current.json', 400);"))
    assert.equal((code.match(/PendingDownload\(/g) ?? []).length, offline ? 0 : 6)
    if (!offline) for (const id of ['catalog', 'runtime', 'cli', 'pages', 'desktop', 'tray']) {
      assert.ok(code.includes("PendingDownload('" + id + "', "))
      assert.ok(code.includes("FetchSetupFile('" + id + "', "))
    }
    assert.ok(code.includes('if Desktop then Installed := Installed + 900;'))
    assert.equal(code.includes('https://software.example/releases/current.json'), !offline)
  }
})

test('a CLI-only setup has no GUI payload, dependency or switch', () => {
  const cli = release({ offline: true, desktop: false, web: false, tray: false })
  const { config, files, embedded } = wizardInput(cli, '', 0)
  assert.equal(embedded.filter(file => file.endsWith('.tgz')).length, 2)
  assert.doesNotMatch(files, /WebView2|-(pages|desktop|tray)\.tgz/i)
  assert.equal((config.match(/#define Has\w+ 0/g) ?? []).length, 4)
})

test('the wizard rejects unknown runtimes, unreviewed terms and unsafe download locations', () => {
  assert.throws(() => wizardInput(release({ offline: true }), '', 1), /WebView2/)
  assert.throws(() => evergreenText({ source: 'unknown' }), /Microsoft/)
  for (const channel of ['http://host/current.json', 'file:///current.json', 'https://name@host/current.json',
    'https://host/current.json?q=1', 'https://host/current.json#frag', 'https://host/path'])
    assert.throws(() => setupUrl(channel, 'cli.tgz'))
  assert.throws(() => setupUrl('https://host/current.json', '../app.tgz'))
  assert.equal(setupUrl('http://127.0.0.1:19876/current.json', 'part.tgz'), 'http://127.0.0.1:19876/part.tgz')
})

function release({ offline = false, web = true, desktop = true, tray = true, webview2 = desktop } = {}) {
  const assets = {}
  for (const [id, names] of Object.entries(windowsComponentFiles())) {
    if ((id === 'pages' && !web && !desktop) || (id === 'desktop' && !desktop) || (id === 'tray' && !tray)) continue
    assets[id] = {
      file: 'ivoraige-0.1.0-win32-x64-' + id + '.tgz', bytes: 10, sha256: 'a'.repeat(64),
      files: names.map(path => ({ path, bytes: 100 })),
    }
  }
  if (webview2) assets.webview2 = {
    file: 'WebView2.exe', bytes: 50, sha256: 'b'.repeat(64), version: '1.3.329.19',
    kind: offline ? 'standalone' : 'bootstrapper',
  }
  return {
    product: 'ivoraige', format: 2, version: '0.1.0', platform: 'win32', arch: 'x64',
    entries: entries(web, desktop, tray), assets,
    ...(offline ? { offline: true } : { expires: Date.now() + 60_000 }),
  }
}

test('Windows archives preserve the native host, CLI, workbench and shell entry paths on any build host', () => {
  const { runtime, cli, pages, desktop, tray } = windowsComponentFiles()
  assert.deepEqual(runtime, ['runtime/node.exe', 'runtime/NODE-LICENSE.txt'])
  for (const file of [...applicationEntryFiles(), ...shellLauncherFiles(), 'src/app.mjs', 'src/mcp.mjs',
    'src/windows-launch.mjs', 'src/windows-installation.mjs',
    'dist/host/win32-x64/ivoraige.node', 'dist/dsh.mjs', 'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt',
    'package.json', 'package-lock.json', 'LICENSE', 'COPYING', 'COPYING.LESSER'])
    assert.ok(cli.includes('app/' + file), file)
  assert.deepEqual(pages, ['app/dist/web/index.html', 'app/dist/web/app.js', 'app/dist/web/app.css'])
  assert.deepEqual(desktop, ['app/dist/native/ivoraige-desktop.exe'])
  assert.deepEqual(tray, ['app/dist/tray/ivoraige-tray.exe', 'app/dist/tray/ivoraige-settings.exe',
    'app/dist/tray/LicenseRef-Slint-Royalty-free-2.0.md', 'app/dist/tray/SETTINGS-NOTICES.txt'])
})

test('all eight explicit combinations preserve entry intent and share one page archive', () => {
  const online = release(), offline = release({ offline: true })
  for (const web of [false, true]) for (const desktop of [false, true]) for (const tray of [false, true]) {
    const selection = entries(web, desktop, tray)
    const components = ['runtime', 'cli']
    if (web || desktop) components.push('pages')
    if (desktop) components.push('desktop')
    if (tray) components.push('tray')
    const installedBytes = components.reduce((n, id) => n + online.assets[id].files.length * 100, 0)
    const download = components.length * 10
    const bytes = download + (desktop ? 50 : 0)
    if (desktop) components.push('webview2')
    for (const manifest of [online, offline]) {
      assert.deepEqual(planInstallation({ manifest, selection }), {
        version: '0.1.0', selection, components, bytes, download: manifest.offline ? 0 : download, installedBytes,
      })
    }
  }
})

test('defaults come from offered entries, independent of shared page files and local cache', () => {
  for (const offline of [false, true]) {
    for (const web of [false, true]) for (const desktop of [false, true]) for (const tray of [false, true]) {
      const manifest = release({ offline, web, desktop, tray })
      assert.deepEqual(planInstallation({ manifest }).selection, entries(web && !desktop, desktop, tray))
    }
  }
  const manifest = release({ web: false, tray: false })
  assert.throws(() => planInstallation({ manifest, selection: entries(true, false, false) }), /containing web/)
  assert.throws(() => planInstallation({ manifest, selection: entries(false, false, true) }), /containing tray/)
})

test('missing WebView2 can be supplied by the system or avoided by changing the selection', () => {
  const manifest = release({ offline: true, webview2: false })
  assert.throws(() => planInstallation({ manifest }), /Install WebView2.*deselect desktop/)
  assert.deepEqual(planInstallation({ manifest, webview2Installed: true }).components,
    ['runtime', 'cli', 'pages', 'desktop', 'tray'])
  assert.deepEqual(planInstallation({ manifest, selection: entries(true, false, false) }).components,
    ['runtime', 'cli', 'pages'])
  const embedded = planInstallation({ manifest: release() })
  const installed = planInstallation({ manifest: release(), webview2Installed: true })
  assert.equal(embedded.download, installed.download)
  assert.equal(embedded.bytes, installed.bytes + 50)
  assert.equal(embedded.installedBytes, installed.installedBytes)
})

test('only verified matching asset sizes and digests reduce downloads', () => {
  const manifest = release()
  const local = {
    runtime: { bytes: 10, sha256: 'a'.repeat(64) },
    cli: { bytes: 11, sha256: 'a'.repeat(64) },
    pages: { bytes: 10, sha256: 'c'.repeat(64) },
    webview2: { bytes: 50, sha256: 'b'.repeat(64) },
  }
  const plan = planInstallation({ manifest, local })
  assert.equal(plan.bytes, 100)
  assert.equal(plan.download, 40)
  assert.equal(plan.installedBytes, planInstallation({ manifest }).installedBytes)
})

test('purpose, platform, version and expiration are bound to the requested release', () => {
  const online = release(), offline = release({ offline: true })
  assert.equal(validateManifest(online, { version: '0.1.0', now: online.expires - 1 }), online)
  assert.equal(validateManifest(offline, { offline: true, now: online.expires + 1 }), offline)
  assert.throws(() => validateManifest(online, { now: online.expires }), /expiration/)
  assert.throws(() => validateManifest(online, { version: '0.1.1' }), /version/)
  assert.throws(() => validateManifest(offline, { offline: false }))
  assert.throws(() => validateManifest(online, { offline: true }))
  for (const changes of [{ product: 'other' }, { format: 1 }, { arch: 'arm64' }, { platform: 'linux' },
    { version: '0.01.0' }, { version: '0.1.0-beta' }, { expires: Infinity }, { offline: false }, { mcp: true }])
    assert.throws(() => validateManifest({ ...online, ...changes }))
})

test('selection is explicit and excludes format 1 variants and business options', () => {
  const manifest = release()
  for (const selection of [null, {}, entries(1, true, true), { ...manifest.entries, mineru: false },
    { ...manifest.entries, mcp: true }, { variant: 'desktop' }]) {
    assert.throws(() => planInstallation({ manifest, selection }), /selection/)
    assert.throws(() => validateManifest({ ...manifest, entries: selection }))
  }
  assert.throws(() => planInstallation({ manifest, variant: 'web' }), /selection/)
  assert.throws(() => planInstallation({ manifest, webview2Installed: 'true' }), /selection/)
})

test('missing dependencies, unexpected assets and mismatched descriptors are rejected', () => {
  for (const id of ['runtime', 'cli', 'pages', 'desktop', 'tray']) {
    const manifest = release()
    delete manifest.assets[id]
    assert.throws(() => validateManifest(manifest))
  }
  for (const id of ['mineru', 'mcp', 'core', 'web']) {
    const manifest = release()
    manifest.assets[id] = manifest.assets.cli
    assert.throws(() => validateManifest(manifest))
  }
  for (const changes of [{ file: 'ivoraige-0.1.1-win32-x64-cli.tgz' }, { file: '../cli.tgz' },
    { bytes: -1 }, { bytes: 0 }, { bytes: 1.5 }, { bytes: Number.MAX_SAFE_INTEGER },
    { sha256: 'x'.repeat(64) }, { sha256: 'a' }, { files: [] }, { mineru: false }]) {
    const manifest = release()
    Object.assign(manifest.assets.cli, changes)
    assert.throws(() => validateManifest(manifest))
  }
  for (const changes of [{ source: 'https://example.org' }, { source: 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' },
    { file: 'NUL.exe' }, { file: 'WebView2.tgz' }, { version: 'unknown' }, { kind: 'standalone' }]) {
    const manifest = release()
    Object.assign(manifest.assets.webview2, changes)
    assert.throws(() => validateManifest(manifest), /WebView2/)
  }
})

test('a member digest is optional for older inventories and strictly lowercase SHA-256 when present', () => {
  const manifest = release()
  const plan = planInstallation({ manifest })
  const member = manifest.assets.runtime.files[0]
  member.sha256 = '0123456789abcdef'.repeat(4)
  assert.deepEqual(planInstallation({ manifest }), plan)
  for (const sha256 of [null, undefined, 0, ['a'.repeat(64)], '', 'A'.repeat(64), 'x'.repeat(64),
    'a'.repeat(63), 'a'.repeat(65), 'a'.repeat(64) + '\n']) {
    member.sha256 = sha256
    assert.throws(() => validateManifest(manifest), /runtime member/)
  }
  delete member.sha256
  member.digest = 'a'.repeat(64)
  assert.throws(() => validateManifest(manifest), /runtime member/)
})

test('required files have content and belong exclusively to their component', () => {
  for (const [id, paths] of Object.entries(windowsComponentFiles())) {
    for (const path of paths) {
      const manifest = release()
      const asset = manifest.assets[id]
      asset.files.find(file => file.path === path).bytes = 0
      assert.throws(() => validateManifest(manifest), /file size/)
      asset.files = asset.files.filter(file => file.path !== path)
      assert.throws(() => validateManifest(manifest), /missing/)
    }
  }
  const manifest = release()
  manifest.assets.cli.files.push({ path: 'app/node_modules/pkg/empty.js', bytes: 0 },
    { path: 'app/README.zh-CN.md', bytes: 12 }, { path: 'app/docs/guide.md', bytes: 13 })
  manifest.assets.pages.files.push({ path: 'app/dist/web/images/icon.svg', bytes: 25 })
  assert.equal(planInstallation({ manifest }).installedBytes, planInstallation({ manifest: release() }).installedBytes + 50)
})

test('reject Windows aliases, traversal, path conflicts and expanded size overflow', () => {
  for (const path of ['app/dist/web/index.html', 'app/dist/tray/ivoraige-tray.exe', 'app/plugins/mineru/a.mjs',
    'app/src/CLI.MJS', 'app/src/cli.mjs/sub', 'app/src/../out', 'app/src//a', 'app/src/./a', 'app/src/a.',
    'app/src/a ', 'app/src/NUL.txt', 'app/src/COM1', 'app/src/a:b', 'app/src/a\\b', 'app/src/u*', 'C:/app/src/a']) {
    const manifest = release()
    manifest.assets.cli.files.unshift({ path, bytes: 1 })
    assert.throws(() => validateManifest(manifest), /manifest/, path)
  }
  for (const bytes of [-1, 0.5, 2 ** 31]) {
    const manifest = release()
    manifest.assets.cli.files.push({ path: 'app/src/extra.mjs', bytes })
    assert.throws(() => validateManifest(manifest))
  }
})
