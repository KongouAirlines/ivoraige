import { createPublicKey, sign } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { releaseInfo } from './release-docs.mjs'
import { setupSigning, verifyMedia } from './release-signing.mjs'

// Renew the online catalog only. Never alter the original signed release kit.
export async function renewCurrent({ media, privateKey, publicKey, version, output, now = Date.now(), readCurrent = readFile }) {
  if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519' ||
      !createPublicKey(privateKey).equals(publicKey)) throw new Error('Release Ed25519 keys do not match')
  const files = await readdir(media)
  const current = JSON.parse(await readCurrent(join(media, 'current.json'), 'utf8'))
  // Authenticate a previously issued catalog even if its online lifetime has
  // passed; verification of all installed media still uses its original hashes.
  // This exception is local signing preparation, never used by the updater.
  await verifyMedia(media, publicKey, { version, platform: 'win32', arch: 'x64', now: 0,
    desktop: files.some(name => /^ivoraige-.*-desktop\.tgz$/.test(name)),
    mineru: files.some(name => /^ivoraige-mineru-.*\.tgz$/.test(name)),
  }, { onlineEnvelope: current })
  const payload = JSON.parse(Buffer.from(current.payload, 'base64'))
  payload.expires = now + 30 * 86400000
  const bytes = Buffer.from(JSON.stringify(payload))
  const envelope = { payload: bytes.toString('base64'), signature: sign(null, bytes, privateKey).toString('base64') }
  await writeFile(output, JSON.stringify(envelope) + '\n', { flag: 'wx' })
  return { version, expires: new Date(payload.expires).toISOString(), output: resolve(output) }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { media: { type: 'string' }, channel: { type: 'string' }, output: { type: 'string' } } })
  if (!values.media || !values.channel || !values.output)
    throw new Error('Usage: renew-update-manifest.mjs --media IMMUTABLE_KIT_MEDIA --channel URL --output NEW_CURRENT_JSON')
  const source = await releaseInfo(resolve(process.cwd()))
  if (source.sourceTree !== 'clean') throw new Error('Renewal requires the clean release source checkout')
  const { privateKey, publicKey } = await setupSigning({ production: true, channel: values.channel })
  console.log(JSON.stringify(await renewCurrent({ media: values.media, privateKey, publicKey,
    version: source.version, output: values.output }), null, 2))
}
