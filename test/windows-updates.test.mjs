// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { generateKeyPairSync, hash, randomUUID, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { windowsComponentFiles } from '../src/host-artifacts.mjs'
import { installedWindowsApp, windowsUpdateRoot } from '../src/windows-installation.mjs'
import { openWindowsUpdates } from '../src/windows-updates.mjs'
import { updateReply } from '../tray/bridge.mjs'

const full = { web: true, desktop: true, tray: true }
const selected = { web: false, desktop: true, tray: false }
const next = '0.1.1'
async function fixture(t, { scope = 'user', entries = selected, holdVersion, offered = full } = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'ivoraige-channel-'))
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(parent, 'Program 文件')
  const record = { product: 'ivoraige', format: 2, installId: randomUUID(), revision: randomUUID(), scope,
    active: { id: '0.1.0-123456abcdef', version: '0.1.0', entries: { ...entries } } }
  const app = () => join(root, 'versions', record.active.id, 'app')
  const maintenance = join(root, 'maintenance')
  await mkdir(maintenance, { recursive: true })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const manifest = 'https://update.invalid/releases/current.json'
  const channel = { manifest, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }
  async function save() {
    await writeFile(join(maintenance, 'installation.json'), JSON.stringify(record))
    await writeFile(join(maintenance, 'channel.json'), JSON.stringify({
      product: 'ivoraige', format: 2, version: record.active.version, channel, holdVersion,
    }))
  }
  await save()
  const site = new Map()
  let time = Date.now()
  function signed(name, value) {
    const bytes = Buffer.from(JSON.stringify(value))
    site.set(name, JSON.stringify({ payload: bytes.toString('base64'),
      signature: sign(null, bytes, privateKey).toString('base64') }))
  }
  function asset(file) {
    const bytes = Buffer.from('bytes of ' + file)
    site.set(file, bytes)
    return { file, bytes: bytes.length, sha256: hash('sha256', bytes) }
  }
  const base = { product: 'ivoraige', format: 2, version: next, platform: 'win32', arch: 'x64',
    expires: time + 86400000, entries: offered }
  const installer = asset('ivoraige-' + next + '-windows-x64-online.exe')
  const assets = {}
  for (const [id, paths] of Object.entries(windowsComponentFiles())) {
    assets[id] = { ...asset('ivoraige-' + next + '-win32-x64-' + id + '.tgz'),
      files: paths.map(path => ({ path, bytes: 1 })) }
  }
  for (let i = 0; i < 1100; i++) assets.cli.files.push({ path: 'app/node_modules/example/' + i, bytes: 0 })
  signed('update.json', { ...base, kind: 'windows-update', installer })
  signed('current.json', { ...base, assets })
  assert.ok(site.get('current.json').length > 65536)
  const requests = [], launches = []
  const open = async (options = {}) => openWindowsUpdates({
    installation: await installedWindowsApp(app()), parent, dataDir: join(parent, 'data'),
    fetcher: async (url, { redirect }) => {
      assert.equal(redirect, 'error')
      const name = url.pathname.split('/').at(-1)
      assert.equal(url.href, new URL(name, manifest).href)
      requests.push(name)
      return site.has(name) ? new Response(site.get(name)) : new Response(null, { status: 404 })
    },
    start: async (file, args) => { launches.push({ file, args }) },
    now: () => time, ...options,
  })
  const cache = windowsUpdateRoot(await installedWindowsApp(app()), parent)
  const folder = async () => join(cache, (await readdir(cache)).find(name => name.startsWith('candidate-')))
  const queue = await open()
  async function ready() {
    assert.equal((await queue.run('check')).phase, 'available')
    assert.equal((await queue.run('download')).phase, 'ready')
    return folder()
  }
  return { run: queue.run, open, root, cache, site, requests, launches, ready, installer, assets,
    save, record, expire() { time += 86400001 } }
}

test('Windows update verifies both signed documents, stages only installed features and immediately hands off', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.requests, [])
  const folder = await f.ready()
  const names = ['update.json', 'current.json', f.installer.file, ...['runtime', 'cli', 'pages', 'desktop'].map(id => f.assets[id].file)]
  assert.deepEqual(f.requests, names)
  assert.deepEqual((await readdir(folder)).sort(), names.sort())
  assert.equal((await f.run('boot')).handedOff, undefined)
  const result = await (await f.open()).run('install')
  assert.equal(result.handedOff, true)
  assert.deepEqual(f.launches, [{ file: join(folder, f.installer.file), args: [
    '/CURRENTUSER', '/ACTION=update', '/IVORAIGECACHE', '/EXPECTED=' + f.record.revision] }])
  assert.equal(updateReply(result), 'opening 0.1.1 0 0 1 0')
  assert.deepEqual(await readdir(f.root), ['maintenance'])
  for (const action of ['web', 'desktop', 'rollback', 'windows-on'])
    await assert.rejects(f.run(action), { code: 'INVALID_ARGUMENT' })
})

