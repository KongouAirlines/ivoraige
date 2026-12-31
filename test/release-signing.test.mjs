import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildAdapterAttachment, releaseArguments } from '../scripts/build-release.mjs'
import { verifyAdapterAttachment } from '../scripts/verify-release.mjs'
import { packPluginAdapter } from '../scripts/build-plugin-delivery.mjs'
import { productionChannel, setupSigning, writeSignedEvidence, readSignedEvidence } from '../scripts/release-signing.mjs'

const channel = 'https://downloads.ivoraige.dev/releases/current.json'
async function work(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-release-signing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
test('independent MinerU attachment matches the program catalog without changing the Windows kit', async t => {
  const dir = await work(t)
  const root = join(dir, 'app')
  await mkdir(join(root, 'src/bundles'), { recursive: true })
  const expected = await packPluginAdapter({ id: 'mineru' })
  await writeFile(join(root, 'src/bundles/catalog.generated.json'), JSON.stringify([
    { id: 'mineru', recipe: { adapter: expected } },
  ]))
  const output = join(dir, 'attachments')
  assert.deepEqual(await buildAdapterAttachment(root, output), expected)
  assert.equal((await verifyAdapterAttachment(root, output)).sha256, expected.sha256)
  await writeFile(join(output, expected.name), 'changed')
  await assert.rejects(verifyAdapterAttachment(root, output), /attachment differs/)
})
test('fixture mode stays explicit, ephemeral and separate from production', async () => {
  const first = await setupSigning({ production: false }, {
    IVORAIGE_RELEASE_KEY_FILE: 'not-used', IVORAIGE_RELEASE_PUBLIC_KEY_FILE: 'not-used',
  })
  const second = await setupSigning({ production: false })
  assert.equal(first.channel, 'https://fixture.invalid/current.json')
  assert.equal(first.publicKey.asymmetricKeyType, 'ed25519')
  assert.ok(!first.publicKey.equals(second.publicKey))
  for (const value of ['https://fixture.invalid/current.json', 'https://example.com/current.json',
    'https://localhost/current.json', 'https://127.0.0.1/current.json',
    'http://downloads.ivoraige.dev/current.json', 'https://user:secret@downloads.ivoraige.dev/current.json', 'https://downloads.ivoraige.dev/current.json#x'])
    assert.throws(() => productionChannel(value), /Production channel/)
  assert.equal(productionChannel(channel), channel)
})

test('release packaging separates the production channel from local rehearsal', () => {
  const compiler = ['--compiler', 'ISCC']
  const published = releaseArguments([...compiler, '--channel', channel, '--plugin-manifest', 'plugin/components-manifest.json'])
  assert.equal(published.values['plugin-manifest'], 'plugin/components-manifest.json')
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

test('detached evidence authenticates exact bytes before parsing or trusting metadata', async t => {
  const dir = await work(t)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const evidence = { channel, artifacts: { 'ivoraige-0.1.0-windows-x64-online.exe': { bytes: 1 } } }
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
