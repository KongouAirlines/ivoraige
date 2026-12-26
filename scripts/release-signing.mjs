// Production release configuration. Secrets are read only from caller-provided files.
import { createPrivateKey, createPublicKey, generateKeyPairSync, createHash, sign, verify } from 'node:crypto'
import { readFile, lstat, readdir, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

export function parseSetupArgs(args) {
  if (!args.includes('--production')) {
    if (args.length > 2 || args.some(value => value.startsWith('--')))
      throw new Error('Usage: build-setup-format1.mjs [DESKTOP_EXE [ALTERNATE_NODE_EXE]], or --production --channel URL [--desktop EXE]')
    return { production: false, desktop: args[0], alternate: args[1], mineru: true }
  }
  const { values } = parseArgs({ args, options: {
    production: { type: 'boolean' }, channel: { type: 'string' },
    desktop: { type: 'string' },
  } })
  if (!values.channel) throw new Error('Production setup requires --channel HTTPS_URL')
  return { production: true, channel: values.channel, desktop: values.desktop, mineru: false }
}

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

export async function setupSigning(options, env = process.env) {
  if (!options.production) {
    return { ...generateKeyPairSync('ed25519'), channel: 'https://fixture.invalid/current.json' }
  }
  const channel = productionChannel(options.channel)
  if (!env.IVORAIGE_RELEASE_KEY_FILE || !env.IVORAIGE_RELEASE_PUBLIC_KEY_FILE)
    throw new Error('Production requires IVORAIGE_RELEASE_KEY_FILE and IVORAIGE_RELEASE_PUBLIC_KEY_FILE')
  const privateKey = createPrivateKey(await readFile(env.IVORAIGE_RELEASE_KEY_FILE))
  const publicKey = createPublicKey(await readFile(env.IVORAIGE_RELEASE_PUBLIC_KEY_FILE))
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

export function verifyEnvelope(envelope, key, { offline, version, platform, arch, now = Date.now() }) {
  const manifest = authenticatedPayload(envelope, key)
  if (manifest.product !== 'ivoraige' || manifest.format !== 1 || manifest.version !== version ||
      manifest.platform !== platform || manifest.arch !== arch ||
      (offline ? manifest.offline !== true : manifest.offline || !Number.isSafeInteger(manifest.expires) || manifest.expires <= now))
    throw new Error('Release manifest identity or validity mismatch')
  return manifest.assets
}

// Check both signed media envelopes against their externally established key,
// including every declared file. An extra file is not part of the release kit.
export async function verifyMedia(directory, key, identity, { onlineEnvelope } = {}) {
  const load = async name => JSON.parse(await readFile(join(directory, name), 'utf8'))
  const offline = verifyEnvelope(await load('offline.json'), key, { ...identity, offline: true })
  // The signing caller can supply its already-read snapshot so validation and signing use identical bytes.
  const online = verifyEnvelope(onlineEnvelope ?? await load('current.json'), key, { ...identity, offline: false })
  const expected = new Set(['offline.json', 'current.json'])
  const bootstrap = ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']
  const required = ['core', 'web', ...bootstrap]
  if (identity.desktop) required.push('desktop')
  if (identity.mineru) required.push('mineru')
  if (Object.keys(offline).length !== required.length || Object.keys(online).length !== required.length ||
      required.some(name => !offline[name] || !online[name])) throw new Error('Release asset selections differ')
  for (const name of required) {
    const item = offline[name]
    const other = online[name]
    if (item.file !== other.file || item.bytes !== other.bytes || item.sha256 !== other.sha256 ||
        !(bootstrap.includes(name) ? item.file === name : /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}\.tgz$/.test(item.file)) ||
        expected.has(item.file)) throw new Error('Release asset descriptor mismatch')
    expected.add(item.file)
    const actual = await digestFile(join(directory, item.file))
    if (actual.bytes !== item.bytes || actual.sha256 !== item.sha256) throw new Error('Release asset digest mismatch')
  }
  const members = await readdir(directory)
  if (members.length !== expected.size || members.some(name => !expected.has(name)))
    throw new Error('Unexpected file in release media')
  return offline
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
