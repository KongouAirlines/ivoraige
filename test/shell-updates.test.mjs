import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as tar from 'tar'
import { openUpdates } from '../src/shell-updates.mjs'

async function fixture(t, { variant = 'web', version = '0.1.1', corrupt = '', badPath = false } = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'ivoraige-update-'))
  t.after(() => rm(parent, { force: true, recursive: true, maxRetries: 3 }))
  const base = join(parent, 'stable')
  const app = join(parent, 'package')
  const dataDir = join(parent, 'documents')
  for (const path of [base, dataDir, join(app, 'src'), join(app, 'dist', 'web')]) await mkdir(path, { recursive: true })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const manifest = 'https://example.invalid/releases/current.json'
  await writeFile(join(base, 'desktop-channel.json'), JSON.stringify({
    manifest, publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  }))
  await writeFile(join(base, 'package.json'), JSON.stringify({ name: 'ivoraige', version: '0.1.0' }))
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'ivoraige', version, dependencies: {}, engines: { node: '>=24' } }))
  for (const path of ['src/launch.mjs', 'src/cli.mjs', 'src/shell-updates.mjs', 'dist/dsh.mjs', 'dist/web/index.html', 'dist/web/app.js', 'dist/web/app.css'])
    await writeFile(join(app, path), 'fixture ' + version)
  const file = 'ivoraige-web.tgz'
  await tar.c({ file: join(parent, file), gzip: true, cwd: app, ...(badPath ? { prefix: '../outside' } : {}) },
    ['package.json', 'src', 'dist'])
  const bytes = await readFile(join(parent, file))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const asset = { file, bytes: bytes.length, sha256 }
  let clock = 1000, transfers = 0, checks = 0
  const payload = Buffer.from(JSON.stringify({ product: 'ivoraige', format: 1, platform: process.platform, arch: process.arch,
    expires: clock + 86400000, version, assets: { web: asset, core: asset } }))
  const signature = sign(null, payload, privateKey)
  if (corrupt === 'signature') signature[0] ^= 1
  if (corrupt === 'download') bytes[0] ^= 1
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (String(url) === manifest) {
      checks++
      return Response.json({ payload: payload.toString('base64'), signature: signature.toString('base64') })
    }
    assert.equal(String(url), new URL(file, manifest).href)
    transfers++
    return new Response(bytes)
  }
  const open = () => openUpdates({ base, dataDir, variant, parent, fetcher, now: () => clock })
  const channel = await open()
  return { ...channel, open, base, dataDir, parent, sha256, transfers: () => transfers,
    checks: () => checks, expire: () => { clock += 90000000 } }
}
const cold = { canActivate: async () => true }

test('scheduled download and reminders coexist, manual install waits through live owner and survives process restart', async t => {
  const f = await fixture(t)
  assert.equal((await f.run('status')).download, false)
  await f.run('download-on')
  const result = await f.run('tick')
  assert.equal(result.phase, 'ready')
  assert.equal(result.remind, true)
  await f.run('tick')
  assert.equal(f.checks(), 1)
  await f.run('check')
  assert.equal(f.transfers(), 1)
  assert.equal((await f.run('boot', cold)).current, '0.1.0')
  await f.run('install')
  const restarted = await f.open()
  const occupied = await restarted.run('boot', { canActivate: async () => false })
  assert.equal(occupied.phase, 'pending')
  assert.equal(restarted.location(), f.base)
  const installed = await restarted.run('boot', cold)
  assert.equal(installed.current, '0.1.1')
  assert.equal(installed.phase, 'current')
  assert.equal(await readFile(join(restarted.location(), 'dist/web/index.html'), 'utf8'), 'fixture 0.1.1')
  assert.deepEqual(await readdir(f.dataDir), [])
  assert.equal(JSON.parse(await readFile(join(f.base, 'package.json'))).version, '0.1.0')
})

test('silent download activates at next full start only, and a concurrent request cannot duplicate transfer', async t => {
  const f = await fixture(t)
  await f.run('remind-off')
  await f.run('tick')
  assert.equal(f.checks(), 0)
  await f.run('download-on')
  await f.run('nextStart-on')
  const [automatic, other] = await Promise.all([f.run('tick'), f.run('check')])
  assert.equal(other.busy, true)
  assert.equal(automatic.remind, false)
  assert.equal(f.transfers(), 1)
  let calls = 0
  await f.run('boot', { canActivate: async () => ++calls === 1 })
  assert.equal(f.location(), f.base)
  assert.equal((await f.run('boot', cold)).current, '0.1.1')
})

test('a core-only install can explicitly acquire Web at its current version', async t => {
  const f = await fixture(t, { variant: 'core', version: '0.1.0' })
  assert.equal((await f.run('web')).phase, 'pending')
  assert.equal((await f.run('boot', cold)).variant, 'web')
  assert.equal(f.transfers(), 1)
})

for (const corrupt of ['signature', 'download', 'older', 'expired', 'cache', 'path']) {
  test('rejects invalid update and retains active application: ' + corrupt, async t => {
    const f = await fixture(t, { corrupt, version: corrupt === 'older' ? '0.0.9' : '0.1.1', badPath: corrupt === 'path' })
    await f.run('download-on')
    await f.run('nextStart-on')
    if (corrupt === 'expired') f.expire()
    let state = await f.run('check')
    if (corrupt === 'cache') {
      const dir = (await readdir(f.parent)).find(name => name.startsWith('.ivoraige-updates-'))
      await writeFile(join(f.parent, dir, f.sha256 + '.tgz'), 'tampered')
    }
    if (['path', 'cache'].includes(corrupt)) state = await f.run('boot', cold)
    assert.equal(state.error, true)
    assert.equal(f.location(), f.base)
    assert.deepEqual(await readdir(f.dataDir), [])
  })
}
