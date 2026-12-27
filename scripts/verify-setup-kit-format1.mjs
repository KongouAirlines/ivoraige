// Verify a candidate's exact files and signatures against an independently
// established release public key, before any upload or installation.
import { createHash, createPublicKey } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { productionChannel, digestFile, verifyMedia, readSignedEvidence } from './release-signing.mjs'
import { releaseInfo } from './release-docs.mjs'

export async function verifySetupKit(kitPath, key, source, { online = false } = {}) {
  const kit = resolve(kitPath)
  const evidence = await readSignedEvidence(kit, key)
  if (source.sourceTree !== 'clean' || evidence.format !== 'windows-setup-kit' ||
      !evidence.production || evidence.version !== source.version || JSON.stringify(evidence.source) !== JSON.stringify(source))
    throw new Error('Setup evidence does not match this clean source checkout')
  const setup = JSON.parse(await readFile(join(kit, 'setup.json'), 'utf8'))
  if (setup.version !== source.version || productionChannel(setup.channel.manifest) !== evidence.channel ||
      !key.equals(createPublicKey(setup.channel.publicKey)) ||
      evidence.publicKeySha256 !== createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex'))
    throw new Error('Setup configuration does not match trusted release identity')
  const actual = Object.create(null)
  async function inventory(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const name = relative(kit, path).replaceAll('\\', '/')
      if (entry.isDirectory()) await inventory(path)
      else if (!['build-evidence.json', 'build-evidence.sig'].includes(name)) actual[name] = await digestFile(path)
    }
  }
  await inventory(kit)
  // The signed full inventory also defines the exact online subset. An offline
  // verifier never silently downgrades to online verification when media is missing.
  const expected = Object.fromEntries(Object.entries(evidence.artifacts).filter(([name]) => !online || !name.startsWith('media/')))
  if (Object.keys(actual).length !== Object.keys(expected).length ||
      Object.entries(actual).some(([name, file]) =>
        !Object.hasOwn(expected, name) || expected[name].bytes !== file.bytes || expected[name].sha256 !== file.sha256))
    throw new Error('Setup kit members differ from build evidence')
  for (const [name, hash] of Object.entries(setup.files))
    if (actual[name]?.sha256 !== hash) throw new Error('Setup pinned tool differs from configuration')
  for (const file of ['setup.json', 'ivoraige-setup.exe', 'ivoraige-cli.exe'])
    if (!actual[file]) throw new Error('Setup entry is missing')
  // Offline kit verification authenticates the historical online catalog too,
  // but its expiry governs network use, not the immutable offline media.
  // Production builds and online channel staging still use real-time freshness.
  if (!online) await verifyMedia(join(kit, 'media'), key, {
    version: source.version, platform: 'win32', arch: 'x64', now: 0,
    desktop: Object.keys(actual).some(name => /^media\/ivoraige-.*-desktop\.tgz$/.test(name)),
    mineru: Object.keys(actual).some(name => /^media\/ivoraige-mineru-.*\.tgz$/.test(name)),
  })
  return { verified: 'setup kit signatures and recorded digests', mode: online ? 'online' : 'offline', source, files: Object.keys(actual).length,
    caveat: 'Not an Authenticode verification or runtime acceptance' }
}

// Check an individual downloadable ZIP before extraction. The signed archive
// evidence (both files) must be supplied alongside it; the other ZIP is optional.
export async function verifySetupArchive(archivePath, key, source, mode) {
  if (!['online', 'offline'].includes(mode)) throw new Error('Expected online or offline archive mode')
  const archive = resolve(archivePath)
  const evidence = await readSignedEvidence(dirname(archive), key)
  if (source.sourceTree !== 'clean' || evidence.format !== 'windows-setup-archives' ||
      JSON.stringify(evidence.source) !== JSON.stringify(source))
    throw new Error('Setup archive evidence does not match this clean source checkout')
  const expected = evidence.artifacts[mode]
  if (!expected || basename(archive) !== expected.file) throw new Error('Setup archive name or mode differs from signed evidence')
  const actual = await digestFile(archive)
  if (expected.bytes !== actual.bytes || expected.sha256 !== actual.sha256)
    throw new Error('Setup archive bytes differ from signed evidence')
  return { verified: 'setup archive signature and exact bytes', source, mode, ...actual,
    caveat: 'Not an Authenticode verification or runtime acceptance' }
}

if (import.meta.main) {
  const [kitPath, keyPath, mode, ...extra] = process.argv.slice(2)
  if (!kitPath || !keyPath || extra.length || (mode && !['--online', '--archive-online', '--archive-offline'].includes(mode)))
    throw new Error('Usage: verify-setup-kit-format1.mjs KIT_DIR_OR_ZIP TRUSTED_PUBLIC_KEY_FILE [--online|--archive-online|--archive-offline]')
  const key = createPublicKey(await readFile(keyPath))
  const source = await releaseInfo(resolve(import.meta.dirname, '..'))
  const result = mode?.startsWith('--archive-')
    ? await verifySetupArchive(kitPath, key, source, mode.slice('--archive-'.length))
    : await verifySetupKit(kitPath, key, source, { online: mode === '--online' })
  console.log(JSON.stringify(result, null, 2))
}
