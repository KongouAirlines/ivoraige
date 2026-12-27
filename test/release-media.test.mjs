import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import * as tar from 'tar'
import { buildSetup } from '../scripts/build-setup.mjs'
import { readPluginToolFiles } from '../scripts/portable-plugins.mjs'
import { buildManagedUpdate as buildComponents, stageComponentFiles } from '../scripts/build-managed-update.mjs'
import { planInstallation, validateManifest } from '../src/install-plan.mjs'
import { guideFiles, rootNames } from '../scripts/release-docs.mjs'
import { authenticatedPayload, digestFile } from '../scripts/release-signing.mjs'
import { writeSetupRelease } from '../scripts/setup-archives.mjs'
import { verifySetupKit as verifyReleaseKit } from '../scripts/verify-setup-kit.mjs'
import { clearReleaseWeb, webAssetFiles } from '../scripts/release-web-output.mjs'
import { windowsComponentFiles } from '../src/host-artifacts.mjs'

async function work(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-release-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function put(directory, name, content = name) {
  const path = join(directory, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}
const version = '0.1.0'
// Pin the known stand-in separately from the default build's official x64 Node.
const fixtureNode = createHash('sha256').update('runtime/node.exe').digest('hex')
const buildFixture = options => buildSetup(options, fixtureNode)

async function componentFixture(t) {
  const root = await work(t), stage = join(root, 'program'), output = join(root, 'inputs')
  const app = join(stage, 'app')
  const required = windowsComponentFiles()
  for (const file of [...required.runtime, ...required.cli, ...required.pages]) await put(stage, file)
  await cp(join(import.meta.dirname, '../src'), join(app, 'src'), { recursive: true })
  for (const file of [...rootNames, ...guideFiles.map(guide => guide.source), 'docs/assets/0.1.0/workbench.jpg',
    'dist/web/THIRD_PARTY_LICENSES.txt', ...guideFiles.map(guide => 'dist/web/' + guide.html),
    ...(await webAssetFiles(join(import.meta.dirname, '..'))).map(name => 'dist/web/assets/' + name)]) await put(app, file)
  await put(app, 'dist/web/release-info.json', JSON.stringify({ version }))
  const pkg = { name: 'ivoraige', version, dependencies: { example: '1.0.0' } }
  await put(app, 'package.json', JSON.stringify(pkg))
  await put(app, 'package-lock.json', JSON.stringify({ ...pkg, packages: { 'node_modules/example': { version: '1.0.0' } } }))
  await put(app, 'node_modules/example/package.json', JSON.stringify({ version: '1.0.0' }))
  await put(app, 'node_modules/example/empty.txt', '')
  for (const [file, content] of await readPluginToolFiles()) await put(app, file, content)
  await put(app, 'node_modules/.bin/stale.exe')
  await put(app, 'plugins/mineru/package.json')
  await put(app, 'dist/web/stale.html')
  await put(app, 'dist/web/assets/unrelated.txt')
  await put(root, 'ivoraige-desktop.exe')
  await put(root, 'DESKTOP-NOTICES.txt', 'desktop credits')
  await put(root, 'ivoraige-tray.exe')
  await put(root, 'ivoraige-settings.exe')
  await put(root, 'SETTINGS-NOTICES.txt', 'settings credits')
  await put(root, 'LicenseRef-Slint-Royalty-free-2.0.md', 'untrusted sibling')
  const signing = { ...generateKeyPairSync('ed25519'), channel: 'https://fixture.invalid/current.json' }
  return { stage, output, version, signing, desktop: join(root, 'ivoraige-desktop.exe'),
    tray: join(root, 'ivoraige-tray.exe'), webview2: false }
}

const readJson = async path => JSON.parse(await readFile(path))
const list = async directory => (await readdir(directory)).sort()

test('signed component inputs share each payload once across all eight entry selections', async t => {
  const options = await componentFixture(t)
  // Exercise tar's streamed body above its 16 MiB threshold, including a partial final block.
  await put(options.stage, 'app/node_modules/example/large.bin', Buffer.alloc(16 * 1024 ** 2 + 1, 0x5a))
  const { output, signing: { publicKey } } = options
  await buildFixture(options)
  const online = join(output, 'online'), offline = join(output, 'offline'), channel = join(output, 'channel')
  assert.deepEqual(await list(online), ['setup.json'])
  const config = await readJson(join(online, 'setup.json'))
  assert.deepEqual(config, await readJson(join(offline, 'setup.json')))
  assert.deepEqual(config.channel, { manifest: options.signing.channel,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }) })
  const remote = authenticatedPayload(await readJson(join(channel, 'current.json')), publicKey)
  const local = authenticatedPayload(await readJson(join(offline, 'offline.json')), publicKey)
  assert.deepEqual(validateManifest(local, { version, offline: true }).assets, validateManifest(remote, { version }).assets)
  assert.equal(local.expires, undefined)
  assert.equal(remote.offline, undefined)
  assert.throws(() => validateManifest(local, { version }))
  assert.throws(() => validateManifest(remote, { version, offline: true }))
  const artifacts = Object.values(remote.assets).map(asset => asset.file)
  assert.deepEqual(await list(offline), ['offline.json', 'setup.json', ...artifacts].sort())
  assert.deepEqual(await list(channel), ['current.json', ...artifacts].sort())

  const names = new Set()
  for (const asset of Object.values(local.assets)) {
    const expected = { bytes: asset.bytes, sha256: asset.sha256 }
    for (const dir of [channel, offline]) assert.deepEqual(await digestFile(join(dir, asset.file)), expected)
    const actual = []
    await tar.t({ file: join(offline, asset.file), strict: true, async onEntry(entry) {
      if (entry.type === 'Directory') return
      const sha256 = createHash('sha256').update(await entry.bytes()).digest('hex')
      actual.push({ path: entry.path, bytes: entry.size, type: entry.type, sha256 })
    } })
    assert.deepEqual(actual, asset.files.map(member => ({ ...member, type: 'File' })))
    for (const { path } of actual) {
      assert.ok(!names.has(path), path)
      names.add(path)
      assert.doesNotMatch(path, /stale|unrelated|plugins\/mineru/)
    }
  }
  assert.ok(names.has('runtime/node.exe') && names.has('app/node_modules/example/empty.txt'))
  assert.ok(names.has('app/node_modules/example/large.bin'))
  const tool = local.assets.cli.files.filter(({ path }) => path.startsWith('app/node_modules/pnpm/'))
  assert.ok(tool.some(({ path }) => path === 'app/node_modules/pnpm/THIRD_PARTY_NOTICES.txt'))
  assert.ok(tool.some(({ path }) => path === 'app/node_modules/pnpm/bin/pnpm.mjs'))
  assert.ok(names.has('app/dist/web/app.js') && names.has('app/dist/tray/ivoraige-tray.exe'))
  assert.deepEqual(local.assets.tray.files.map(member => member.path), windowsComponentFiles().tray)
  const extracted = await work(t)
  await tar.x({ file: join(offline, local.assets.tray.file), cwd: extracted, strict: true })
  await tar.x({ file: join(offline, local.assets.desktop.file), cwd: extracted, strict: true })
  assert.equal(await readFile(join(extracted, 'app/dist/native/DESKTOP-NOTICES.txt'), 'utf8'), 'desktop credits')
  const tray = join(extracted, 'app/dist/tray')
  assert.equal(await readFile(join(tray, 'ivoraige-settings.exe'), 'utf8'), 'ivoraige-settings.exe')
  assert.equal(await readFile(join(tray, 'SETTINGS-NOTICES.txt'), 'utf8'), 'settings credits')
  const license = 'LicenseRef-Slint-Royalty-free-2.0.md'
  assert.deepEqual(await readFile(join(tray, license)), await readFile(join(import.meta.dirname, '../installer', license)))
  for (let n = 0; n < 8; n++) {
    const selection = { web: Boolean(n & 1), desktop: Boolean(n & 2), tray: Boolean(n & 4) }
    const ids = ['runtime', 'cli']
    if (n & 3) ids.push('pages')
    if (n & 2) ids.push('desktop')
    if (n & 4) ids.push('tray')
    for (const manifest of [local, remote]) {
      const plan = planInstallation({ manifest, selection, webview2Installed: true })
      assert.deepEqual(plan.components, ids)
      assert.equal(plan.download, manifest === local ? 0 : ids.reduce((sum, id) => sum + remote.assets[id].bytes, 0))
    }
  }
})

