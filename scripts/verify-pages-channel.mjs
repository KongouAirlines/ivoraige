// SPDX-License-Identifier: MIT
import { createHash, createPublicKey, hash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { productionChannel } from './release-signing.mjs'
import { limits, programFiles, verifyDocuments } from './windows-release-channel.mjs'

// Read-only post-deploy probe. Only direct HTTPS responses are accepted.
export async function verifyPagesChannel({ channel, key, version, manifestSha256, updateSha256, fetcher = fetch }) {
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')
  const url = productionChannel(channel)
  if (!url.endsWith('/current.json') || new URL(url).search || !version) throw new Error('Expected channel URL and version')
  async function body(file) {
    const response = await fetcher(new URL(file, url), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(120000) })
    if (response.status !== 200 || !response.body) throw new Error('Update channel did not return direct HTTP 200: ' + file)
    return response.body
  }
  const expected = { 'current.json': manifestSha256, 'update.json': updateSha256 }
  const documents = {}, digests = {}
  for (const [file, limit] of Object.entries(limits)) {
    const chunks = []
    let size = 0
    for await (const chunk of await body(file)) {
      if ((size += chunk.length) > limit) throw new Error('Published document exceeds updater size limit: ' + file)
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    documents[file] = bytes
    digests[file] = hash('sha256', bytes)
    if (expected[file] !== undefined && expected[file] !== digests[file])
      throw new Error('Published document differs from the staged candidate: ' + file)
  }
  const { current, update } = verifyDocuments(documents, key, { version })
  const assets = [...programFiles(current), update.installer]
  for (const asset of assets) {
    const digest = createHash('sha256')
    let length = 0
    for await (const chunk of await body(asset.file)) {
      if ((length += chunk.length) > asset.bytes) throw new Error('Published asset exceeds signed size: ' + asset.file)
      digest.update(chunk)
    }
    if (length !== asset.bytes || digest.digest('hex') !== asset.sha256)
      throw new Error('Published asset differs from signed digest: ' + asset.file)
  }
  return { channel: url, version, manifestSha256: digests['current.json'], updateSha256: digests['update.json'],
    files: assets.map(asset => asset.file) }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    channel: { type: 'string' }, key: { type: 'string' }, version: { type: 'string' },
    'manifest-sha256': { type: 'string' }, 'update-sha256': { type: 'string' },
  } })
  if (!values.channel || !values.key || !values.version)
    throw new Error('Usage: verify-pages-channel.mjs --channel URL --key TRUSTED_PUBLIC_KEY --version VERSION [--manifest-sha256 SHA256 --update-sha256 SHA256]')
  console.log(JSON.stringify(await verifyPagesChannel({ channel: values.channel,
    key: createPublicKey(await readFile(values.key)), version: values.version,
    manifestSha256: values['manifest-sha256'], updateSha256: values['update-sha256'] }), null, 2))
}
