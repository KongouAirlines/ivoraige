// SPDX-License-Identifier: MIT
// Build two real installer versions for a disconnected Windows Sandbox. The
// application source is identical. Only release metadata and native versions
// advance. No branch, tag, persistent private key or external endpoint.
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildWindowsRelease } from '../../scripts/build-release.mjs'
import { signedComponents } from '../../scripts/build-managed-update.mjs'
import { releaseInfo } from '../../scripts/release-docs.mjs'
import { readChannelArchive } from '../../scripts/verify-setup-kit.mjs'

const root = resolve(import.meta.dirname, '../..')
const { values } = parseArgs({ options: {
  output: { type: 'string' }, stage: { type: 'string' }, compiler: { type: 'string' },
  desktop: { type: 'string' }, webview2: { type: 'string' }, bin: { type: 'string' },
} })
if (process.platform !== 'win32' || !values.output || !values.compiler || !values.bin || !values.desktop)
  throw new Error('Specify --output NEW_FOLDER --compiler ISCC --desktop EXE --bin NATIVE_FOLDER on Windows')
const output = resolve(values.output)
const source = await releaseInfo(root)
if (source.version !== '0.1.0') throw new Error('This test pair starts at 0.1.0')
const runs = join(root, 'evaluation/runs')
const original = resolve(values.stage ?? join(runs, 'distribution-' + source.version, 'windows-x64'))
const signing = { ...generateKeyPairSync('ed25519'), channel: 'http://127.0.0.1:19876/current.json' }
const options = { signing, production: false, compiler: resolve(values.compiler),
  tray: join(root, 'dist/tray/ivoraige-tray.exe'), desktop: resolve(values.desktop),
  webview2: resolve(values.webview2 ?? join(runs, 'webview2-' + source.version)) }
const kit = join(output, 'update')
await mkdir(output)
await mkdir(kit)
await writeFile(join(output, 'test-public.pem'), signing.publicKey.export({ type: 'spki', format: 'pem' }))

async function build(name, info, stage, bin) {
  const directory = join(output, name)
  const { artifacts } = await buildWindowsRelease({ ...options, source: info, stage, bin, output: directory })
  await copyFile(join(directory, artifacts.offline.file), join(kit, name + '.exe'))
  console.log(info.version, JSON.stringify(artifacts))
  return join(directory, artifacts.channel.file)
}

async function nextBuild(version) {
  const work = join(output, 'fixture')
  const stage = join(work, 'stage')
  const src = join(work, 'installer')
  for (const folder of ['app', 'runtime'])
    await cp(join(original, folder), join(stage, folder), { recursive: true })
  for (const file of ['package.json', 'package-lock.json', 'dist/web/release-info.json']) {
    const path = join(stage, 'app', file)
    const document = JSON.parse(await readFile(path, 'utf8'))
    if (document.version !== source.version) throw new Error('Rebuild the stage for the current checkout')
    document.version = version
    if (document.packages?.['']) document.packages[''].version = version
    if (file.includes('release-info')) Object.assign(document, { sourceTree: 'modified', sourceUrl: null })
    await writeFile(path, JSON.stringify(document, null, 2) + '\n')
  }
  for (const file of ['installer/build.rs', 'installer/src', 'installer/windows/entry.rc', 'desktop/icons/icon.ico'])
    await cp(join(root, file), join(work, file), { recursive: true })
  for (const file of ['Cargo.toml', 'Cargo.lock']) {
    const original = (await readFile(join(root, 'installer', file), 'utf8')).replaceAll('\r\n', '\n')
    const id = 'name = "ivoraige-setup"\nversion = "'
    if (original.split(id + source.version + '"').length !== 2) throw new Error('Unexpected Cargo package identity')
    await writeFile(join(src, file), original.replace(id + source.version, id + version))
  }
  const target = join(work, 'target')
  execFileSync('cargo', ['build', '--locked', '--offline', '--release', '--manifest-path', join(src, 'Cargo.toml'),
    '--no-default-features', '--features', 'maintenance',
    '--bin', 'ivoraige', '--bin', 'ivoraige-cli', '--bin', 'ivoraige-maintenance'],
  { cwd: src, env: { ...process.env, CARGO_TARGET_DIR: target }, windowsHide: true, stdio: 'inherit' })
  const info = { ...source, version, sourceTree: 'modified', sourceUrl: null }
  return { archive: await build('after', info, stage, join(target, 'release')), source: info }
}

await build('before', source, original, resolve(values.bin))
const next = await nextBuild('0.1.1')
const site = join(kit, 'site')
await mkdir(site)
const online = await readChannelArchive({ ...next, key: signing.publicKey, production: false,
  channel: signing.channel, output: site, now: Date.now() })
for (const [name, bytes] of Object.entries(online.documents)) await writeFile(join(site, name), bytes)
await mkdir(join(kit, 'expired'))
for (const name of ['current', 'update']) {
  const expired = signedComponents({ ...online[name], expires: 1 }, signing.privateKey)
  await writeFile(join(kit, 'expired', name + '.json'), JSON.stringify(expired))
}
console.log('Map this folder read-only as the guest update kit:', kit)