test('a reduced build needs no tray, pages, desktop or WebView2 inputs', async t => {
  const options = await componentFixture(t)
  const app = join(options.stage, 'app')
  await clearReleaseWeb(app)
  await rm(options.tray)
  await rm(join(dirname(options.tray), 'ivoraige-settings.exe'))
  await rm(join(dirname(options.tray), 'SETTINGS-NOTICES.txt'))
  await rm(join(dirname(options.desktop), 'DESKTOP-NOTICES.txt'))
  const { online, offline } = await buildFixture({ ...options, web: false, desktop: false, tray: false })
  for (const manifest of [online, offline]) {
    assert.deepEqual(Object.keys(manifest.assets), ['runtime', 'cli'])
    assert.deepEqual(planInstallation({ manifest }).selection, { web: false, desktop: false, tray: false })
  }
  await put(options.output, 'unrelated.txt', 'preserve')
  await assert.rejects(buildFixture(options), /new directory/)
  assert.equal(await readFile(join(options.output, 'unrelated.txt'), 'utf8'), 'preserve')
})

test('a tray build needs settings and notices even without a workbench', async t => {
  const options = { ...await componentFixture(t), web: false, desktop: false }
  const settings = join(dirname(options.tray), 'ivoraige-settings.exe')
  await rm(settings)
  await assert.rejects(buildFixture(options), /ivoraige-settings\.exe/)
  await writeFile(settings, '')
  await assert.rejects(buildFixture(options), /tray file size/)
  await writeFile(settings, 'fixture')
  const notices = join(dirname(options.tray), 'SETTINGS-NOTICES.txt')
  await rm(notices)
  await assert.rejects(buildFixture(options), /SETTINGS-NOTICES\.txt/)
  await writeFile(notices, 'settings credits')
  const { offline } = await buildFixture(options)
  assert.deepEqual(Object.keys(offline.assets), ['runtime', 'cli', 'tray'])
})

