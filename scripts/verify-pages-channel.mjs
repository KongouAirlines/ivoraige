import { createHash, createPublicKey } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { productionChannel, verifyEnvelope } from './release-signing.mjs'

const maxBytes = 512 * 1024 * 1024

// Use only direct HTTPS responses as the installed updater does; no redirects.
// This is a read-only post-deploy probe, never a publication operation.
export async function verifyPagesChannel({ channel, key, version, manifestSha256, fetcher = fetch }) {
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')
  const url = productionChannel(channel)
  async function body(path) {
    const response = await fetcher(path, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(120000) })
    if (response.status !== 200 || !response.body) throw new Error('Update channel did not return direct HTTP 200: ' + path)
    return response.body
  }
  const chunks = []
  let size = 0
  for await (const chunk of await body(url)) {
    if ((size += chunk.length) > 65536) throw new Error('Update catalog exceeds updater size limit')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (manifestSha256 && manifestSha256 !== digest) throw new Error('Published catalog differs from the staged candidate')
  const assets = verifyEnvelope(JSON.parse(bytes), key, { offline: false, version, platform: 'win32', arch: 'x64' })
  const bootstrap = ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']
  const required = ['core', 'web', ...bootstrap]
  if (required.some(name => !assets[name])) throw new Error('Update catalog lacks a required asset')
  const names = new Set()
  for (const [name, asset] of Object.entries(assets)) {
    if (![...required, 'desktop', 'mineru'].includes(name) ||
        !(bootstrap.includes(name) ? asset.file === name : /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}\.tgz$/.test(asset.file)) ||
        names.has(asset.file) || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || asset.bytes > maxBytes)
      throw new Error('Invalid update asset descriptor')
    names.add(asset.file)
    const hash = createHash('sha256')
    let length = 0
    for await (const chunk of await body(new URL(asset.file, url))) {
      if ((length += chunk.length) > asset.bytes) throw new Error('Published asset exceeds signed size: ' + asset.file)
      hash.update(chunk)
    }
    if (length !== asset.bytes || hash.digest('hex') !== asset.sha256)
      throw new Error('Published asset differs from signed digest: ' + asset.file)
  }
  return { channel: url, version, manifestSha256: digest, files: [...names] }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    channel: { type: 'string' }, key: { type: 'string' }, version: { type: 'string' }, 'manifest-sha256': { type: 'string' },
  } })
  if (!values.channel || !values.key || !values.version)
    throw new Error('Usage: verify-pages-channel.mjs --channel URL --key TRUSTED_PUBLIC_KEY --version VERSION [--manifest-sha256 SHA256]')
  console.log(JSON.stringify(await verifyPagesChannel({ channel: values.channel,
    key: createPublicKey(await readFile(values.key)), version: values.version, manifestSha256: values['manifest-sha256'] }), null, 2))
}
