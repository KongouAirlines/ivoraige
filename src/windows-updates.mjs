// SPDX-License-Identifier: MIT
// A per-account queue for one installed copy. Only the Windows installer
// owns program files, active revisions and coordination with running views.
import { spawn } from 'node:child_process'
import { createHash, createPublicKey, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import semver from 'semver'
import { KernelError } from './errors.mjs'
import { ensurePrivateDirectory } from './host-permissions.mjs'
import { planInstallation } from './install-plan.mjs'
import { installedWindowsApp, windowsUpdateRoot } from './windows-installation.mjs'
import { verifyWindowsCatalog, verifyWindowsUpdate } from './windows-update-plan.mjs'

const catalogLimit = 16 * 1024 ** 2
const interval = 6 * 3600000
const requireValid = ok => { if (!ok) throw new Error('The Windows update is unavailable') }
const cacheName = /^candidate-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const defaults = { download: false, nextStart: false, remind: true, windows: false }
const updateCommands = ['check', 'download', 'install',
  ...Object.keys(defaults).flatMap(k => [k + '-on', k + '-off'])]

async function response(fetcher, url) {
  const res = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(120000), cache: 'no-store' })
  requireValid(res.ok && res.body)
  return res.body
}

async function fetchManifest(fetcher, url, limit = 65536) {
  const chunks = []
  let length = 0
  for await (const chunk of await response(fetcher, url)) {
    requireValid((length += chunk.length) <= limit)
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks))
}

async function transfer(body, asset, destination) {
  const hash = createHash('sha256')
  let length = 0
  await pipeline(body, async function * (source) {
    for await (const chunk of source) {
      requireValid((length += chunk.length) <= asset.bytes)
      hash.update(chunk)
      yield chunk
    }
  }, createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
  requireValid(length === asset.bytes && hash.digest('hex') === asset.sha256)
}

// A queue owns one candidate, never siblings, links or arbitrary additions.
async function discard(root, name, target) {
  if (typeof name !== 'string' || !cacheName.test(name) ||
      typeof target !== 'string' || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(target)) return
  const folder = join(root, name)
  if (!(await lstat(folder)).isDirectory()) return
  const prefix = 'ivoraige-' + target + '-'
  const owned = new Set(['current.json', 'update.json', prefix + 'windows-x64-online.exe',
    ...['runtime', 'cli', 'pages', 'desktop', 'tray'].map(id => prefix + 'win32-x64-' + id + '.tgz')])
  for (const file of await readdir(folder, { withFileTypes: true })) {
    if (file.isFile() && owned.has(file.name)) await unlink(join(folder, file.name)).catch(() => {})
  }
  await rmdir(folder)
}

async function readDocument(path, limit = 65536) {
  const info = await lstat(path)
  requireValid(info.isFile() && info.size <= limit)
  return JSON.parse(await readFile(path, 'utf8'))
}

function startInstaller(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: dirname(file), detached: true, stdio: 'ignore',
      windowsHide: args.includes('/VERYSILENT') })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

