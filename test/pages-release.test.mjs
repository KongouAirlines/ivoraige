import assert from 'node:assert/strict'
import { generateKeyPairSync, createHash, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import { digestFile, verifyMedia, writeSignedEvidence } from '../scripts/release-signing.mjs'
import { verifySetupKit } from '../scripts/verify-setup-kit.mjs'
import { stagePages } from '../scripts/stage-pages.mjs'
import { renewCurrent } from '../scripts/renew-update-manifest.mjs'
import { verifyPagesChannel } from '../scripts/verify-pages-channel.mjs'

const source = { version: '0.1.0', sourceTree: 'clean', sourceCommit: 'a'.repeat(40) }
const channel = 'https://downloads.ivoraige.dev/ivoraige/updates/windows-x64/current.json'
const hash = value => createHash('sha256').update(value).digest('hex')
function signed(payload, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload))
  return JSON.stringify({ payload: bytes.toString('base64'), signature: sign(null, bytes, privateKey).toString('base64') })
}
async function fixture(t, expired = false) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-pages-fixture-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const kit = join(root, 'kit'), media = join(kit, 'media')
  await mkdir(media, { recursive: true })
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const assets = {}
  const contents = {}
  async function put(name, value) {
    const path = join(kit, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, value)
    contents[name] = await readFile(path)
  }
  for (const name of ['core', 'web', 'desktop', 'node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']) {
    const file = name.includes('.') ? name : 'ivoraige-0.1.0-win32-x64-' + name + '.tgz'
    await put('media/' + file, 'dummy fixture: ' + name)
    assets[name] = { file, ...await digestFile(join(media, file)) }
  }
  const base = { product: 'ivoraige', format: 1, version: source.version, platform: 'win32', arch: 'x64', assets }
  await put('media/offline.json', signed({ ...base, offline: true }, privateKey))
  await put('media/current.json', signed({ ...base, expires: Date.now() + (expired ? -60000 : 60000) }, privateKey))
  await put('ivoraige-setup.exe', 'dummy fixture')
  await put('ivoraige-cli.exe', 'dummy fixture')
  await put('tools/node.exe', 'dummy fixture')
  await put('setup.json', JSON.stringify({ version: source.version, files: {
    'ivoraige-cli.exe': hash(contents['ivoraige-cli.exe']), 'tools/node.exe': hash(contents['tools/node.exe']),
  }, channel: { manifest: channel, publicKey: publicKey.export({ format: 'pem', type: 'spki' }) } }))
  const artifacts = Object.fromEntries(await Promise.all(Object.keys(contents).map(async name => [name, await digestFile(join(kit, name))])))
  await writeSignedEvidence(kit, { format: 'windows-setup-kit', version: source.version, production: true, source, channel,
    publicKeySha256: hash(publicKey.export({ format: 'der', type: 'spki' })), artifacts,
  }, privateKey)
  for (const file of ['build-evidence.json', 'build-evidence.sig']) contents[file] = await readFile(join(kit, file))
  const file = 'ivoraige-0.1.0-setup-offline-win32-x64.zip'
  const archive = join(root, file)
  await writeFile(archive, zipSync(contents))
  await writeSignedEvidence(root, { format: 'windows-setup-archives', source, artifacts: {
    offline: { file, ...await digestFile(archive) },
  } }, privateKey)
  return { root, kit, media, assets, archive, privateKey, publicKey }
}

test('local signed Pages candidate stages exact online files and verifies direct responses', async t => {
  const f = await fixture(t)
  const output = join(f.root, 'site')
  await stagePages({ archive: f.archive, key: f.publicKey, source, channel, output })
  const directory = join(output, 'updates/windows-x64')
  assert.deepEqual((await readdir(directory)).sort(), ['current.json', ...Object.values(f.assets).map(value => value.file)].sort())
  const current = await readFile(join(directory, 'current.json'))
  const base = channel.slice(0, -'current.json'.length)
  const seen = []
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    assert.ok(String(url).startsWith(base))
    const file = String(url).slice(base.length)
    seen.push(file)
    return new Response(await readFile(join(directory, file)))
  }
  const result = await verifyPagesChannel({ channel, key: f.publicKey, version: source.version, manifestSha256: hash(current), fetcher })
  assert.equal(result.files.length, 6)
  assert.equal(seen.length, 7)
  await assert.rejects(verifyPagesChannel({ channel, key: f.publicKey, version: source.version,
    fetcher: async () => new Response(null, { status: 302, headers: { Location: 'https://redirect.invalid/' } }),
  }), /HTTP 200/)
  await assert.rejects(verifyPagesChannel({ channel, key: f.publicKey, version: source.version,
    manifestSha256: '0'.repeat(64), fetcher }), /differs from the staged/)
  await writeFile(join(directory, 'node.exe'), 'tampered')
  await assert.rejects(verifyPagesChannel({ channel, key: f.publicKey, version: source.version, fetcher }), /differs from signed digest/)
  await assert.rejects(stagePages({ archive: f.archive, key: f.publicKey, source, output: join(f.root, 'other'),
    channel: 'https://other.ivoraige.dev/updates/windows-x64/current.json' }), /channel.*does not match/)
  await assert.rejects(stagePages({ archive: f.archive, key: generateKeyPairSync('ed25519').publicKey,
    source, channel, output: join(f.root, 'wrong-key') }), /signature mismatch/)
})

