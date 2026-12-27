// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { generateKeyPairSync, hash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { create as createTar } from 'tar'
import { windowsComponentFiles } from '../src/host-artifacts.mjs'
import { verifyWindowsCatalog, verifyWindowsUpdate } from '../src/windows-update-plan.mjs'
import { signedComponents } from '../scripts/build-managed-update.mjs'
import { digestFile, writeSignedEvidence } from '../scripts/release-signing.mjs'
import { writeSetupRelease } from '../scripts/setup-archives.mjs'
import { verifySetupArchive, verifySetupKit } from '../scripts/verify-setup-kit.mjs'
import { stagePages } from '../scripts/stage-pages.mjs'
import { renewCurrent } from '../scripts/renew-update-manifest.mjs'
import { verifyPagesChannel } from '../scripts/verify-pages-channel.mjs'

const version = '0.1.0'
const source = { version, sourceTree: 'clean', sourceCommit: 'a'.repeat(40) }
const channel = 'https://downloads.ivoraige.dev/ivoraige/updates/windows-x64/current.json'
const sha256 = value => hash('sha256', value)
const json = async path => JSON.parse(await readFile(path))
const sitePath = 'updates/windows-x64'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-pages-fixture-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const inputs = join(root, 'inputs'), exe = join(root, 'exe'), output = join(root, 'release')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const signing = { privateKey, publicKey, channel }
  const entries = { web: true, desktop: true, tray: true }
  const assets = {}
  const offline = join(inputs, 'offline'), online = join(inputs, 'online'), site = join(inputs, 'channel')
  for (const dir of [offline, online, site, exe]) await mkdir(dir, { recursive: true })
  // Inert stand-ins only. The real component packer is exercised by release-media.
  for (const [id, paths] of Object.entries(windowsComponentFiles())) {
    const file = 'ivoraige-' + version + '-win32-x64-' + id + '.tgz'
    const body = Buffer.from('fixture: ' + id)
    assets[id] = { file, bytes: body.length, sha256: sha256(body),
      files: paths.map(path => ({ path, bytes: 1, sha256: sha256('x') })) }
    for (const directory of [offline, site]) await writeFile(join(directory, file), body)
  }
  const base = { product: 'ivoraige', format: 2, version, platform: 'win32', arch: 'x64', entries, assets }
  const manifest = { ...base, expires: Date.now() + 60000 }
  await writeFile(join(site, 'current.json'), JSON.stringify(signedComponents(manifest, privateKey)))
  await writeFile(join(offline, 'offline.json'), JSON.stringify(signedComponents({ ...base, offline: true }, privateKey)))
  for (const mode of ['online', 'offline']) {
    await writeFile(join(exe, 'ivoraige-' + version + '-windows-x64-' + mode + '.exe'), 'inert ' + mode)
    await writeFile(join(inputs, mode, 'setup.json'), JSON.stringify({ product: 'ivoraige', format: 2, version,
      channel: { manifest: channel, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) } }))
  }
  const { artifacts } = await writeSetupRelease({ inputs, exe, source, signing, output, production: true })
  // A clean release download has no loose catalog or offline installer.
  const download = join(root, 'download')
  await mkdir(download)
  for (const file of [artifacts.channel.file, artifacts.online.file, 'build-evidence.json', 'build-evidence.sig'])
    await copyFile(join(output, file), join(download, file))
  const archive = join(download, artifacts.channel.file)
  const pages = join(root, 'site')
  return { root, output, download, pages, artifacts, manifest, privateKey, publicKey,
    stage: { archive, key: publicKey, source, channel, output: pages },
    renew: { archive, channel, privateKey, publicKey, source, output: join(root, 'renewal.json') } }
}

