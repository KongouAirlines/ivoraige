// SPDX-License-Identifier: MIT
import { createHash, createPublicKey } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual } from 'node:util'
import { list as listTar } from 'tar'
import { releaseInfo } from './release-docs.mjs'
import { readSignedEvidence } from './release-signing.mjs'
import { checkBytes, checkMembers, limits, programFiles, releaseFiles, releaseIdentity, verifyDocuments } from './windows-release-channel.mjs'

async function trustedRelease(directory, key, source, production) {
  const { artifacts, ...identity } = await readSignedEvidence(directory, key)
  const names = releaseFiles(source.version)
  if (!isDeepStrictEqual(identity, releaseIdentity(source, identity.channel, key, production)) ||
      !artifacts || Object.keys(artifacts).length !== Object.keys(names).length)
    throw new Error('Setup evidence does not match release source, key or mode')
  for (const [mode, file] of Object.entries(names)) {
    const item = artifacts[mode]
    if (item?.file !== file || Object.keys(item).length !== 3 || !Number.isSafeInteger(item.bytes) ||
        item.bytes < 1 || !/^[a-f0-9]{64}$/.test(item.sha256))
      throw new Error('Invalid signed Windows artifact descriptor: ' + mode)
  }
  if (artifacts.online.sha256 === artifacts.offline.sha256) throw new Error('Expected distinct Windows installers')
  return { ...identity, artifacts }
}

// A single user download can be verified with its detached evidence and an
// independent key. This does not execute or extract the Windows installer.
export async function verifySetupArchive(path, key, source, mode, { production = true } = {}) {
  const directory = dirname(resolve(path))
  const { artifacts } = await trustedRelease(directory, key, source, production)
  if (!Object.hasOwn(artifacts, mode) || basename(path) !== artifacts[mode].file)
    throw new Error('Setup filename or mode differs from signed release')
  await checkBytes(directory, artifacts[mode])
  return { mode, source, production, ...artifacts[mode] }
}

// Authenticate the immutable archive before interpreting it. Only signed
// component names may become output paths. No generic archive extraction.
export async function readChannelArchive({ archive, key, source, channel, output, full = false, production = true, now = 0 }) {
  const directory = dirname(resolve(archive))
  const evidence = await trustedRelease(directory, key, source, production)
  const { artifacts } = evidence
  if (basename(archive) !== artifacts.channel.file || (channel !== undefined && channel !== evidence.channel))
    throw new Error('Release channel or archive name does not match the requested site')
  await checkBytes(directory, artifacts.channel)
  if (output) await copyFile(join(directory, artifacts.online.file), join(output, artifacts.online.file))
  await checkBytes(output ?? directory, artifacts.online)
  const loose = join(directory, 'channel')
  if (full) {
    await checkMembers(directory, [...Object.values(artifacts).map(a => a.file), 'build-evidence.json', 'build-evidence.sig'], 'channel')
    await checkBytes(directory, artifacts.offline)
  }
  const documents = {}
  const remaining = new Map()
  let pair
  await listTar({ file: archive, strict: true, async onEntry(entry) {
    const file = entry.path
    if (entry.type !== 'File') throw new Error('Unexpected Windows channel member type')
    if (!pair) {
      if (!Object.hasOwn(limits, file) || Object.hasOwn(documents, file) || entry.size > limits[file])
        throw new Error('Expected signed current.json and update.json before channel payloads')
      documents[file] = Buffer.from(await entry.bytes())
      if (Object.keys(documents).length !== 2) return
      // Expiration governs network use, not archived evidence or offline media.
      pair = verifyDocuments(documents, key, { version: source.version, now })
      if (!isDeepStrictEqual(pair.update.installer, artifacts.online))
        throw new Error('Signed update installer differs from release evidence')
      for (const asset of programFiles(pair.current)) remaining.set(asset.file, asset)
      if (full) {
        await checkMembers(loose, [...Object.keys(documents), ...remaining.keys()])
        for (const [name, bytes] of Object.entries(documents)) {
          if (!bytes.equals(await readFile(join(loose, name)))) throw new Error('Channel document differs from archive')
        }
      }
      return
    }
    const asset = remaining.get(file)
    if (!asset || entry.size !== asset.bytes) throw new Error('Unexpected or duplicate channel payload: ' + file)
    remaining.delete(file)
    const hash = createHash('sha256')
    async function* checked() {
      for await (const chunk of entry.body) {
        hash.update(chunk)
        yield chunk
      }
      if (hash.digest('hex') !== asset.sha256) throw new Error('Archived payload digest mismatch: ' + file)
    }
    if (output) await pipeline(checked(), createWriteStream(join(output, file), { flags: 'wx' }))
    else for await (const _ of checked()) { /* verify without materializing */ }
    if (full) await checkBytes(loose, asset)
  } })
  if (!pair || remaining.size) throw new Error('Incomplete signed Windows channel')
  return { evidence, documents, ...pair }
}

export async function verifySetupKit(directory, key, source, { production = true } = {}) {
  const archive = join(directory, releaseFiles(source.version).channel)
  const { evidence } = await readChannelArchive({ archive, key, source, production, full: true })
  return { verified: 'signed Windows release, both installers and channel contents', ...evidence,
    caveat: 'Does not verify Authenticode or runtime behavior' }
}

if (import.meta.main) {
  const [path, trusted, ...args] = process.argv.slice(2)
  const production = !args.includes('--test')
  const modes = args.filter(value => value !== '--test')
  if (!path || !trusted || new Set(args).size !== args.length || modes.length > 1 ||
      (modes.length && !['--online', '--offline', '--channel'].includes(modes[0])))
    throw new Error('Usage: verify-setup-kit.mjs RELEASE_DIR_OR_FILE TRUSTED_PUBLIC_KEY [--online|--offline|--channel] [--test]')
  const key = createPublicKey(await readFile(trusted))
  const source = await releaseInfo(resolve(import.meta.dirname, '..'))
  const result = modes.length
    ? await verifySetupArchive(path, key, source, modes[0].slice(2), { production })
    : await verifySetupKit(path, key, source, { production })
  console.log(JSON.stringify(result, null, 2))
}