test('missing files, mixed versions and missing default WebView2 never create a usable kit', async t => {
  const options = await componentFixture(t)
  const app = join(options.stage, 'app')
  const before = await list(dirname(options.output))
  await assert.rejects(buildFixture({ ...options, webview2: undefined }), /WebView2/)
  await assert.rejects(buildFixture({ ...options, version: '0.1.1' }), /identity/)
  await put(app, 'dist/web/release-info.json', '{"version":"0.1.2"}')
  await assert.rejects(buildFixture(options), /different release/)
  await put(app, 'dist/web/release-info.json', JSON.stringify({ version }))
  await rm(join(app, 'dist/web/app.css'))
  await assert.rejects(buildFixture(options), /ENOENT|missing/)
  await put(app, 'node_modules/example/package.json', '{"version":"2.0.0"}')
  await assert.rejects(buildFixture(options), /dependency/)
  assert.deepEqual(await list(dirname(options.output)), before)
})

test('the default build rejects a non-official runtime before signing either catalog', async t => {
  const options = await componentFixture(t)
  const prior = await list(dirname(options.output))
  await assert.rejects(buildSetup(options), /Incorrect Windows x64 Node/)
  assert.deepEqual(await list(dirname(options.output)), prior)
})

test('missing, altered or duplicated private pnpm files never enter a signed catalog', async t => {
  const options = await componentFixture(t)
  const license = join(options.stage, 'app/node_modules/pnpm/LICENSE')
  const duplicate = 'app/node_modules/example/node_modules/pnpm/LICENSE'
  await put(options.stage, duplicate, await readFile(license))
  await assert.rejects(buildFixture(options), /Unexpected private pnpm file/)
  await rm(join(options.stage, duplicate))
  await writeFile(license, 'altered')
  await assert.rejects(buildFixture(options), /Unexpected private pnpm file/)
  await rm(license)
  await assert.rejects(buildFixture(options), /Missing private pnpm file/)
  await assert.rejects(list(options.output), { code: 'ENOENT' })
})

test('a real CLI with a missing imported module leaves no signed output', async t => {
  const options = await componentFixture(t)
  const prior = await list(dirname(options.output))
  await rm(join(options.stage, 'app/src/host-client.mjs'))
  await assert.rejects(buildFixture(options), /Missing application module: app\/src\/host-client\.mjs/)
  assert.deepEqual(await list(dirname(options.output)), prior)
})

test('redirected source directories cannot enter a signed component or leave a partial site', async t => {
  const options = await componentFixture(t)
  const app = join(options.stage, 'app')
  const outside = join(dirname(options.stage), 'other')
  await put(outside, 'keep.txt', 'user file')
  await symlink(outside, join(app, 'src', 'redirect'), process.platform === 'win32' ? 'junction' : 'dir')
  const prior = await list(dirname(options.output))
  await assert.rejects(buildComponents({ ...options, app, runtime: join(options.stage, 'runtime'),
    web: true, expires: Date.now() + 60000, privateKey: options.signing.privateKey }, fixtureNode), /regular component input/)
  assert.deepEqual(await list(dirname(options.output)), prior)
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'user file')
})

