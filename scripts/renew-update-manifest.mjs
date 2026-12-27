// SPDX-License-Identifier: MIT
import { createPublicKey, sign } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { releaseInfo } from './release-docs.mjs'
import { productionChannel, setupSigning } from './release-signing.mjs'
import { readChannelArchive } from './verify-setup-kit.mjs'

// The signed channel archive, original online EXE and release evidence remain
// immutable. Sign only an extended expiry on the two authenticated snapshots.
export async function renewCurrent({ archive, source, channel, privateKey, publicKey, output, now = Date.now() }) {
  if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519' ||
      !createPublicKey(privateKey).equals(publicKey)) throw new Error('Release Ed25519 keys do not match')
  const original = await readChannelArchive({ archive, source, channel: productionChannel(channel), key: publicKey })
  const expires = now + 30 * 86400000
  if (!Number.isSafeInteger(expires) || expires <= original.current.expires)
    throw new Error('Renewal must extend the original expiration')
  const renewal = { expires }
  for (const kind of ['current', 'update']) {
    const bytes = Buffer.from(JSON.stringify({ ...original[kind], expires }))
    renewal[kind] = sign(null, bytes, privateKey).toString('base64')
  }
  await writeFile(output, JSON.stringify(renewal) + '\n', { flag: 'wx' })
  return { version: source.version, expires: new Date(expires).toISOString(), output: resolve(output) }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { archive: { type: 'string' }, channel: { type: 'string' }, output: { type: 'string' } } })
  if (!values.archive || !values.channel || !values.output)
    throw new Error('Usage: renew-update-manifest.mjs --archive CHANNEL_TAR --channel URL --output NEW_RENEWAL_JSON')
  const source = await releaseInfo(resolve(process.cwd()))
  if (source.sourceTree !== 'clean') throw new Error('Renewal requires the clean release source checkout')
  const { privateKey, publicKey } = await setupSigning({ production: true, channel: values.channel })
  console.log(JSON.stringify(await renewCurrent({ ...values, source, privateKey, publicKey }), null, 2))
}