test('release verification binds both installers, the archive, loose files and exact clean checkout', async t => {
  const f = await fixture(t)
  const { output, publicKey: key, artifacts } = f
  const checked = await verifySetupKit(output, key, source)
  assert.deepEqual(checked.artifacts, artifacts)
  for (const [mode, item] of Object.entries(artifacts)) {
    const path = join(output, item.file)
    assert.equal((await verifySetupArchive(path, key, source, mode)).sha256, item.sha256)
  }
  const installer = join(f.download, artifacts.online.file)
  await assert.rejects(verifySetupArchive(installer, key, source, 'offline'), /filename or mode/)
  await assert.rejects(verifySetupKit(output, key, { ...source, version: '0.1.1' }), /source/)
  await assert.rejects(verifySetupKit(output, key, { ...source, sourceCommit: 'b'.repeat(40) }), /source/)
  await assert.rejects(verifySetupKit(output, key, { ...source, sourceTree: 'modified' }), /clean source/)
  await assert.rejects(verifySetupKit(output, generateKeyPairSync('ed25519').publicKey, source), /signature mismatch/)
  await writeFile(join(output, artifacts.offline.file), 'changed offline installer')
  await assert.rejects(verifySetupKit(output, key, source), /digest mismatch/)
  await writeFile(installer, 'changed online installer')
  await assert.rejects(verifySetupArchive(installer, key, source, 'online'), /digest mismatch/)
  const path = join(f.download, 'build-evidence.json')
  const evidence = await json(path)
  evidence.artifacts.online.sha256 = sha256('changed online installer')
  await writeFile(path, JSON.stringify(evidence))
  await assert.rejects(verifySetupArchive(installer, key, source, 'online'), /signature mismatch/)
})

test('Pages uses only the signed channel tar and online installer, with both staged digests checked', async t => {
  const f = await fixture(t)
  const { stage, manifest, publicKey: key, artifacts } = f
  await stagePages(stage)
  const directory = join(f.pages, sitePath)
  const expected = ['current.json', 'update.json', artifacts.online.file, ...Object.values(manifest.assets).map(a => a.file)]
  assert.deepEqual((await readdir(directory)).sort(), expected.sort())
  await assert.rejects(stagePages(stage), /new directory/)
  const seen = []
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    assert.ok(String(url).startsWith(new URL('.', channel).href))
    const file = url.pathname.split('/').at(-1)
    seen.push(file)
    return new Response(await readFile(join(directory, file)))
  }
  const probe = { channel, key, version, fetcher }
  const manifestSha256 = sha256(await readFile(join(directory, 'current.json')))
  const updateSha256 = sha256(await readFile(join(directory, 'update.json')))
  await verifyPagesChannel({ ...probe, manifestSha256, updateSha256 })
  assert.deepEqual(seen.sort(), expected)
  await assert.rejects(verifyPagesChannel({ ...probe, fetcher: async () => new Response(null, { status: 302 }) }), /HTTP 200/)
  for (const field of ['manifestSha256', 'updateSha256'])
    await assert.rejects(verifyPagesChannel({ ...probe, [field]: '0'.repeat(64) }), /differs from the staged/)
  // A valid Microsoft bootstrapper descriptor is embedded in the online EXE.
  // Even if selected it is never a direct download from the project site.
  manifest.assets.webview2 = { file: 'MicrosoftWebView2.exe', bytes: 100, sha256: 'f'.repeat(64),
    version: '1.2.3.4', kind: 'bootstrapper' }
  await writeFile(join(directory, 'current.json'), JSON.stringify(signedComponents(manifest, f.privateKey)))
  seen.length = 0
  await verifyPagesChannel(probe)
  assert.deepEqual(seen.sort(), expected)
  await writeFile(join(directory, artifacts.online.file), 'corrupt')
  await assert.rejects(verifyPagesChannel(probe), /differs from signed digest/)
  manifest.entries.web = false
  await writeFile(join(directory, 'current.json'), JSON.stringify(signedComponents(manifest, f.privateKey)))
  await assert.rejects(verifyPagesChannel(probe), /do not match/)
  await writeFile(join(directory, 'update.json'), Buffer.alloc(65537))
  await assert.rejects(verifyPagesChannel(probe), /size limit/)
})

test('untrusted site, wrong key and damaged release assets never leave a partial site', async t => {
  const f = await fixture(t)
  const { stage, artifacts } = f
  await assert.rejects(stagePages({ ...stage, sitePath: '../outside' }), /static site path/)
  await assert.rejects(stagePages({ ...stage, channel: 'https://other.ivoraige.dev/updates/windows-x64/current.json' }), /channel/)
  await assert.rejects(stagePages({ ...stage, key: generateKeyPairSync('ed25519').publicKey }), /signature mismatch/)
  const online = join(f.download, artifacts.online.file)
  await writeFile(online, 'replaced')
  await assert.rejects(stagePages(stage), /digest mismatch/)
  await assert.rejects(renewCurrent(f.renew), /digest mismatch/)
  await copyFile(join(f.output, artifacts.online.file), online)
  await writeFile(stage.archive, 'changed channel bytes')
  await assert.rejects(stagePages(stage), /digest mismatch/)
  await assert.rejects(renewCurrent(f.renew), /digest mismatch/)
  await assert.rejects(readdir(f.pages), { code: 'ENOENT' })
  await assert.rejects(readFile(f.renew.output), { code: 'ENOENT' })
})

