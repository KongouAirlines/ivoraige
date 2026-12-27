// Production release configuration. Secrets are read only from caller-provided files.
import { createPrivateKey, createPublicKey, generateKeyPairSync, createHash, sign, verify } from 'node:crypto'
import { readFile, lstat, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'

export function productionChannel(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('Production channel must be an HTTPS URL') }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      /(?:^|\.)(?:invalid|test|localhost|example)$/.test(host) ||
      /(?:^|\.)example\.(?:com|net|org)$/.test(host) ||
      host === '127.0.0.1' || host === '[::1]' || host === '0.0.0.0')
    throw new Error('Production channel must be a non-placeholder HTTPS URL without credentials or fragment')
  return url.href
}

export async function setupSigning(options, env = process.env, loadKey = readFile) {
  if (!options.production) {
    return { ...generateKeyPairSync('ed25519'), channel: 'https://fixture.invalid/current.json' }
  }
  const channel = productionChannel(options.channel)
  if (!env.IVORAIGE_RELEASE_KEY_FILE || !env.IVORAIGE_RELEASE_PUBLIC_KEY_FILE)
    throw new Error('Production requires IVORAIGE_RELEASE_KEY_FILE and IVORAIGE_RELEASE_PUBLIC_KEY_FILE')
  const privateKey = createPrivateKey(await loadKey(env.IVORAIGE_RELEASE_KEY_FILE))
  const publicKey = createPublicKey(await loadKey(env.IVORAIGE_RELEASE_PUBLIC_KEY_FILE))
  if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519' ||
      !createPublicKey(privateKey).equals(publicKey))
    throw new Error('Production Ed25519 signing and public keys do not match')
  return { privateKey, publicKey, channel }
}

export async function digestFile(path) {
  const file = await lstat(path)
  if (!file.isFile()) throw new Error('Release member is not a regular file')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { bytes: file.size, sha256: hash.digest('hex') }
}

export function authenticatedPayload(envelope, key) {
  if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')
  const payload = Buffer.from(envelope.payload, 'base64')
  if (!verify(null, payload, key, Buffer.from(envelope.signature, 'base64')))
    throw new Error('Release manifest signature mismatch')
  return JSON.parse(payload)
}

// Sign the exact serialized evidence bytes, not a hash supplied by the kit.
// The detached signature is excluded from the inventory to avoid a cycle.
export async function writeSignedEvidence(directory, evidence, privateKey) {
  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519')
    throw new Error('Expected Ed25519 signing key')
  const bytes = Buffer.from(JSON.stringify(evidence, null, 2) + '\n')
  await writeFile(join(directory, 'build-evidence.json'), bytes, { flag: 'wx' })
  await writeFile(join(directory, 'build-evidence.sig'), sign(null, bytes, privateKey), { flag: 'wx' })
}

export async function readSignedEvidence(directory, publicKey) {
  if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519')
    throw new Error('Expected Ed25519 public key')
  const evidencePath = join(directory, 'build-evidence.json')
  const signaturePath = join(directory, 'build-evidence.sig')
  for (const path of [evidencePath, signaturePath])
    if (!(await lstat(path)).isFile()) throw new Error('Invalid build evidence member')
  const bytes = await readFile(evidencePath)
  const signature = await readFile(signaturePath)
  if (signature.length !== 64 || !verify(null, bytes, publicKey, signature))
    throw new Error('Release build evidence signature mismatch')
  return JSON.parse(bytes)
}