test('explicit download replaces a ready candidate after a same-length archive failure at handoff', async t => {
  const f = await fixture(t)
  const folder = await f.ready()
  const page = f.assets.pages
  await writeFile(join(folder, page.file), Buffer.alloc(page.bytes))
  // The installer detects archive corruption during extraction, after handoff.
  assert.equal((await f.run('install')).handedOff, true)
  f.requests.length = 0
  await f.run('download-on')
  assert.equal((await f.run('check')).phase, 'ready')
  assert.deepEqual(f.requests, ['update.json'])
  const retry = await f.run('download')
  assert.equal(retry.error, false)
  assert.equal(retry.phase, 'ready')
  assert.deepEqual(f.requests, ['update.json', 'current.json', f.installer.file, f.assets.runtime.file,
    f.assets.cli.file, page.file, f.assets.desktop.file])
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
  const candidates = (await readdir(f.cache)).filter(name => name.startsWith('candidate-'))
  assert.equal(candidates.length, 1)
  const replacement = join(f.cache, candidates[0])
  assert.deepEqual(await readFile(join(replacement, page.file)), f.site.get(page.file))
  assert.equal((await (await f.open()).run('install')).handedOff, true)
  assert.equal(f.launches[1].file, join(replacement, f.installer.file))
})

test('failed or cancelled replacement keeps the original download usable offline', async t => {
  const f = await fixture(t)
  await f.run('nextStart-on')
  const folder = await f.ready()
  assert.equal((await f.run('install')).handedOff, true)
  const change = join(f.root, 'maintenance/change.json')
  for (const fault of ['offline', 'corrupt', 'cancelled', 'maintenance']) {
    const controller = new AbortController()
    const retry = await f.open({ fetcher: async url => {
      if (fault === 'offline') throw new Error('offline')
      const name = url.pathname.split('/').at(-1)
      if (name === f.assets.desktop.file) {
        if (fault === 'corrupt') return new Response(Buffer.alloc(f.assets.desktop.bytes))
        if (fault === 'cancelled') controller.abort()
        if (fault === 'maintenance') await writeFile(change, '{}')
      }
      return new Response(f.site.get(name))
    } })
    const result = await retry.run('download', { signal: controller.signal })
    assert.equal(result.error, true, fault)
    assert.equal(result.phase, 'ready', fault)
    if (fault === 'maintenance') await rm(change)
    assert.equal((await readdir(f.cache)).filter(name => name.startsWith('candidate-')).length, 1)
    assert.equal((await f.run('boot')).handedOff, undefined)
  }
  f.site.clear()
  assert.equal((await (await f.open()).run('install')).handedOff, true)
  assert.equal(f.launches[1].file, join(folder, f.installer.file))
})

