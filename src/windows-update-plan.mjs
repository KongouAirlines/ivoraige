// SPDX-License-Identifier: MIT
// Installed updates and the release site consume the same pair of signed
// documents. The small update offer is enough to check for a new version.
import { createPublicKey, verify } from 'node:crypto'
import { validateManifest } from './install-plan.mjs'

const entryKeys = ['web', 'desktop', 'tray']
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  keys.length === Object.keys(value).length && keys.every(key => Object.hasOwn(value, key))
const switches = value => exact(value, entryKeys) && entryKeys.every(key => typeof value[key] === 'boolean')
const winVersion = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/

function payload(envelope, publicKey, limit) {
  const key = typeof publicKey === 'string' && publicKey.startsWith('-----BEGIN PUBLIC KEY-----')
    ? createPublicKey(publicKey) : publicKey
  if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519' ||
      !exact(envelope, ['payload', 'signature']) || typeof envelope.payload !== 'string' ||
      envelope.payload.length > limit || typeof envelope.signature !== 'string' || envelope.signature.length !== 88)
    throw new Error('Invalid signed Windows release document')
  const bytes = Buffer.from(envelope.payload, 'base64')
  const signature = Buffer.from(envelope.signature, 'base64')
  if (signature.toString('base64') !== envelope.signature || bytes.toString('base64') !== envelope.payload ||
      !verify(null, bytes, key, signature)) throw new Error('Windows release signature mismatch')
  return JSON.parse(bytes)
}

export function verifyWindowsCatalog(envelope, publicKey, { now = Date.now(), version } = {}) {
  return validateManifest(payload(envelope, publicKey, 16 * 1024 ** 2), { now, version })
}

export function verifyWindowsUpdate(envelope, publicKey, { now = Date.now(), version, selection } = {}) {
  const offer = payload(envelope, publicKey, 65536)
  if (!exact(offer, ['product', 'format', 'kind', 'version', 'platform', 'arch', 'entries', 'expires', 'installer']) ||
      offer.product !== 'ivoraige' || offer.format !== 2 || offer.kind !== 'windows-update' ||
      offer.platform !== 'win32' || offer.arch !== 'x64' ||
      typeof offer.version !== 'string' || !winVersion.test(offer.version) ||
      (version !== undefined && version !== offer.version) || !switches(offer.entries))
    throw new Error('Invalid Windows update identity or version')
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(offer.expires) || offer.expires <= now)
    throw new Error('Expired Windows update offer')
  if (selection !== undefined && (!switches(selection) || entryKeys.some(key => selection[key] && !offer.entries[key])))
    throw new Error('The update does not provide every installed entry')
  const asset = offer.installer
  if (!exact(asset, ['file', 'bytes', 'sha256']) ||
      asset.file !== 'ivoraige-' + offer.version + '-windows-x64-online.exe' ||
      !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > 512 * 1024 ** 2 ||
      typeof asset.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(asset.sha256))
    throw new Error('Invalid Windows installer identity, length or digest')
  return offer
}
