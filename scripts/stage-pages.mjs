import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { releaseInfo } from './release-docs.mjs'
import { productionChannel, readSignedEvidence, verifyMedia } from './release-signing.mjs'
import { verifySetupArchive } from './verify-setup-kit.mjs'

// Prepare an inert Pages site from the signed, immutable offline archive; never deploy.
export async function stagePages({ archive, key, source, channel, output, sitePath = 'updates/windows-x64', renewed }) {
  const manifest = productionChannel(channel)
  const segments = sitePath ? sitePath.split('/') : []
  if (segments.some(part => !/^[a-zA-Z0-9_-]+$/.test(part)) ||
      !new URL(manifest).pathname.endsWith('/' + [...segments, 'current.json'].join('/')) ||
      new URL(manifest).search)
    throw new Error('Pages channel does not match its static site path')
  await verifySetupArchive(archive, key, source, 'offline')
  const work = await mkdtemp(join(tmpdir(), 'ivoraige-pages-stage-'))
  try {
    // The outer ZIP signature binds every archive byte before extraction.
    if (process.platform === 'win32')
      execFileSync('tar.exe', ['-xf', resolve(archive), '-C', work], { windowsHide: true, stdio: 'pipe' })
    else execFileSync('unzip', ['-q', resolve(archive), '-d', work], { stdio: 'pipe' })
    const evidence = await readSignedEvidence(work, key)
    const setup = JSON.parse(await readFile(join(work, 'setup.json'), 'utf8'))
    const publicKeySha256 = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex')
    if (evidence.format !== 'windows-setup-kit' || !evidence.production ||
        JSON.stringify(evidence.source) !== JSON.stringify(source) ||
        evidence.version !== source.version || setup.version !== source.version ||
        evidence.channel !== manifest || productionChannel(setup.channel.manifest) !== manifest ||
        !key.equals(createPublicKey(setup.channel.publicKey)) || evidence.publicKeySha256 !== publicKeySha256)
      throw new Error('Signed setup archive channel, version or release key does not match Pages')
    const media = join(work, 'media')
    // A renewal is separately signed by the same release key; it may update
    // expiry, but must describe exactly the immutable offline media.
    if (renewed) await copyFile(renewed, join(media, 'current.json'))
    const assets = await verifyMedia(media, key, {
      version: source.version, platform: 'win32', arch: 'x64',
      desktop: Object.keys(evidence.artifacts).some(name => /^media\/ivoraige-.*-desktop\.tgz$/.test(name)),
      mineru: Object.keys(evidence.artifacts).some(name => /^media\/ivoraige-mineru-.*\.tgz$/.test(name)),
    })
    const files = ['current.json', ...Object.values(assets).map(item => item.file)]
    // Refuse existing site output and publish only the online catalog + its
    // declared members; never copy offline.json or setup keys into Pages.
    await mkdir(output)
    const directory = join(output, ...segments)
    if (segments.length) await mkdir(directory, { recursive: true })
    for (const file of files) await copyFile(join(media, file), join(directory, file))
    await writeFile(join(output, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Ivoraige update channel</title><h1>Ivoraige update channel</h1><p>Use the official release to install Ivoraige.</p>\n')
    return { source: source.sourceCommit, channel: manifest, publicKeySha256, files, sitePath, output: resolve(output) }
  } finally { await rm(work, { recursive: true, force: true }) }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    archive: { type: 'string' }, key: { type: 'string' }, channel: { type: 'string' },
    output: { type: 'string' }, 'site-path': { type: 'string' }, renewed: { type: 'string' },
  } })
  const { archive, key, channel, output, renewed } = values
  if (!archive || !key || !channel || !output)
    throw new Error('Usage: stage-pages.mjs --archive OFFLINE_ZIP --key TRUSTED_PUBLIC_KEY --channel URL --output NEW_SITE [--renewed SIGNED_CURRENT_JSON]')
  const source = await releaseInfo(resolve(process.cwd()))
  console.log(JSON.stringify(await stagePages({ archive, key: createPublicKey(await readFile(key)),
    source, channel, output, sitePath: values['site-path'], renewed }), null, 2))
}