test('expired media stays verifiable offline, renewal changes only both expirations and leaves originals intact', async t => {
  const f = await fixture(t)
  const { stage, publicKey: key, renew, artifacts, manifest } = f
  t.mock.timers.enable({ apis: ['Date'], now: manifest.expires + 1 })
  await verifySetupKit(f.output, key, source)
  await assert.rejects(stagePages(stage), /expiration|Expired/)
  await assert.rejects(renewCurrent({ ...renew, privateKey: generateKeyPairSync('ed25519').privateKey }), /keys do not match/)
  await renewCurrent(renew)
  const renewed = renew.output
  const token = await json(renewed)
  assert.deepEqual(Object.keys(token).sort(), ['current', 'expires', 'update'])
  assert.equal(token.expires, Date.now() + 30 * 86400000)
  await assert.rejects(renewCurrent(renew), { code: 'EEXIST' })
  for (const invalid of [{ ...token, current: token.update }, { ...token, expires: token.expires + 1 },
    { ...token, update: token.current }, { ...token, version: '0.1.1' }]) {
    const path = join(f.root, 'altered.json')
    await writeFile(path, JSON.stringify(invalid))
    await assert.rejects(stagePages({ ...stage, renewed: path }), /signature|Renewal/)
  }
  await stagePages({ ...stage, renewed })
  const directory = join(f.pages, sitePath)
  const current = verifyWindowsCatalog(await json(join(directory, 'current.json')), key, { version })
  const update = verifyWindowsUpdate(await json(join(directory, 'update.json')), key, { version })
  const original = verifyWindowsUpdate(await json(join(f.output, 'channel/update.json')), key, { version, now: 0 })
  assert.deepEqual(current, { ...manifest, expires: token.expires })
  assert.deepEqual(update, { ...original, expires: token.expires })
  assert.deepEqual(update.installer, artifacts.online)
  await verifySetupKit(f.output, key, source)
  assert.equal(sha256(await readFile(stage.archive)), artifacts.channel.sha256)
})

test('a signed transport cannot add undeclared files or substitute the online installer', async t => {
  const f = await fixture(t)
  const directory = join(f.output, 'channel')
  const names = ['current.json', 'update.json', ...Object.values(f.manifest.assets).map(asset => asset.file)]
  const original = await json(join(f.output, 'build-evidence.json'))
  const target = join(f.root, 'signed-transport')
  await mkdir(target)
  const installer = f.artifacts.online.file
  await copyFile(join(f.output, installer), join(target, installer))
  let index = 0
  async function trial(files, pattern, changeInstaller = false) {
    const draft = join(target, String(++index))
    await mkdir(draft)
    const archive = join(draft, f.artifacts.channel.file)
    await createTar({ file: archive, cwd: directory, strict: true }, files)
    await copyFile(join(target, installer), join(draft, installer))
    if (changeInstaller) await writeFile(join(draft, installer), 'different installer')
    const evidence = structuredClone(original)
    Object.assign(evidence.artifacts.channel, await digestFile(archive))
    Object.assign(evidence.artifacts.online, await digestFile(join(draft, installer)))
    await writeSignedEvidence(draft, evidence, f.privateKey)
    await assert.rejects(stagePages({ ...f.stage, archive }), pattern)
    await assert.rejects(renewCurrent({ ...f.renew, archive }), pattern)
  }
  await writeFile(join(directory, 'extra.exe'), 'undeclared')
  await trial([...names, 'extra.exe'], /Unexpected or duplicate/)
  await trial([...names, names[2]], /Unexpected or duplicate/)
  await trial(names.slice(0, -1), /Incomplete/)
  await trial(names, /installer differs/, true)
  const path = join(directory, f.manifest.assets.cli.file)
  await writeFile(path, Buffer.alloc(f.manifest.assets.cli.bytes))
  await trial(names, /payload digest mismatch/)
  await assert.rejects(readdir(f.pages), { code: 'ENOENT' })
  await assert.rejects(readFile(f.renew.output), { code: 'ENOENT' })
})
