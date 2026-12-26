import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import * as tar from 'tar'
import { buildManagedUpdate } from '../scripts/build-managed-update.mjs'
import { stageNpmPackage } from '../scripts/pack-npm.mjs'
import { guideFiles, licenseNames, rootNames } from '../scripts/release-docs.mjs'
import { digestFile, verifyMedia } from '../scripts/release-signing.mjs'
import { writeSetupArchives } from '../scripts/setup-archives.mjs'
import { clearReleaseWeb } from '../scripts/release-web-output.mjs'
import { verifySetupKit } from '../scripts/verify-setup-kit.mjs'
import { applicationEntryFiles, hostNativeFiles, shellLauncherFiles } from '../src/host-artifacts.mjs'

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
const members = async file => {
  const names = []
  await tar.t({ file, onReadEntry: entry => names.push(entry.path.replace(/\/$/, '')) })
  return names
}

test('real managed archives supply chosen variants and a common signed online/offline catalog', async t => {
  const root = await work(t)
  const app = join(root, 'app'), bootstrap = join(root, 'bootstrap'), output = join(root, 'media')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const version = '0.1.0'
  await put(app, 'dist/web/stale/user-document.html')
  await put(app, 'dist/sibling-output.txt')
  await clearReleaseWeb(app)
  assert.equal(await readFile(join(app, 'dist/sibling-output.txt'), 'utf8'), 'dist/sibling-output.txt')
  await put(app, 'package.json', JSON.stringify({ name: 'ivoraige', version }))
  for (const file of ['package-lock.json', ...applicationEntryFiles(), ...hostNativeFiles(), ...shellLauncherFiles(),
    'dist/dsh.mjs', 'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt', ...licenseNames,
    'dist/web/index.html', 'dist/web/app.js']) await put(app, file)
  await mkdir(join(app, 'node_modules'))
  for (const file of ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']) await put(bootstrap, file)
  const variants = ['core', 'web']
  const desktop = join(root, 'ivoraige-desktop.exe')
  await put(root, 'ivoraige-desktop.exe')
  variants.push('desktop')
  const manifest = await buildManagedUpdate({ app, output, variants, privateKey, bootstrap,
    desktop, expires: Date.now() + 60_000 })
  const identity = { version, platform: process.platform, arch: process.arch, desktop: true, mineru: false }
  assert.deepEqual(await verifyMedia(output, publicKey, identity), manifest.assets)
  const core = await members(join(output, manifest.assets.core.file))
  const web = await members(join(output, manifest.assets.web.file))
  const desktopNames = await members(join(output, manifest.assets.desktop.file))
  assert.ok(core.includes('src/web-assets.mjs'))
  assert.ok(!core.some(name => name.startsWith('dist/web') || name.endsWith('ivoraige-desktop.exe')))
  assert.ok(web.includes('dist/web/app.js'))
  assert.ok(!web.some(name => name.includes('stale') || name.includes('user-document.html')))
  assert.ok(!web.some(name => name.endsWith('ivoraige-desktop.exe')))
  assert.ok(desktopNames.includes('dist/native/ivoraige-desktop.exe'))
  assert.ok(!desktopNames.some(name => name.split('/').includes('..')))
  assert.ok(!('mineru' in manifest.assets))
  if (process.platform === 'win32' && process.arch === 'x64') {
    // Dummy launchers are deliberate: this exercises the production verifier
    // against genuine signed media, not a claim that an EXE was built or run.
    const source = { version, sourceTree: 'clean', sourceCommit: 'a'.repeat(40) }
    const channel = 'https://downloads.ivoraige.dev/current.json'
    const files = {}
    for (const name of ['ivoraige-setup.exe', 'ivoraige-cli.exe', 'tools/node.exe']) {
      await put(root, name)
      if (name !== 'ivoraige-setup.exe') files[name] = (await digestFile(join(root, name))).sha256
    }
    await put(root, 'setup.json', JSON.stringify({ version, files, channel: {
      manifest: channel, publicKey: publicKey.export({ format: 'pem', type: 'spki' }),
    } }))
    const artifacts = {}
    for (const name of ['ivoraige-setup.exe', 'ivoraige-cli.exe', 'tools/node.exe', 'setup.json',
      'media/offline.json', 'media/current.json', ...Object.values(manifest.assets).map(item => 'media/' + item.file)])
      artifacts[name] = await digestFile(join(root, name))
    const kit = join(root, 'kit')
    await mkdir(kit)
    // Reassemble the actual media members, not the source staging directory.
    for (const name of Object.keys(artifacts)) await put(kit, name, await readFile(join(root, name)))
    await put(kit, 'build-evidence.json', JSON.stringify({ format: 'windows-setup-kit',
      version, source, production: true, channel,
      publicKeySha256: createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
      artifacts,
    }))
    const checked = await verifySetupKit(kit, publicKey, source)
    assert.equal(checked.files, Object.keys(artifacts).length)
    const archiveDir = join(root, 'zip-archives')
    await mkdir(archiveDir)
    const archives = await writeSetupArchives(kit, archiveDir, source)
    const command = join(process.env.SystemRoot, 'System32', 'tar.exe')
    const zipMembers = file => execFileSync(command, ['-tf', join(archiveDir, file)], {
      encoding: 'utf8', windowsHide: true,
    }).trim().split(/\r?\n/).map(name => name.replace(/\/$/, ''))
    const online = zipMembers(archives.online.file)
    const offline = zipMembers(archives.offline.file)
    for (const file of ['ivoraige-setup.exe', 'ivoraige-cli.exe', 'setup.json', 'tools/node.exe'])
      assert.ok(online.includes(file) && offline.includes(file))
    assert.ok(!online.some(name => name.startsWith('media') || name === 'build-evidence.json'))
    assert.ok(offline.includes('media/offline.json') && offline.includes('media/current.json'))
    assert.ok(offline.includes('build-evidence.json'))
    for (const { file, bytes, sha256 } of Object.values(archives))
      assert.deepEqual(await digestFile(join(archiveDir, file)), { bytes, sha256 })
    await assert.rejects(verifySetupKit(kit, generateKeyPairSync('ed25519').publicKey, source), /trusted release identity/)
    await assert.rejects(verifySetupKit(kit, publicKey, { ...source, sourceTree: 'modified' }), /clean source checkout/)
    await put(kit, 'setup.json', '{}')
    await assert.rejects(verifySetupKit(kit, publicKey, source))
  }
})

test('explicit registry staging keeps the private manifest of the source checkout unchanged', async t => {
  const root = await work(t)
  const repo = join(root, 'repo'), local = join(root, 'local'), registry = join(root, 'registry')
  const files = [...applicationEntryFiles(), ...shellLauncherFiles(), ...hostNativeFiles(), ...rootNames,
    ...licenseNames, ...guideFiles.map(file => file.source), 'docs/assets/0.1.0/workbench.jpg']
  const manifest = { name: 'ivoraige', version: '0.1.0', private: true, files, bin: { ivoraige: './src/cli.mjs' } }
  await put(repo, 'package.json', JSON.stringify(manifest))
  for (const name of files) await put(repo, name, name === 'src/cli.mjs' ? '#!/usr/bin/env node\n' : name)
  const git = args => execFileSync('git', args, { cwd: repo, stdio: 'pipe', windowsHide: true })
  git(['init', '-q'])
  git(['add', '.'])
  git(['-c', 'user.name=ivoraige fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'])
  await stageNpmPackage(repo, local)
  await stageNpmPackage(repo, registry, { registry: true })
  const load = async dir => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  assert.equal((await load(repo)).private, true)
  assert.equal((await load(local)).private, true)
  assert.equal((await load(registry)).private, undefined)
  assert.equal((await load(registry)).version, manifest.version)
  await put(repo, 'dirty.txt')
  await assert.rejects(stageNpmPackage(repo, join(root, 'dirty'), { registry: true }), /clean source checkout/)
})

test('release Web cleanup refuses output redirected outside its checkout', async t => {
  const root = await work(t)
  const checkout = join(root, 'checkout'), outside = join(root, 'outside')
  await put(outside, 'web/keep.txt')
  await mkdir(checkout)
  await symlink(outside, join(checkout, 'dist'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(clearReleaseWeb(checkout), /Refusing to clear redirected/)
  assert.equal(await readFile(join(outside, 'web/keep.txt'), 'utf8'), 'web/keep.txt')
})