test('stage only authenticated selections, never expose a partial or corrupted download', async t => {
  const options = await componentFixture(t)
  const { signing: { publicKey }, output } = options
  const { online } = await buildFixture(options)
  const site = join(output, 'channel')
  const envelope = await readJson(join(site, 'current.json'))
  const destination = join(output, 'download')
  const selection = { web: true, desktop: false, tray: false }
  const standard = { envelope, publicKey, version, output: destination, selection, open: () => assert.fail('unexpected I/O') }
  await assert.rejects(stageComponentFiles({ ...standard, version: '0.1.1' }), /version/)
  await assert.rejects(stageComponentFiles({ ...standard, offline: true }), /purpose/)
  await assert.rejects(stageComponentFiles({ ...standard, publicKey: generateKeyPairSync('ed25519').publicKey }), /signature/)
  const before = await list(output)
  for (const fault of ['truncated', 'changed', 'overflow', 'unavailable']) {
    await assert.rejects(stageComponentFiles({ ...standard, open: async (file, id) => {
      const bytes = await readFile(join(site, file))
      if (id !== 'pages') return [bytes]
      if (fault === 'truncated') return [bytes.subarray(0, -1)]
      if (fault === 'changed') { bytes[0] ^= 1; return [bytes] }
      if (fault === 'overflow') return [bytes, Buffer.of(1)]
      throw new Error('missing payload')
    } }), /length|digest|missing payload/)
    assert.deepEqual(await list(output), before)
  }
  const plan = await stageComponentFiles({ ...standard, open: file => createReadStream(join(site, file)) })
  assert.deepEqual(plan.components, ['runtime', 'cli', 'pages'])
  assert.deepEqual(await list(destination), plan.components.map(id => online.assets[id].file).sort())
})

test('Windows release consumes real format 2 inputs and rejects mixed or damaged outputs atomically', async t => {
  const options = await componentFixture(t)
  await buildFixture(options)
  const root = dirname(options.stage)
  const exe = join(root, 'exe'), output = join(root, 'release')
  const source = { version, sourceTree: 'modified', sourceCommit: 'a'.repeat(40) }
  const { signing, output: inputs } = options
  const build = () => writeSetupRelease({ inputs, exe, output, signing, source, production: false })
  for (const mode of ['online', 'offline']) await put(exe, 'ivoraige-' + version + '-windows-x64-' + mode + '.exe')
  await assert.rejects(writeSetupRelease({ inputs, exe, output, signing, source, production: true }), /clean source/)
  const config = join(inputs, 'offline/setup.json')
  const original = await readFile(config)
  await writeFile(config, JSON.stringify({ ...JSON.parse(original), version: '0.1.1' }))
  await assert.rejects(build(), /configuration differs/)
  await writeFile(config, original)
  const site = join(inputs, 'channel')
  const catalog = authenticatedPayload(await readJson(join(site, 'current.json')), signing.publicKey)
  const cli = join(site, catalog.assets.cli.file)
  const bytes = await readFile(cli)
  const prior = await list(root)
  await writeFile(cli, 'replaced bytes')
  await assert.rejects(build(), /digest mismatch/)
  assert.deepEqual(await list(root), prior)
  await writeFile(cli, bytes)
  const evidence = await build()
  assert.deepEqual(await list(output), ['build-evidence.json', 'build-evidence.sig', 'channel',
    ...Object.values(evidence.artifacts).map(item => item.file)].sort())
  const verified = await verifyReleaseKit(output, signing.publicKey, source, { production: false })
  assert.deepEqual(verified.artifacts, evidence.artifacts)
  await assert.rejects(verifyReleaseKit(output, signing.publicKey, source), /clean source/)
  await assert.rejects(build(), /new directory/)
  await put(output, 'channel/extra.tgz')
  await assert.rejects(verifyReleaseKit(output, signing.publicKey, source, { production: false }), /Unexpected release member/)
})

test('release Web cleanup only clears its own generated directory', async t => {
  const root = await work(t)
  const app = join(root, 'app')
  await put(app, 'dist/web/stale/user-document.html')
  await put(app, 'dist/sibling-output.txt')
  await clearReleaseWeb(app)
  assert.deepEqual(await readdir(join(app, 'dist')), ['sibling-output.txt'])
  assert.equal(await readFile(join(app, 'dist/sibling-output.txt'), 'utf8'), 'dist/sibling-output.txt')

  const checkout = join(root, 'checkout'), outside = join(root, 'outside')
  await put(outside, 'web/keep.txt')
  await mkdir(checkout)
  await symlink(outside, join(checkout, 'dist'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(clearReleaseWeb(checkout), /Refusing to clear redirected/)
  assert.equal(await readFile(join(outside, 'web/keep.txt'), 'utf8'), 'web/keep.txt')
})
