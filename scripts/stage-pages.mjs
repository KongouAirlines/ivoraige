// SPDX-License-Identifier: MIT
import { createPublicKey } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { assembleDirectory } from './build-managed-update.mjs'
import { releaseInfo } from './release-docs.mjs'
import { productionChannel } from './release-signing.mjs'
import { readChannelArchive } from './verify-setup-kit.mjs'
import { programFiles, verifyDocuments } from './windows-release-channel.mjs'

async function applyRenewal(path, original, key, version) {
  const renewal = JSON.parse(await readFile(path))
  if (Object.keys(renewal).length !== 3 || !Number.isSafeInteger(renewal.expires) ||
      renewal.expires <= original.current.expires)
    throw new Error('Renewal must extend the original expiration')
  // The dispatch input contains signatures only. All other fields come
  // exclusively from the verified release archive, including the installer.
  const documents = {}
  for (const kind of ['current', 'update']) {
    const payload = Buffer.from(JSON.stringify({ ...original[kind], expires: renewal.expires })).toString('base64')
    documents[kind + '.json'] = Buffer.from(JSON.stringify({ payload, signature: renewal[kind] }))
  }
  verifyDocuments(documents, key, { version })
  return documents
}

// Prepare an inert site from the channel archive, online EXE and detached
// evidence. No offline installer or Microsoft redistribution is needed here.
export async function stagePages({ archive, key, source, channel, output, sitePath = 'updates/windows-x64', renewed }) {
  const manifest = productionChannel(channel)
  const segments = sitePath ? sitePath.split('/') : []
  if (segments.some(part => !/^[a-zA-Z0-9_-]+$/.test(part)) ||
      !new URL(manifest).pathname.endsWith('/' + [...segments, 'current.json'].join('/')) ||
      new URL(manifest).search)
    throw new Error('Pages channel does not match its static site path')
  return assembleDirectory(output, async stage => {
    const directory = join(stage, ...segments)
    if (segments.length) await mkdir(directory, { recursive: true })
    const original = await readChannelArchive({ archive, key, source, channel: manifest, output: directory,
      now: renewed ? 0 : Date.now() })
    const documents = renewed ? await applyRenewal(renewed, original, key, source.version) : original.documents
    for (const [name, bytes] of Object.entries(documents)) await writeFile(join(directory, name), bytes, { flag: 'wx' })
    await writeFile(join(stage, 'index.html'), '<!doctype html><meta charset="utf-8"><title>ivoraige updates</title><h1>ivoraige updates</h1><p>Use the official release to install ivoraige.</p>\n')
    const files = [...Object.keys(documents), original.update.installer.file, ...programFiles(original.current).map(a => a.file)]
    return { source: source.sourceCommit, channel: manifest, publicKeySha256: original.evidence.publicKeySha256,
      files, sitePath, output: resolve(output) }
  })
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    archive: { type: 'string' }, key: { type: 'string' }, channel: { type: 'string' },
    output: { type: 'string' }, 'site-path': { type: 'string' }, renewed: { type: 'string' },
  } })
  const { archive, key, channel, output, renewed } = values
  if (!archive || !key || !channel || !output)
    throw new Error('Usage: stage-pages.mjs --archive CHANNEL_TAR --key TRUSTED_PUBLIC_KEY --channel URL --output NEW_SITE [--renewed RENEWAL_JSON]')
  const source = await releaseInfo(resolve(process.cwd()))
  console.log(JSON.stringify(await stagePages({ archive, key: createPublicKey(await readFile(key)),
    source, channel, output, sitePath: values['site-path'], renewed }), null, 2))
}
