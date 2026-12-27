import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { webView2Input } from '../scripts/windows-webview2.mjs'
import installers from '../scripts/windows-webview2.json' with { type: 'json' }

test('WebView2 pins the two Microsoft installer roles separately', () => {
  for (const [kind, file] of [
    ['standalone', 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'],
    ['bootstrapper', 'MicrosoftEdgeWebview2Setup.exe'],
  ]) {
    const asset = installers[kind]
    assert.equal(asset.file, file)
    assert.equal(asset.source, 'https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution')
    assert.match(asset.version, /^\d+(?:\.\d+){3}$/)
    assert.match(asset.sha256, /^[0-9a-f]{64}$/)
    assert.ok(Number.isSafeInteger(asset.bytes) && asset.bytes > 0)
  }
  assert.notEqual(installers.standalone.sha256, installers.bootstrapper.sha256)
})

test('WebView2 requires an explicit input directory and a known role', async () => {
  for (const directory of [undefined, '', ' ']) {
    await assert.rejects(webView2Input(directory, 'standalone'), /directory required/)
  }
  await assert.rejects(webView2Input('.', 'constructor'), /Unknown WebView2/)
})

test('WebView2 only reads the requested local installer and rejects changed bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige WebView2 '))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, '安装文件')
  await mkdir(dir)
  // Exercise both success and corruption offline without shipping Microsoft binaries
  // or giving callers a way to override the trusted lock.
  for (const file of ['windows-webview2.mjs', 'release-signing.mjs']) {
    await copyFile(new URL('../scripts/' + file, import.meta.url), join(root, file))
  }
  const fixture = structuredClone(installers)
  for (const [kind, asset] of Object.entries(fixture)) {
    asset.bytes = Buffer.byteLength(kind)
    asset.sha256 = createHash('sha256').update(kind).digest('hex')
  }
  await writeFile(join(root, 'windows-webview2.json'), JSON.stringify(fixture))
  const { webView2Input: read } = await import(pathToFileURL(join(root, 'windows-webview2.mjs')))
  for (const [kind, pin] of Object.entries(fixture)) {
    const path = join(dir, pin.file)
    await assert.rejects(read(dir, kind), { code: 'ENOENT' })
    await writeFile(path, kind)
    const { file, bytes, sha256, version } = pin
    assert.deepEqual(await read(dir, kind), { path, asset: { file, bytes, sha256, kind, version } })
    await assert.rejects(webView2Input(dir, kind), /differs from the pinned input/)
    await writeFile(path, kind.toUpperCase())
    await assert.rejects(read(dir, kind), /differs from the pinned input/)
  }
})
