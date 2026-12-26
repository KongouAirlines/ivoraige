import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as tar from 'tar'
import { acquireStoreLock } from '../src/store-lock.mjs'
import { hostNativeFiles, shellLauncherFiles } from '../src/host-artifacts.mjs'
import { openUpdates, unpack } from '../src/shell-updates.mjs'
import { buildManagedUpdate } from '../scripts/build-managed-update-format1.mjs'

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
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'ivoraige', version, dependencies: {}, engines: { node: '>=24' } }))
  for (const path of ['src/launch.mjs', 'src/web-launch.mjs', 'src/web-assets.mjs', 'src/cli.mjs', 'src/shell-updates.mjs', 'src/managed-install.mjs', 'dist/dsh.mjs', 'dist/web/index.html', 'dist/web/app.js', 'dist/web/app.css'])
    await writeFile(join(app, path), 'fixture ' + version)
  for (const name of [...hostNativeFiles(), ...shellLauncherFiles()]) {
    await mkdir(dirname(join(app, name)), { recursive: true })
    await writeFile(join(app, name), 'fixture')
  }
  await cp(app, base, { recursive: true })
  await writeFile(join(base, 'package.json'), JSON.stringify({
    name: 'ivoraige', version: '0.1.0', dependencies: {}, engines: { node: '>=24' },
  }))
  if (variant === 'core' && corrupt.endsWith('-entry')) {
    await rm(join(app, 'dist/web'), { recursive: true })
    if (corrupt === 'missing-entry') await rm(join(app, 'src/web-assets.mjs'))
    if (corrupt === 'empty-entry') await writeFile(join(app, 'src/web-assets.mjs'), '')
  }
  const file = 'ivoraige-web.tgz'
  await tar.c({ file: join(parent, file), gzip: true, cwd: app, ...(badPath ? { prefix: '../outside' } : {}) },
    ['package.json', 'src', 'dist', 'scripts', 'tray'])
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
  return { ...channel, open, base, app, dataDir, parent, sha256, transfers: () => transfers,
    checks: () => checks, expire: () => { clock += 90000000 } }
}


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
  assert.equal((await f.run('boot')).current, '0.1.0')
  await f.run('install')
  const restarted = await f.open()
  const lease = await acquireStoreLock(join(f.dataDir, 'store.sqlite'))
  const occupied = await restarted.run('boot').finally(() => lease.release())
  assert.equal(occupied.deferred, 'maintenance-owner-busy')
  assert.equal(occupied.phase, 'pending')
  assert.equal(restarted.location(), f.base)
  const installed = await restarted.run('boot')
  assert.equal(installed.current, '0.1.1')
  assert.equal(installed.phase, 'current')
  assert.equal(await readFile(join(restarted.location(), 'dist/web/index.html'), 'utf8'), 'fixture 0.1.1')
  assert.deepEqual(await readdir(f.dataDir), ['store.sqlite.owner.sqlite'])
  assert.equal(installed.canRollback, true)
  const live = await acquireStoreLock(join(f.dataDir, 'store.sqlite'))
  const deferred = await restarted.run('rollback').finally(() => live.release())
  assert.equal(deferred.busy, true)
  assert.equal(deferred.current, '0.1.1')
  assert.equal((await restarted.run('rollback')).current, '0.1.0')
  assert.equal(restarted.location(), f.base)
  assert.equal(JSON.parse(await readFile(join(f.base, 'package.json'))).version, '0.1.0')
})

test('incomplete legacy base preserves the active release and rollback choice until repaired', async t => {
  const f = await fixture(t)
  await f.run('download-on')
  await f.run('nextStart-on')
  await f.run('tick')
  const before = await f.run('boot')
  const current = f.location()
  assert.equal(before.current, '0.1.1')
  const script = join(f.base, 'dist/web/app.js')
  const saved = await readFile(script)
  await rm(script)
  for (const empty of [false, true]) {
    if (empty) await writeFile(script, '')
    const failed = await f.run('rollback')
    assert.equal(failed.deferred, 'rollback-target-invalid')
    assert.equal(failed.error, true)
    const reopened = await f.open()
    assert.equal(reopened.location(), current)
    assert.deepEqual(await reopened.run('status'), before)
  }
  await writeFile(script, saved)
  assert.equal((await f.run('rollback')).current, '0.1.0')
})

