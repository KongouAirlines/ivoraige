// Verify a candidate's exact files and signatures against an independently
// established release public key, before any upload or installation.
import { createHash, createPublicKey } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { productionChannel, digestFile, verifyMedia } from './release-signing.mjs'
import { releaseInfo } from './release-docs.mjs'

export async function verifySetupKit(kitPath, key, source) {
  const kit = resolve(kitPath)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')
  const evidence = JSON.parse(await readFile(join(kit, 'build-evidence.json'), 'utf8'))
  if (source.sourceTree !== 'clean' || evidence.format !== 'windows-setup-kit' ||
      !evidence.production || evidence.version !== source.version || JSON.stringify(evidence.source) !== JSON.stringify(source))
    throw new Error('Setup evidence does not match this clean source checkout')
  const setup = JSON.parse(await readFile(join(kit, 'setup.json'), 'utf8'))
  if (setup.version !== source.version || productionChannel(setup.channel.manifest) !== evidence.channel ||
      !key.equals(createPublicKey(setup.channel.publicKey)) ||
      evidence.publicKeySha256 !== createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex'))
    throw new Error('Setup configuration does not match trusted release identity')
  const actual = {}
  async function inventory(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const name = relative(kit, path).replaceAll('\\', '/')
      if (entry.isDirectory()) await inventory(path)
      else if (name !== 'build-evidence.json') actual[name] = await digestFile(path)
      else if (!(await lstat(path)).isFile()) throw new Error('Invalid build evidence member')
    }
  }
  await inventory(kit)
  if (Object.keys(actual).length !== Object.keys(evidence.artifacts).length ||
      Object.entries(actual).some(([name, file]) =>
        evidence.artifacts[name]?.bytes !== file.bytes || evidence.artifacts[name]?.sha256 !== file.sha256))
    throw new Error('Setup kit members differ from build evidence')
  for (const [name, hash] of Object.entries(setup.files))
    if (actual[name]?.sha256 !== hash) throw new Error('Setup pinned tool differs from configuration')
  for (const file of ['setup.json', 'ivoraige-setup.exe', 'ivoraige-cli.exe'])
    if (!actual[file]) throw new Error('Setup entry is missing')
  await verifyMedia(join(kit, 'media'), key, {
    version: source.version, platform: 'win32', arch: 'x64',
    desktop: Object.keys(actual).some(name => /^media\/ivoraige-.*-desktop\.tgz$/.test(name)),
    mineru: Object.keys(actual).some(name => /^media\/ivoraige-mineru-.*\.tgz$/.test(name)),
  })
  return { verified: 'setup kit signatures and recorded digests', source, files: Object.keys(actual).length,
    caveat: 'Not an Authenticode verification or runtime acceptance' }
}

if (import.meta.main) {
  const [kitPath, keyPath, ...extra] = process.argv.slice(2)
  if (!kitPath || !keyPath || extra.length) throw new Error('Usage: verify-setup-kit.mjs KIT_DIR TRUSTED_PUBLIC_KEY_FILE')
  const key = createPublicKey(await readFile(keyPath))
  const source = await releaseInfo(resolve(import.meta.dirname, '..'))
  console.log(JSON.stringify(await verifySetupKit(kitPath, key, source), null, 2))
}