test('expired online dates do not invalidate permanent offline kit; renewal needs same signed media', async t => {
  const f = await fixture(t, true)
  // Build/online freshness still rejects the expired envelope.
  const identity = { version: source.version, platform: 'win32', arch: 'x64', desktop: true }
  await assert.rejects(verifyMedia(f.media, f.publicKey, identity), /validity mismatch/)
  assert.equal((await verifySetupKit(f.kit, f.publicKey, source)).mode, 'offline')
  const output = join(f.root, 'site')
  await assert.rejects(stagePages({ archive: f.archive, key: f.publicKey, source, channel, output }), /validity mismatch/)
  const renamed = join(f.root, 'renewed.json')
  const oldCurrent = await readFile(join(f.media, 'current.json'))
  await renewCurrent({ media: f.media, privateKey: f.privateKey, publicKey: f.publicKey, version: source.version, output: renamed })
  assert.deepEqual(await readFile(join(f.media, 'current.json')), oldCurrent)
  await stagePages({ archive: f.archive, key: f.publicKey, source, channel, output, renewed: renamed })
  const renewed = JSON.parse(await readFile(renamed, 'utf8'))
  const forged = JSON.parse(Buffer.from(renewed.payload, 'base64'))
  forged.assets.core.sha256 = '0'.repeat(64)
  const wrong = join(f.root, 'wrong.json')
  await writeFile(wrong, signed(forged, f.privateKey))
  await assert.rejects(stagePages({ archive: f.archive, key: f.publicKey, source, channel,
    output: join(f.root, 'bad'), renewed: wrong }), /descriptor mismatch/)
})

test('catalog renewal signs only the same authenticated snapshot even if the input is replaced', async t => {
  const f = await fixture(t)
  const path = join(f.media, 'current.json')
  const original = await readFile(path, 'utf8')
  const forged = JSON.parse(original)
  const originalPayload = JSON.parse(Buffer.from(forged.payload, 'base64'))
  const modified = structuredClone(originalPayload)
  modified.assets.core.sha256 = '0'.repeat(64)
  forged.payload = Buffer.from(JSON.stringify(modified)).toString('base64')
  const forgedBytes = JSON.stringify(forged) // deliberately retains the now-invalid signature
  let reads = 0
  const output = join(f.root, 'verified-renewal.json')
  const time = Date.now()
  await renewCurrent({ media: f.media, privateKey: f.privateKey, publicKey: f.publicKey, version: source.version,
    output, now: time, readCurrent: async (filename, encoding) => {
      reads++
      const snapshot = await readFile(filename, encoding)
      // Replace the input after the initial read, before offline asset comparison.
      await writeFile(path, forgedBytes)
      return snapshot
    },
  })
  assert.equal(reads, 1)
  const renewed = JSON.parse(await readFile(output, 'utf8'))
  assert.deepEqual(JSON.parse(Buffer.from(renewed.payload, 'base64')),
    { ...originalPayload, expires: time + 30 * 86400000 })
  const site = join(f.root, 'verified-site')
  await stagePages({ archive: f.archive, key: f.publicKey, source, channel, output: site, renewed: output })
  const rejected = join(f.root, 'must-not-sign.json')
  await assert.rejects(renewCurrent({ media: f.media, privateKey: f.privateKey, publicKey: f.publicKey,
    version: source.version, output: rejected, readCurrent: async (filename, encoding) => {
      const snapshot = await readFile(filename, encoding)
      // A valid file appearing later must not legitimize an unverified snapshot.
      await writeFile(path, original)
      return snapshot
    },
  }), /signature mismatch/)
  await assert.rejects(readFile(rejected), { code: 'ENOENT' })
})