test('legacy rollback checks the prior Web directory even when core has the same version', async t => {
  const f = await fixture(t, { variant: 'core', version: '0.1.0' })
  await f.run('web')
  assert.equal((await f.run('boot')).variant, 'web')
  const web = f.location()
  const script = join(web, 'dist/web/app.js')
  const contents = await readFile(script)
  await f.run('core')
  const before = await f.run('boot')
  assert.equal(before.variant, 'core')
  const core = f.location()
  await rm(script)
  const failed = await f.run('rollback')
  assert.equal(failed.deferred, 'rollback-target-invalid')
  assert.equal(failed.canRollback, true)
  const reopened = await f.open()
  assert.equal(reopened.location(), core)
  assert.deepEqual(await reopened.run('status'), before)
  await writeFile(script, contents)
  assert.equal((await reopened.run('rollback')).variant, 'web')
  assert.equal(reopened.location(), web)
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
  await writeFile(join(f.dataDir, 'store.sqlite'), 'unregistered')
  const refused = await f.run('boot')
  assert.equal(refused.deferred, 'domain-registration-mismatch')
  assert.equal(f.location(), f.base)
  await rm(join(f.dataDir, 'store.sqlite'))
  assert.equal((await f.run('boot')).current, '0.1.1')
})

test('a Web add-on request cannot remove an installed desktop', async t => {
  const f = await fixture(t, { variant: 'desktop', version: '0.1.0' })
  const before = await f.run('status')
  await assert.rejects(f.run('web'), { code: 'INVALID_ARGUMENT' })
  assert.equal(f.checks(), 0)
  assert.equal(f.transfers(), 0)
  assert.deepEqual(await (await f.open()).run('boot'), before)
})

test('a core-only install can explicitly acquire Web at its current version', async t => {
  const f = await fixture(t, { variant: 'core', version: '0.1.0' })
  assert.equal((await f.run('web')).phase, 'pending')
  assert.equal((await f.run('boot')).variant, 'web')
  assert.equal(f.transfers(), 1)
})

for (const corrupt of ['missing-entry', 'empty-entry']) {
  test('rejects an incomplete core update before switching the active application: ' + corrupt, async t => {
    const f = await fixture(t, { variant: 'core', corrupt })
    await f.run('download-on')
    await f.run('nextStart-on')
    assert.equal((await f.run('check')).phase, 'ready')
    const failed = await f.run('boot')
    assert.equal(failed.error, true)
    assert.equal(failed.current, '0.1.0')
    assert.equal(failed.canRollback, false)
    assert.equal(f.location(), f.base)
    const reopened = await f.open()
    assert.equal(reopened.location(), f.base)
    assert.equal((await reopened.run('status')).current, '0.1.0')
    assert.equal(f.transfers(), 1)
    assert.deepEqual(await readdir(f.dataDir), [])
  })
}

test('a managed core build requires the shared CLI module without requiring Web assets', async t => {
  const { app, parent } = await fixture(t, { variant: 'core', corrupt: 'missing-entry' })
  await mkdir(join(app, 'node_modules'))
  for (const path of ['package-lock.json', 'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt', 'LICENSE', 'COPYING', 'COPYING.LESSER'])
    await writeFile(join(app, path), 'fixture')
  const { privateKey } = generateKeyPairSync('ed25519')
  const output = join(parent, 'managed')
  const build = () => buildManagedUpdate({ app, output, variants: ['core'], privateKey, expires: Date.now() + 86400000 })
  await assert.rejects(build(), /web-assets\.mjs/)
  await writeFile(join(app, 'src/web-assets.mjs'), '')
  await assert.rejects(build(), /web-assets\.mjs/)
  await writeFile(join(app, 'src/web-assets.mjs'), 'export {}')
  const manifest = await build()
  const destination = join(parent, 'unpacked')
  await mkdir(destination)
  await unpack(join(output, manifest.assets.core.file), destination, 'core', manifest.version)
  assert.equal(await readFile(join(destination, 'src/web-assets.mjs'), 'utf8'), 'export {}')
  assert.ok(!(await readdir(join(destination, 'dist'))).includes('web'))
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
    if (['path', 'cache'].includes(corrupt)) state = await f.run('boot')
    assert.equal(state.error, true)
    assert.equal(f.location(), f.base)
    assert.deepEqual(await readdir(f.dataDir), [])
  })
}

test('managed archive duplicate member is rejected before extraction', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-update-preflight-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'same.txt'), 'fixture only')
  const archive = join(root, 'duplicates.tgz')
  await tar.c({ cwd: root, file: archive, gzip: true }, ['same.txt', 'same.txt'])
  const destination = join(root, 'unpacked')
  await mkdir(destination)
  await assert.rejects(unpack(archive, destination, 'core', '0.1.0'), /Invalid release/)
  assert.deepEqual(await readdir(destination), [])
})