test('one queue per copy across domains, checks disabled or throttled, handoff consumes boot even on failure', async t => {
  const f = await fixture(t, { entries: full })
  await f.run('remind-off')
  await f.run('tick')
  assert.deepEqual(f.requests, [])
  await f.run('download-on')
  await f.run('nextStart-on')
  const second = await f.open({ dataDir: join(f.root, 'other') })
  assert.equal((await second.run('tick')).phase, 'ready')
  const count = f.requests.length
  await f.run('tick')
  assert.equal(f.requests.length, count)
  const hint = () => readFile(join(f.cache, 'tray.hint'), 'utf8')
  const checked = (await f.run('status')).checked
  const times = ' ' + (checked + 6 * 3600000) + ' ' + (checked + 86400000)
  assert.equal(await hint(), '1100' + f.record.revision + '1 ready ' + next + times)
  const failing = await f.open({ start: async () => { throw new Error('spawn failed') } })
  assert.equal((await failing.run('boot')).error, true)
  assert.equal(await hint(), '1100' + f.record.revision + '0 ready ' + next + times)
  assert.equal((await second.run('boot')).handedOff, undefined)
  await f.run('nextStart-on')
  assert.equal((await f.run('boot')).handedOff, true)
  assert.deepEqual(f.launches[0].args.slice(4), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/IVORAIGEOPEN'])
  assert.equal((await second.run('boot')).handedOff, undefined)
  assert.equal((await second.run('install', { silent: true })).handedOff, true)
  assert.deepEqual(f.launches[1].args.slice(4), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'])
})

test('machine updates require interactive approval, rollback holds an offered release until manual installation', async t => {
  for (const options of [{ scope: 'machine' }, { holdVersion: next }]) {
    const f = await fixture(t, options)
    if (options.scope) await assert.rejects(f.run('nextStart-on'), { code: 'INVALID_ARGUMENT' })
    else await f.run('nextStart-on')
    await f.ready()
    assert.equal((await f.run('boot')).handedOff, undefined)
    await assert.rejects(f.run('install', { silent: true }), { code: 'INVALID_ARGUMENT' })
    assert.deepEqual(f.launches, [])
    assert.equal((await f.run('install')).handedOff, true)
    assert.equal(f.launches[0].args[0], options.scope ? '/ALLUSERS' : '/CURRENTUSER')
    assert.equal(f.launches[0].args.length, 4)
  }
})

test('Windows update rejects invalid offers, missing features and corrupt or failed downloads', async t => {
  for (const fault of ['offer', 'selection', 'catalog', 'exe', 'missing']) {
    const f = await fixture(t, { offered: fault === 'selection' ? { ...full, desktop: false } : full })
    if (fault === 'offer') f.site.set('update.json', '{}')
    if (fault === 'catalog') f.site.set('current.json', '{}')
    if (fault === 'exe') f.site.get(f.installer.file)[0] ^= 1
    if (fault === 'missing') f.site.delete(f.assets.pages.file)
    await f.run('download-on')
    assert.equal((await f.run('check')).error, true, fault)
    assert.ok(!(await readdir(f.cache)).some(name => name.startsWith('candidate-')))
    assert.deepEqual(f.launches, [])
  }
})

test('a stale or altered cache never authorizes a Windows installer launch', async t => {
  for (const fault of ['exe', 'missing', 'current.json', 'update.json', 'expired', 'revision', 'selection', 'extra']) {
    const f = await fixture(t)
    const folder = await f.ready()
    if (fault === 'exe') await writeFile(join(folder, f.installer.file), Buffer.alloc(f.installer.bytes))
    if (fault === 'missing') await rm(join(folder, f.assets.cli.file))
    if (fault.endsWith('.json')) await writeFile(join(folder, fault), '{}')
    if (fault === 'expired') f.expire()
    if (fault === 'revision') { f.record.revision = randomUUID(); await f.save() }
    if (fault === 'selection') { f.record.active.entries.desktop = false; await f.save() }
    if (fault === 'extra') await writeFile(join(folder, 'extra.dll'), 'unexpected')
    assert.equal((await f.run('install')).error, true, fault)
    assert.deepEqual(f.launches, [])
    if (fault === 'revision') assert.equal((await (await f.open()).run('status')).phase, 'idle')
  }
})

test('a concurrent updater cannot duplicate a check or start a second transfer', async t => {
  const f = await fixture(t)
  const { promise, resolve } = Promise.withResolvers()
  const started = Promise.withResolvers()
  const slow = await f.open({ fetcher: () => { started.resolve(); return promise } })
  const operation = slow.run('check')
  await started.promise
  try { assert.equal((await f.run('check')).busy, true) }
  finally { resolve(new Response(f.site.get('update.json'))) }
  assert.equal((await operation).phase, 'available')
})

test('the workbench timer waits for an active view and respects preferences without leaving a worker', async t => {
  const f = await fixture(t)
  const channel = await f.open()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let active = false
  const stop = channel.watch(() => active)
  t.mock.timers.tick(15000)
  assert.deepEqual(f.requests, [])
  await f.run('remind-off')
  active = true
  t.mock.timers.tick(3600000)
  assert.deepEqual(f.requests, [])
  await f.run('remind-on')
  stop()
  t.mock.timers.tick(3600000)
  assert.deepEqual(f.requests, [])
})

test('status after an upgrade retires the previous queue once, keeping preferences without a network request', async t => {
  const f = await fixture(t)
  assert.equal((await f.run('status')).phase, 'idle')
  assert.deepEqual(await readdir(f.cache), ['state.sqlite'])
  await f.run('nextStart-on')
  await f.run('remind-off')
  const folder = await f.ready()
  assert.equal((await f.run('install')).handedOff, true)
  const count = f.requests.length
  f.record.revision = randomUUID()
  f.record.active.version = next
  f.record.active.id = next + '-123456abcdef'
  await f.save()
  const updated = await f.open()
  const status = await updated.run('status')
  assert.equal(status.current, next)
  assert.equal(status.phase, 'idle')
  assert.equal(status.error, false)
  assert.equal(status.nextStart, true)
  assert.equal(status.remind, false)
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
  const hint = join(f.cache, 'tray.hint')
  assert.equal(await readFile(hint, 'utf8'), '0100' + f.record.revision + '0 idle - 0 0')
  const first = await stat(hint)
  assert.equal((await f.run('status')).error, true)
  assert.deepEqual(await updated.run('status'), status)
  assert.equal((await stat(hint)).ino, first.ino)
  assert.equal(f.requests.length, count)
})

test('a stale status read during a download cannot replace the pending queue', async t => {
  const f = await fixture(t)
  await f.run('check')
  const reader = await f.open({ now: () => Date.now() + 2 * 86400000 })
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const slow = await f.open({ fetcher: async url => {
    const name = url.pathname.split('/').at(-1)
    if (name === f.installer.file) {
      started.resolve()
      await release.promise
    }
    return new Response(f.site.get(name))
  } })
  const operation = slow.run('download')
  await started.promise
  try {
    const before = await readdir(f.cache)
    assert.ok(before.some(name => name.startsWith('candidate-')))
    const hint = join(f.cache, 'tray.hint')
    const contents = await readFile(hint, 'utf8')
    assert.equal((await reader.run('status')).phase, 'idle')
    assert.equal(await readFile(hint, 'utf8'), contents)
    assert.deepEqual(await readdir(f.cache), before)
  } finally { release.resolve() }
  assert.equal((await operation).phase, 'ready')
  assert.equal((await f.run('status')).phase, 'ready')
})

test('expiry only removes the recorded candidate files and leaves additions and siblings intact', async t => {
  const f = await fixture(t)
  const folder = await f.ready()
  const sibling = join(f.cache, 'candidate-' + randomUUID())
  const other = 'ivoraige-0.2.0-windows-x64-online.exe'
  await mkdir(sibling)
  await writeFile(join(sibling, f.installer.file), 'separate')
  await mkdir(join(folder, 'notes'))
  await writeFile(join(folder, 'notes', 'update.json'), 'mine')
  await writeFile(join(folder, 'extra.dll'), 'unknown')
  await writeFile(join(folder, other), 'other')
  f.expire()
  await f.run('status')
  assert.deepEqual((await readdir(folder)).sort(), ['extra.dll', other, 'notes'])
  assert.equal(await readFile(join(folder, 'notes', 'update.json'), 'utf8'), 'mine')
  assert.equal(await readFile(join(sibling, f.installer.file), 'utf8'), 'separate')
})

test('retiring a redirected candidate does not follow a directory link', async t => {
  const f = await fixture(t)
  const folder = await f.ready()
  const target = join(f.cache, 'unrelated')
  await rename(folder, target)
  await symlink(target, folder, 'junction')
  f.expire()
  assert.equal((await f.run('status')).phase, 'idle')
  assert.deepEqual(await readFile(join(target, f.installer.file)), f.site.get(f.installer.file))
})

test('expiry clears the wake-up hint and bad candidates, preserving manual preferences', async t => {
  const f = await fixture(t)
  await f.run('nextStart-on')
  const folder = await f.ready()
  f.expire()
  assert.equal((await f.run('status')).phase, 'idle')
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
  const result = await f.run('boot')
  assert.equal(result.error, true)
  assert.equal(result.nextStart, true)
  assert.deepEqual(f.launches, [])
  assert.equal((await readFile(join(f.cache, 'tray.hint'), 'utf8'))[40], '0')
})

test('an icon-only installation updates without pages, a desktop or a boot schedule', async t => {
  const f = await fixture(t, { entries: { web: false, desktop: false, tray: true } })
  await f.ready()
  assert.equal((await f.run('status')).canSchedule, false)
  assert.equal((await f.run('windows-on')).windows, true)
  await assert.rejects(f.run('nextStart-on'), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual(f.requests.slice(3), [f.assets.runtime.file, f.assets.cli.file, f.assets.tray.file])
  assert.equal((await f.run('boot')).handedOff, undefined)
})
