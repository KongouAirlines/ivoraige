// SPDX-License-Identifier: MIT
// The two native installers are end-user artifacts. The independent channel
// archive contains only signed documents and program components for Pages.
import { createPublicKey } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { create as createTar } from 'tar'
import { validateManifest } from '../src/install-plan.mjs'
import { verifyWindowsCatalog, verifyWindowsUpdate } from '../src/windows-update-plan.mjs'
import { assembleDirectory, signedComponents } from './build-managed-update.mjs'
import { authenticatedPayload, digestFile, writeSignedEvidence } from './release-signing.mjs'
import { webView2Input } from './windows-webview2.mjs'
import { checkBytes, checkMembers, limits, programFiles, releaseFiles, releaseIdentity } from './windows-release-channel.mjs'

async function verifyInputs(inputs, current, signing) {
  const { publicKey, channel } = signing
  const { version, entries, assets } = current
  const local = join(inputs, 'offline')
  const offline = validateManifest(authenticatedPayload(JSON.parse(await readFile(join(local, 'offline.json'))), publicKey),
    { version, offline: true })
  const files = programFiles(current)
  const names = files.map(asset => asset.file)
  if (!isDeepStrictEqual(offline.entries, entries) || !isDeepStrictEqual(programFiles(offline), files) ||
      Boolean(offline.assets.webview2) !== Boolean(assets.webview2))
    throw new Error('Online and offline component selections or digests differ')
  await checkMembers(join(inputs, 'channel'), ['current.json', ...names])
  for (const mode of ['online', 'offline']) {
    const directory = join(inputs, mode)
    const bundled = mode === 'offline' ? offline.assets.webview2 : assets.webview2
    await checkMembers(directory, ['setup.json', ...(mode === 'offline' ? ['offline.json', ...names] : []),
      ...(bundled ? [bundled.file] : [])])
    const config = JSON.parse(await readFile(join(directory, 'setup.json')))
    if (!isDeepStrictEqual(config, { product: 'ivoraige', format: 2, version, channel: {
      manifest: channel, publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    } })) throw new Error('Setup configuration differs from the release identity')
    if (bundled && !isDeepStrictEqual(bundled, (await webView2Input(directory, bundled.kind)).asset))
      throw new Error('Setup contains an unexpected WebView2 installer')
  }
  for (const file of files) await checkBytes(local, file)
  return files
}

export async function writeSetupRelease({ inputs, exe, output, source, signing, production }) {
  const { publicKey, privateKey, channel } = signing
  const identity = releaseIdentity(source, channel, publicKey, production)
  if (!createPublicKey(privateKey).equals(publicKey)) throw new Error('Release Ed25519 keys do not match')
  const { version } = source
  const names = releaseFiles(version)
  const catalog = await readFile(join(inputs, 'channel', 'current.json'))
  if (catalog.length > limits['current.json']) throw new Error('Windows component catalog exceeds size limit')
  const current = verifyWindowsCatalog(JSON.parse(catalog), publicKey, { version })
  const assets = await verifyInputs(inputs, current, signing)
  await checkMembers(exe, [names.online, names.offline])
  return assembleDirectory(output, async stage => {
    const artifacts = {}
    for (const mode of ['online', 'offline']) {
      const file = names[mode]
      await copyFile(join(exe, file), join(stage, file))
      artifacts[mode] = { file, ...await digestFile(join(stage, file)) }
    }
    if (!artifacts.offline.bytes || artifacts.offline.sha256 === artifacts.online.sha256)
      throw new Error('Expected distinct, nonempty Windows installers')
    const update = signedComponents({
      product: 'ivoraige', format: 2, kind: 'windows-update', version, platform: 'win32', arch: 'x64',
      entries: current.entries, expires: current.expires, installer: artifacts.online,
    }, privateKey)
    const documents = { 'current.json': catalog, 'update.json': Buffer.from(JSON.stringify(update)) }
    verifyWindowsUpdate(update, publicKey, { version })
    const site = join(stage, 'channel')
    await mkdir(site)
    for (const [file, bytes] of Object.entries(documents)) await writeFile(join(site, file), bytes)
    for (const asset of assets) {
      await copyFile(join(inputs, 'channel', asset.file), join(site, asset.file))
      await checkBytes(site, asset)
    }
    const archive = join(stage, names.channel)
    await createTar({ cwd: site, file: archive, portable: true, noMtime: true, strict: true },
      [...Object.keys(limits), ...assets.map(asset => asset.file)])
    artifacts.channel = { file: names.channel, ...await digestFile(archive) }
    const evidence = { ...identity, artifacts }
    await writeSignedEvidence(stage, evidence, privateKey)
    return evidence
  })
}
