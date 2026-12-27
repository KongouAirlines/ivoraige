// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { signedComponents } from '../scripts/build-managed-update.mjs'
import { verifyWindowsUpdate, verifyWindowsCatalog } from '../src/windows-update-plan.mjs'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const manifest = {
  product: 'ivoraige', format: 2, kind: 'windows-update', version: '0.1.1',
  platform: 'win32', arch: 'x64', entries: { web: true, tray: false, desktop: true },
  expires: 200, installer: { file: 'ivoraige-0.1.1-windows-x64-online.exe', bytes: 7, sha256: '9'.repeat(64) },
}
const signed = signedComponents(manifest, privateKey)

test('offers bind the selected entries, version and a single online setup file', () => {
  const selection = { web: false, tray: false, desktop: true }
  const pem = publicKey.export({ type: 'spki', format: 'pem' })
  assert.deepEqual(verifyWindowsUpdate(signed, pem, { now: 199, version: '0.1.1', selection }), manifest)
  for (const options of [{ now: 200 }, { now: 1, version: '0.1.0' },
    { now: 1, selection: { ...selection, tray: true } }, { now: 1, selection: {} }])
    assert.throws(() => verifyWindowsUpdate(signed, publicKey, options))
  for (const change of [
    { format: 1 }, { kind: 'plugin' }, { entries: { ...manifest.entries, pdf: true } },
    { product: 'other' }, { version: '0.01.1' }, { platform: 'linux' }, { arch: 'arm64' },
    { url: 'https://example.org' }, { expires: '9000' },
    ...[{ file: '../setup.exe' }, { file: 'ivoraige-0.1.1-windows-x64-offline.exe' },
      { bytes: 0 }, { bytes: 2 ** 40 }, { sha256: 'x'.repeat(64) }].map(asset =>
      ({ installer: { ...manifest.installer, ...asset } })),
  ]) {
    const modified = signedComponents({ ...manifest, ...change }, privateKey)
    assert.throws(() => verifyWindowsUpdate(modified, publicKey, { now: 1 }))
  }
})

test('signatures, expiration and purpose are checked before any download', () => {
  const other = generateKeyPairSync('ed25519')
  assert.throws(() => verifyWindowsUpdate(signed, other.publicKey, { now: 1 }), /signature/)
  assert.throws(() => verifyWindowsUpdate({ ...signed, signature: signed.signature.slice(0, 87) + 'a' }, publicKey))
  assert.throws(() => verifyWindowsCatalog(signed, publicKey, { now: 1 }), /manifest/)
  assert.throws(() => verifyWindowsUpdate(signedComponents({ offline: true }, privateKey), publicKey))
})
