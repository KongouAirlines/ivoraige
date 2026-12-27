// SPDX-License-Identifier: MIT
// Build, Pages and renewal all use the installed updater's signed-document rules.
import { hash } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { verifyWindowsCatalog, verifyWindowsUpdate } from '../src/windows-update-plan.mjs'
import { digestFile, productionChannel } from './release-signing.mjs'

export const limits = { 'current.json': 16 * 1024 ** 2, 'update.json': 65536 }

export function releaseIdentity(source, channel, key, production) {
  if (typeof production !== 'boolean' || !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(source.version) ||
      (production && (source.sourceTree !== 'clean' || !/^[0-9a-f]{40}$/.test(source.sourceCommit))))
    throw new Error('Production setup requires a clean source checkout and matching version')
  if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')
  const url = new URL(production ? productionChannel(channel) : channel)
  if (url.href !== channel || url.search || url.hash || !url.pathname.endsWith('/current.json') ||
      (!production && channel !== 'https://fixture.invalid/current.json' &&
        !(url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password)))
    throw new Error('Unexpected Windows release channel for this build')
  return { format: 'windows-setup-release', version: source.version, source, production, channel,
    publicKeySha256: hash('sha256', key.export({ type: 'spki', format: 'der' })) }
}

export function releaseFiles(version) {
  const prefix = 'ivoraige-' + version + '-windows-x64-'
  return { online: prefix + 'online.exe', offline: prefix + 'offline.exe', channel: prefix + 'channel.tar' }
}

export async function checkMembers(directory, files, subdirectory) {
  if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a regular release directory')
  const expected = new Set(files)
  if (subdirectory) expected.add(subdirectory)
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!expected.delete(entry.name) || !(entry.name === subdirectory ? entry.isDirectory() : entry.isFile()))
      throw new Error('Unexpected release member: ' + entry.name)
  }
  if (expected.size) throw new Error('Missing release member: ' + expected.values().next().value)
}

export async function checkBytes(directory, asset) {
  const actual = await digestFile(join(directory, asset.file))
  if (actual.bytes !== asset.bytes || actual.sha256 !== asset.sha256)
    throw new Error('Release asset length or digest mismatch: ' + asset.file)
}

export function programFiles(catalog) {
  // The Microsoft installer is embedded, never a separately hosted asset.
  return Object.entries(catalog.assets).filter(([id]) => id !== 'webview2').map(([, asset]) => asset)
}

export function verifyDocuments(documents, key, options) {
  for (const [file, limit] of Object.entries(limits))
    if (documents[file].length > limit) throw new Error('Windows document exceeds size limit: ' + file)
  const current = verifyWindowsCatalog(JSON.parse(documents['current.json']), key, options)
  const update = verifyWindowsUpdate(JSON.parse(documents['update.json']), key, options)
  if (current.version !== update.version || current.expires !== update.expires ||
      !isDeepStrictEqual(current.entries, update.entries))
    throw new Error('Windows catalog and update offer do not match')
  return { current, update }
}
