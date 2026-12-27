import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { releaseArguments } from '../scripts/build-release.mjs'
import { digestFile, parseSetupArgs, productionChannel, setupSigning, verifyMedia, writeSignedEvidence, readSignedEvidence } from '../scripts/release-signing.mjs'

const channel = 'https://downloads.ivoraige.dev/releases/current.json'
async function work(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-release-signing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
test('fixture mode stays explicit, ephemeral and separate from production', async () => {
  assert.deepEqual(parseSetupArgs(['desktop.exe', 'alternate.exe']),
    { production: false, desktop: 'desktop.exe', alternate: 'alternate.exe', mineru: true })
  const first = await setupSigning(parseSetupArgs([]), {
    IVORAIGE_RELEASE_KEY_FILE: 'not-used', IVORAIGE_RELEASE_PUBLIC_KEY_FILE: 'not-used',
  })
  const second = await setupSigning(parseSetupArgs([]))
  assert.equal(first.channel, 'https://fixture.invalid/current.json')
  assert.equal(first.publicKey.asymmetricKeyType, 'ed25519')
  assert.ok(!first.publicKey.equals(second.publicKey))
  assert.throws(() => parseSetupArgs(['--production', '--channel', channel]), /build-release/)
  assert.throws(() => parseSetupArgs(['--production', '--channel', channel, 'alternate.exe']))
  assert.throws(() => parseSetupArgs(['--production', '--channel', channel, '--mineru']))
  for (const value of ['https://fixture.invalid/current.json', 'https://example.com/current.json',
    'https://localhost/current.json', 'https://127.0.0.1/current.json',
    'http://downloads.ivoraige.dev/current.json', 'https://user:secret@downloads.ivoraige.dev/current.json', 'https://downloads.ivoraige.dev/current.json#x'])
    assert.throws(() => productionChannel(value), /Production channel/)
  assert.equal(productionChannel(channel), channel)
})

test('release packaging separates the production channel from local rehearsal and the ZIP preview', () => {
  const compiler = ['--compiler', 'ISCC']
  const published = releaseArguments([...compiler, '--channel', channel])
  assert.equal(published.production, true)
  assert.equal(published.values['no-desktop'], undefined)
  const test = releaseArguments([...compiler, '--test-port', '19876', '--no-tray'])
  assert.equal(test.production, false)
  assert.equal(test.values['no-tray'], true)
  for (const args of [[], ['--channel', channel + '?token=no'], ['--channel', channel + '/wrong'],
    ['--channel', channel, '--test-port', '8080'], ['--test-port', '65536'],
    ['--channel', channel, '--desktop', '--no-desktop'], ['--channel', channel, '--no-desktop', '--webview2', 'dir']])
    assert.throws(() => releaseArguments([...compiler, ...args]))
})

test('production signing requires externally supplied matching Ed25519 keys', async () => {
  const options = { production: true, channel }
  await assert.rejects(setupSigning(options, {}), /requires IVORAIGE_RELEASE_KEY_FILE/)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const env = { IVORAIGE_RELEASE_KEY_FILE: 'signing', IVORAIGE_RELEASE_PUBLIC_KEY_FILE: 'public' }
  const material = {
    signing: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    public: publicKey.export({ format: 'pem', type: 'spki' }),
  }
  const load = async name => material[name]
  const result = await setupSigning(options, env, load)
  assert.ok(result.publicKey.equals(publicKey))
  assert.ok(result.privateKey.equals(privateKey))
  assert.equal(result.channel, channel)
  material.public = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' })
  await assert.rejects(setupSigning(options, env, load), /do not match/)
})

test('format 1 preview online/offline kit verification checks trust, content, scope and expiry', async t => {
  const directory = await work(t)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const assets = {}
  for (const [name, file] of Object.entries({ core: 'core.tgz', web: 'web.tgz', 'node.exe': 'node.exe',
    'NODE-LICENSE.txt': 'NODE-LICENSE.txt', 'ivoraige-tray.exe': 'ivoraige-tray.exe' })) {
    await writeFile(join(directory, file), name)
    assets[name] = { file, ...await digestFile(join(directory, file)) }
  }
  const identity = { version: '0.1.0', platform: 'win32', arch: 'x64', desktop: false, mineru: false }
  const manifest = { product: 'ivoraige', format: 1, version: identity.version, platform: 'win32', arch: 'x64',
    expires: Date.now() + 60_000, assets }
  async function envelope(name, value) {
    const payload = Buffer.from(JSON.stringify(value))
    await writeFile(join(directory, name), JSON.stringify({
      payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64'),
    }))
  }
  const offline = { ...manifest, expires: undefined, offline: true }
  await envelope('offline.json', offline)
  await envelope('current.json', manifest)
  assert.deepEqual(await verifyMedia(directory, publicKey, identity), assets)
  await assert.rejects(verifyMedia(directory, generateKeyPairSync('ed25519').publicKey, identity), /signature mismatch/)
  await assert.rejects(verifyMedia(directory, publicKey, { ...identity, mineru: true }), /selections differ/)
  await writeFile(join(directory, 'core.tgz'), 'corrupt')
  await assert.rejects(verifyMedia(directory, publicKey, identity), /digest mismatch/)
  await writeFile(join(directory, 'core.tgz'), 'core')
  await writeFile(join(directory, 'unlisted.txt'), 'unlisted')
  await assert.rejects(verifyMedia(directory, publicKey, identity), /Unexpected file/)
  await rm(join(directory, 'unlisted.txt'))
  await envelope('current.json', { ...manifest, expires: Date.now() - 1 })
  await assert.rejects(verifyMedia(directory, publicKey, identity), /identity or validity mismatch/)
  await envelope('current.json', offline)
  await assert.rejects(verifyMedia(directory, publicKey, identity), /identity or validity mismatch/)
})

test('detached evidence authenticates exact bytes before parsing or trusting metadata', async t => {
  const dir = await work(t)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const evidence = { format: 'windows-setup-kit', channel, artifacts: { 'ivoraige-setup.exe': { bytes: 1 } } }
  await writeSignedEvidence(dir, evidence, privateKey)
  assert.deepEqual(await readSignedEvidence(dir, publicKey), evidence)
  await assert.rejects(readSignedEvidence(dir, generateKeyPairSync('ed25519').publicKey), /signature mismatch/)
  const path = join(dir, 'build-evidence.json')
  const original = await readFile(path)
  await writeFile(path, 'not JSON')
  await assert.rejects(readSignedEvidence(dir, publicKey), /signature mismatch/)
  await writeFile(path, Buffer.concat([original, Buffer.from('\n')]))
  await assert.rejects(readSignedEvidence(dir, publicKey), /signature mismatch/)
  await writeFile(path, original)
  await writeFile(join(dir, 'build-evidence.sig'), Buffer.alloc(64))
  await assert.rejects(readSignedEvidence(dir, publicKey), /signature mismatch/)
})