export async function openWindowsUpdates({ installation, parent, fetcher = fetch, now = Date.now, start = startInstaller }) {
  const { scope, revision, version, entries } = installation
  const canSchedule = scope === 'user' && (entries.web || entries.desktop)
  const commands = updateCommands.filter(name => (canSchedule || !name.startsWith('nextStart-')) &&
    (entries.tray || !name.startsWith('windows-')))
  const config = await readDocument(join(installation.root, 'maintenance/channel.json'))
  requireValid(config.product === 'ivoraige' && config.format === 2 && config.version === version &&
    typeof config.channel?.publicKey === 'string' && config.channel.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'))
  const url = new URL(config.channel.manifest)
  const key = createPublicKey(config.channel.publicKey)
  requireValid(key.asymmetricKeyType === 'ed25519' && !url.username && !url.password && !url.search && !url.hash &&
    url.pathname.endsWith('/current.json') && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1')))
  const root = windowsUpdateRoot(installation, parent)
  await ensurePrivateDirectory(dirname(root))
  await ensurePrivateDirectory(root)
  const path = join(root, 'state.sqlite')
  const db = new DatabaseSync(path)
  try { db.exec('CREATE TABLE IF NOT EXISTS channel (id INTEGER PRIMARY KEY, value TEXT NOT NULL)') }
  finally { db.close() }

  async function current() {
    const live = await installedWindowsApp(installation.app, { fresh: true })
    requireValid(live?.installId === installation.installId && live.revision === revision &&
      live.scope === scope && live.version === version &&
      Object.keys(entries).every(id => entries[id] === live.entries[id]))
    try { await lstat(join(live.root, 'maintenance/change.json')) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    throw new Error('Installation maintenance in progress')
  }

  function view(state) {
    const preferences = { ...defaults }
    for (const name of Object.keys(defaults)) {
      if (typeof state.preferences?.[name] === 'boolean') preferences[name] = state.preferences[name]
    }
    if (!canSchedule) preferences.nextStart = false
    if (!entries.tray) preferences.windows = false
    return { ...preferences, available: true, current: version, scope, canSchedule, canNotify: entries.tray,
      held: Boolean(state.offer && state.offer.version === config.holdVersion),
      phase: state.phase ?? 'idle', version: state.offer?.version ?? null, checked: state.checked ?? null,
      error: Boolean(state.error) }
  }

  function offer(envelope, expected) {
    return verifyWindowsUpdate(envelope, key, { selection: entries, version: expected, now: now() })
  }

  function archives(envelope, update) {
    const manifest = verifyWindowsCatalog(envelope, key, { version: update.version, now: now() })
    requireValid(Object.keys(entries).every(id => manifest.entries[id] === update.entries[id]))
    const plan = planInstallation({ manifest, selection: entries, webview2Installed: true })
    return { expires: Math.min(update.expires, manifest.expires),
      files: plan.components.map(id => manifest.assets[id]) }
  }

  async function download(state, request, signal) {
    const update = offer(state.offer.envelope, state.offer.version)
    requireValid(semver.gt(update.version, version))
    const envelope = await fetchManifest(request, url, catalogLimit)
    const { files, expires } = archives(envelope, update)
    const name = 'candidate-' + randomUUID()
    const folder = join(root, name)
    await mkdir(folder, { mode: 0o700 })
    try {
      await writeFile(join(folder, 'update.json'), JSON.stringify(state.offer.envelope), { flag: 'wx' })
      await writeFile(join(folder, 'current.json'), JSON.stringify(envelope), { flag: 'wx' })
      for (const asset of [update.installer, ...files]) {
        const body = await response(request, new URL(asset.file, url))
        await transfer(body, asset, join(folder, asset.file))
      }
      await current()
      signal?.throwIfAborted()
      requireValid(expires > now())
      state.cache = name
      state.expires = expires
      state.phase = 'ready'
      state.consumed = false
    } finally {
      if (state.cache !== name) await discard(root, name, update.version).catch(() => {})
    }
  }

  async function launch(state, automatic, silent) {
    requireValid(state.phase === 'ready' && cacheName.test(state.cache))
    const folder = join(root, state.cache)
    requireValid((await lstat(folder)).isDirectory())
    const update = offer(await readDocument(join(folder, 'update.json')), state.offer.version)
    requireValid(update.installer.sha256 === state.offer.sha256 && semver.gt(update.version, version))
    if (automatic || silent) requireValid(update.version !== config.holdVersion)
    const { files, expires } = archives(await readDocument(join(folder, 'current.json'), catalogLimit), update)
    // No unlisted DLLs beside the EXE. The installer verifies the archives
    // as it extracts them, so do not reread hundreds of MB here.
    requireValid((await readdir(folder)).length === files.length + 3)
    for (const asset of [update.installer, ...files]) {
      const info = await lstat(join(folder, asset.file))
      requireValid(info.isFile() && info.size === asset.bytes)
    }
    const exe = join(folder, update.installer.file)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(exe)) hash.update(chunk)
    requireValid(hash.digest('hex') === update.installer.sha256)
    await current()
    requireValid(expires > now())
    const args = [scope === 'machine' ? '/ALLUSERS' : '/CURRENTUSER',
      '/ACTION=update', '/IVORAIGECACHE', '/EXPECTED=' + revision]
    if (automatic || silent) args.push('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
    if (automatic) args.push('/IVORAIGEOPEN')
    return () => start(exe, args)
  }

  async function run(action, { signal, silent = false } = {}) {
    if (silent && (action !== 'install' || scope !== 'user'))
      throw new KernelError('INVALID_ARGUMENT', 'All-users updates require interactive approval.')
    if (!commands.includes(action) && !['status', 'tick', 'boot'].includes(action))
      throw new KernelError('INVALID_ARGUMENT', 'Unsupported Windows update action')
    const writer = new DatabaseSync(path)
    try {
      const read = () => JSON.parse(writer.prepare('SELECT value FROM channel WHERE id=1').get()?.value ?? '{}')
      const stale = row => row.revision !== revision || row.expires <= now()
      // Ordinary status reads need no writer lock. Recheck stale snapshots
      // under that lock in case another process has replaced the candidate.
      if (action === 'status') {
        const snapshot = read()
        if (!snapshot.revision || !stale(snapshot)) return view(snapshot)
      }
      let busy = false
      try { writer.exec('BEGIN IMMEDIATE') } catch { busy = true }
      const prior = read()
      const priorCache = prior.cache, priorVersion = prior.offer?.version
      const reset = stale(prior)
      const state = reset ? { revision, preferences: prior.preferences, error: prior.revision === revision } : prior
      const before = view(state)
      if (action === 'status' && (busy || !prior.revision || !reset)) return before
      if (silent && before.held)
        throw new KernelError('INVALID_ARGUMENT', 'Install a rolled-back version interactively.')
      if (busy) return { ...before, busy: true }
      if (action === 'tick' && ((!before.download && !before.remind) ||
          (state.checked && now() - state.checked < interval))) return before
      if (action === 'boot' && !reset && (!canSchedule || before.held || !before.nextStart || state.consumed || state.phase !== 'ready'))
        return before

      const save = async () => {
        const status = view(state)
        writer.prepare('INSERT OR REPLACE INTO channel VALUES (1, ?)').run(JSON.stringify(state))
        const bits = [status.download, status.nextStart, status.remind, status.windows].map(Number).join('')
        const scheduled = status.phase === 'ready' && status.nextStart && !status.held && !state.consumed
        const due = status.checked ? status.checked + interval : 0
        const hint = [bits + revision + Number(scheduled), status.phase, status.version ?? '-', due, state.expires ?? 0].join(' ')
        const temp = join(root, randomUUID() + '.tmp')
        try {
          await writeFile(temp, hint, { flag: 'wx' })
          await rename(temp, join(root, 'tray.hint'))
        } finally { await rm(temp, { force: true }) }
        writer.exec('COMMIT')
        if (priorCache !== state.cache) await discard(root, priorCache, priorVersion).catch(() => {})
        return status
      }

      try { await current() } catch { return { ...before, error: true } }
      if (action === 'status' || (action === 'boot' && reset)) return await save()
      const [preference, toggle] = action.split('-')
      if (toggle) {
        state.preferences = { ...state.preferences, [preference]: toggle === 'on' }
        if (preference === 'nextStart') state.consumed = false
        return await save()
      }
      state.error = false
      if (action === 'install' || action === 'boot') {
        let handoff
        try { handoff = await launch(state, action === 'boot', silent) }
        catch {
          state.error = true
          state.phase = state.offer ? 'available' : 'idle'
          delete state.cache
          return await save()
        }
        // Publish consumption before starting the installer: a retry after
        // a cancelled or deferred change must not re-enter automatic boot.
        state.consumed = true
        const status = await save()
        try { await handoff(); return { ...status, handedOff: true } }
        catch { return { ...status, error: true } }
      }
      try {
        const budget = AbortSignal.timeout(135000)
        const request = (url, options) => fetcher(url, { ...options,
          signal: AbortSignal.any([options.signal, budget, ...(signal ? [signal] : [])]) })
        if (action === 'check' || action === 'tick') {
          state.checked = now()
          const envelope = await fetchManifest(request, new URL('update.json', url))
          const update = offer(envelope)
          const target = update.version
          requireValid(semver.gte(target, version) && (!state.offer || semver.gte(target, state.offer.version)))
          const same = state.offer?.version === target
          if (same) requireValid(state.offer.sha256 === update.installer.sha256)
          if (target === version) state.phase = 'current'
          else if (!same || state.phase !== 'ready') {
            state.offer = { version: target, sha256: update.installer.sha256, envelope }
            state.expires = update.expires
            state.phase = 'available'
            delete state.cache
            if (before.download) await download(state, request, signal)
          }
        } else {
          // Only an explicit download replaces a ready candidate. Keep it
          // until all selected archives in the fresh directory have passed.
          requireValid(action === 'download' && (state.phase === 'available' || state.phase === 'ready'))
          await download(state, request, signal)
        }
      } catch { state.error = true }
      return await save()
    } finally { writer.close() }
  }

  // Start only while a paired workbench is open. A tray uses the same
  // persisted check time but no resident Node process.
  function watch(active) {
    const controller = new AbortController()
    let timer = setTimeout(tick, 15000).unref()
    function tick() {
      if (active()) void run('tick', { signal: controller.signal }).catch(() => {})
      timer = setTimeout(tick, 3600000).unref()
    }
    return () => { clearTimeout(timer); controller.abort() }
  }
  return { commands, run, watch }
}
