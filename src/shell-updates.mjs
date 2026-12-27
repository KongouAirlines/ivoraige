// Managed graphical installs only. The bootstrap and trust anchor stay outside
// release directories. Never run an installer or metadata from the data store.
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { createReadStream, createWriteStream, writeFileSync, renameSync, rmSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { DatabaseSync } from 'node:sqlite'
import semver from 'semver'
import * as tar from 'tar'
import { applicationEntryFiles, hostNativeFiles, shellLauncherFiles } from './host-artifacts.mjs'
import { KernelError } from './errors.mjs'
import { essentials } from './install-plan-format1.mjs'
import { prepareHostMaintenance } from './host-maintenance.mjs'
import { ensurePrivateDirectory } from './host-permissions.mjs'

const maxBytes = 512 * 1024 * 1024
const version = value => typeof value === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(value) && semver.valid(value)
const requireValid = ok => { if (!ok) throw new Error('Invalid release') }
const sha = value => createHash('sha256').update(value).digest('hex')
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const defaults = { download: false, nextStart: false, remind: true, windows: false }
export const updateCommands = ['check', 'download', 'install', 'web', 'desktop',
  ...Object.keys(defaults).flatMap(k => [k + '-on', k + '-off'])]

// Format 2 never changes views or switches versions in the application.
export async function openWindowsUpdates(options) {
  const { openChannel } = await import('./windows-updates.mjs')
  return openChannel(options, { defaults, updateCommands, response, transfer, fetchManifest })
}

export function verified(envelope, key, variant, now, offline = false) {
  const bytes = Buffer.from(envelope.payload, 'base64')
  requireValid(verify(null, bytes, key, Buffer.from(envelope.signature, 'base64')))
  const manifest = JSON.parse(bytes)
  requireValid(manifest.product === 'ivoraige' && manifest.format === 1 && version(manifest.version) &&
    manifest.platform === process.platform && manifest.arch === process.arch &&
    (offline ? manifest.offline === true : !manifest.offline && Number.isSafeInteger(manifest.expires) && manifest.expires > now))
  const asset = manifest.assets[variant]
  const bootstrap = ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe'].includes(variant)
  requireValid(asset && (bootstrap ? asset.file === variant : /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}\.tgz$/.test(asset.file)) &&
    /^[a-f0-9]{64}$/.test(asset.sha256) && Number.isSafeInteger(asset.bytes) &&
    asset.bytes > 0 && asset.bytes <= maxBytes)
  return { ...asset, version: manifest.version }
}

export async function unpack(file, directory, variant, expected) {
  // Reject links, special files, path aliases, traversal and oversized entries
  // before extraction. Nothing from the package executes during installation.
  const names = new Set()
  let size = 0, invalid = false
  await tar.t({ file, strict: true, onReadEntry(entry) {
    const name = entry.path.replace(/\/$/, '')
    size += entry.size
    if (!['File', 'Directory'].includes(entry.type) || names.size >= 100000 ||
        entry.linkpath || size > 2 * 1024 ** 3 || names.has(name.toLowerCase()) ||
        name.split('/').some(s => !s || /[\\:\x00-\x1f]|[. ]$/.test(s) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s))) invalid = true
    names.add(name.toLowerCase())
  } })
  requireValid(!invalid)
  await tar.x({ file, cwd: directory, strict: true, preserveOwner: false, noChmod: true })
  await checkApplication(directory, variant, expected)
}

// The original CLI layout can roll back either to the base app or to a
// previously unpacked release. Both must still satisfy the same entry-point
// contract used at installation, before changing the active pointer.
async function checkApplication(directory, variant, expected) {
  requireValid(['core', 'web', 'desktop'].includes(variant) && (await lstat(directory)).isDirectory())
  requireValid((await lstat(join(directory, 'package.json'))).isFile())
  const pkg = await json(join(directory, 'package.json'))
  requireValid(pkg.name === 'ivoraige' && pkg.version === expected && semver.satisfies(process.version, pkg.engines?.node ?? ''))
  requireValid(pkg.engines?.node && pkg.dependencies && typeof pkg.dependencies === 'object')
  const files = [...hostNativeFiles(), ...shellLauncherFiles(), ...applicationEntryFiles(),
    'src/shell-updates.mjs', 'src/managed-install.mjs', 'dist/dsh.mjs']
  for (const dependency of Object.keys(pkg.dependencies)) {
    requireValid(/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(dependency))
    files.push('node_modules/' + dependency + '/package.json')
  }
  if (variant !== 'core') files.push('dist/web/index.html', 'dist/web/app.js', 'dist/web/app.css')
  if (variant === 'desktop') files.push('dist/native/ivoraige-desktop.exe')
  const directories = new Set()
  for (const name of files) {
    let folder = directory
    for (const part of name.split('/').slice(0, -1)) {
      folder = join(folder, part)
      if (directories.has(folder)) continue
      requireValid((await lstat(folder)).isDirectory())
      directories.add(folder)
    }
    const stat = await lstat(join(directory, name))
    requireValid(stat.isFile() && stat.size > 0)
  }
}

export async function response(fetcher, url) {
  const res = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(120000), cache: 'no-store' })
  requireValid(res.ok && res.body)
  return res.body
}

export async function fetchManifest(fetcher, url, limit = 65536) {
  const chunks = []
  let length = 0
  for await (const chunk of await response(fetcher, url)) {
    requireValid((length += chunk.length) <= limit)
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks))
}

export async function transfer(body, asset, destination) {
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

function channelRoot(parent, base, dataDir) {
  const path = resolve(base) + '\0' + resolve(dataDir)
  return join(parent, '.ivoraige-updates-' + sha(process.platform === 'win32' ? path.toLowerCase() : path))
}

// Activation authority stays in the receipt and signed channel. A stale
// wake-up file must not dispatch a helper after a different release won.
function publishHint(root, result, revision) {
  if (process.platform !== 'win32') return
  const scheduled = result.phase === 'pending' || (result.phase === 'ready' && result.nextStart)
  const bits = [result.download, result.nextStart, result.remind, result.windows].map(Number).join('')
  const temp = join(root, randomUUID() + '.tmp')
  try {
    writeFileSync(temp, bits + (revision ?? result.variant[0]) + Number(scheduled), { flag: 'wx' })
    renameSync(temp, join(root, 'tray.hint'))
  } finally { rmSync(temp, { force: true }) }
}

// Setup (unlike the channel's own boot transaction) commits outside the
// update database. Retain preferences, invalidate only older candidates.
// Called under the same maintenance lease as the receipt replacement.
export async function reconcileUpdates(installation, dataDir, revision) {
  const root = channelRoot(process.env.LOCALAPPDATA, installation, dataDir)
  const path = join(root, 'state.sqlite')
  try { await lstat(path) } catch (error) { if (error.code === 'ENOENT') return; throw error }
  await ensurePrivateDirectory(root)
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    const state = JSON.parse(db.prepare('SELECT value FROM channel WHERE id=1').get()?.value ?? '{}')
    if (state.revision === revision) return
    const preferences = state.preferences
    db.prepare('INSERT OR REPLACE INTO channel VALUES (1, ?)').run(JSON.stringify({ revision, preferences }))
    publishHint(root, { ...defaults, ...preferences }, revision)
    db.exec('COMMIT')
  } finally { db.close() }
}

// A private user-owned directory, separate from documents, even for a copied store.
export async function openUpdates({ base, dataDir, variant, registryRoot, fetcher = fetch, now = Date.now,
  parent = process.platform === 'win32' ? process.env.LOCALAPPDATA : homedir() }) {
  const config = await json(join(base, 'desktop-channel.json'))
  const url = new URL(config.manifest)
  const key = createPublicKey(config.publicKey)
  requireValid(url.protocol === 'https:' && !url.username && !url.password && !url.hash &&
    key.asymmetricKeyType === 'ed25519' && ['desktop', 'web', 'core'].includes(variant))
  const installation = config.managed && resolve(base, '../..')
  const slots = installation && await import('./install-slots.mjs')
  let receipt = installation && await slots.inspect(installation)
  if (installation) requireValid(receipt && receipt.scope === config.scope)
  const original = (await json(join(base, 'package.json'))).version
  requireValid(version(original))
  const root = channelRoot(parent, installation || base, dataDir)
  await ensurePrivateDirectory(root)
  const dbPath = join(root, 'state.sqlite')
  const db = new DatabaseSync(dbPath)
  try { db.exec('CREATE TABLE IF NOT EXISTS channel (id INTEGER PRIMARY KEY, value TEXT NOT NULL)') }
  finally { db.close() }

  const read = connection => {
    const state = JSON.parse(connection.prepare('SELECT value FROM channel WHERE id=1').get()?.value ?? '{}')
    if (receipt && receipt.revision !== state.revision) return { preferences: state.preferences }
    return state
  }
  const active = state => state.active?.version && semver.gte(state.active.version, original) ? state.active : null
  function view(state) {
    const current = receipt?.active ?? active(state)
    return { available: true, current: current?.version ?? original, variant: current?.variant ?? variant,
      version: state.candidate?.version ?? null, phase: state.phase ?? 'idle', error: state.error ?? false,
      canRollback: receipt ? Boolean(receipt.previous) : Object.hasOwn(state, 'previous'), checked: state.checked ?? null, ...defaults, ...state.preferences }
  }
  function snapshot() {
    const reader = new DatabaseSync(dbPath, { readOnly: true })
    try { return read(reader) } finally { reader.close() }
  }
  function location() {
    if (receipt) return join(installation, receipt.active.id, 'app')
    const current = active(snapshot())
    if (!current) return base
    requireValid(/^release-[a-f0-9-]{36}$/.test(current.directory))
    return join(root, current.directory)
  }

  async function run(action, { bundle, signal } = {}) {
    if (action === 'status') return view(snapshot())
    requireValid(updateCommands.includes(action) || action === 'tick' || action === 'boot' || action === 'rollback' || action === 'core')
    const writer = new DatabaseSync(dbPath)
    try {
      // A second UI or tray action must not start the same transfer again.
      try { writer.exec('BEGIN IMMEDIATE') } catch { return { ...view(read(writer)), busy: true } }
      const state = read(writer)
      const before = view(state)
      const save = () => {
        if (receipt) state.revision = receipt.revision
        writer.prepare('INSERT OR REPLACE INTO channel VALUES (1, ?)').run(JSON.stringify(state))
        const result = view(state)
        publishHint(root, result, receipt?.revision)
        writer.exec('COMMIT')
        return result
      }
      // Paired clients may add missing views, never remove a desktop by
      // asking for Web. Replacements require explicit local media.
      if (!bundle && ((action === 'web' && before.variant !== 'core') ||
          (action === 'desktop' && before.variant === 'desktop')))
        throw new KernelError('INVALID_ARGUMENT', 'Use local maintenance to change installed views')
      const preference = action.split('-')[0]
      if (action.includes('-') && Object.hasOwn(defaults, preference)) {
        state.preferences = { ...state.preferences, [preference]: action.endsWith('-on') }
        return save()
      }
      if (action === 'tick' && ((!before.download && !before.remind) ||
          (state.checked && now() - state.checked < 6 * 3600000))) return before
      if (action === 'boot' && !(state.phase === 'pending' || (state.phase === 'ready' && before.nextStart))) return before
      state.error = false
      let temporary, consumed, committing = false
      // No observation can grant exclusion. Capture the selected domain before
      // staging and commit the pointer while the same store lease is held.
      async function admission() {
        await mkdir(dataDir, { recursive: true })
        return prepareHostMaintenance({ store: join(dataDir, 'store.sqlite'), registryRoot, signal })
      }
      try {
        if (action === 'rollback') {
          requireValid(before.canRollback)
          if (receipt) {
            committing = true
            const result = await slots.manageSetup({ action, destination: installation, bundle: installation }, installation,
              { registryRoot, revision: receipt.revision })
            receipt = result.installed
            delete state.candidate
            state.preferences = { ...state.preferences, nextStart: false }
            state.phase = 'idle'
            return save()
          }
          committing = true
          const commit = await admission()
          return await commit(async () => {
            const previous = state.previous
            if (previous) requireValid(/^release-[a-f0-9-]{36}$/.test(previous.directory))
            const target = previous ? join(root, previous.directory) : base
            try {
              await checkApplication(target, previous ? previous.variant : config.variant ?? variant,
                previous?.version ?? original)
            } catch {
              // Do not consume previous, overwrite the wake-up hint, or
              // describe a damaged installation as a busy owner.
              return { ...before, error: true, deferred: 'rollback-target-invalid' }
            }
            state.active = previous
            delete state.previous
            delete state.candidate
            state.phase = 'idle'
            // Do not immediately reinstall the version the operator just reverted.
            state.preferences = { ...state.preferences, nextStart: false }
            return save()
          })
        }
        const adding = ['desktop', 'web', 'core'].includes(action)
        const offline = adding && Boolean(bundle)
        if (adding) requireValid(!state.candidate || state.phase !== 'pending')
        if (action === 'check' || action === 'tick' || adding) {
          const envelope = offline ? await json(join(bundle, 'offline.json')) : await fetchManifest(fetcher, url)
          const target = adding ? action : before.variant
          const asset = verified(envelope, key, target, now(), offline)
          requireValid(semver.gte(asset.version, before.current))
          if (!offline) state.checked = now()
          if (state.candidate && semver.lt(asset.version, state.candidate.version)) throw new Error('Older manifest')
          if (asset.version === before.current && !adding && !state.candidate) {
            state.phase = 'current'
            return save()
          }
          if (state.candidate?.version === asset.version && state.candidate.variant === target) {
            requireValid(state.candidate.digest === asset.sha256)
            state.candidate.envelope = envelope
            state.candidate.offline = offline
            if (adding) state.candidate.explicit = true
            if (adding && state.phase === 'ready') state.phase = 'pending'
          } else {
            // Never supersede an explicit staged choice during an automatic check.
            if (state.phase === 'pending' || (state.phase === 'ready' && action === 'tick') ||
                (state.candidate && state.candidate.variant !== target && !adding)) return save()
            state.candidate = { version: asset.version, digest: asset.sha256, envelope, variant: target, offline, explicit: adding }
            state.phase = 'available'
          }
          if (!adding && (!before.download || state.phase !== 'available')) return save()
        }
        const candidate = state.candidate
        requireValid(candidate.offline || before.variant !== 'desktop' || candidate.variant === 'desktop')
        const asset = verified(candidate.envelope, key, candidate.variant, now(), candidate.offline)
        requireValid(asset.version === candidate.version && candidate.digest === asset.sha256 &&
          (semver.gt(asset.version, before.current) ||
            (asset.version === before.current && candidate.explicit)))
        const archive = join(root, asset.sha256 + '.tgz')
        const files = {}
        if (receipt) {
          for (const name of [...essentials, candidate.variant, ...(receipt.active.mineru ? ['mineru'] : [])])
            files[name] = verified(candidate.envelope, key, name, now(), candidate.offline)
        }
        if (action === 'boot' && receipt) {
          // The receipt is authoritative. A crash before the cache bookkeeping
          // commit invalidates this candidate by revision on the next launch.
          committing = true
          const result = await slots.manageSetup({ action: 'modify', destination: installation, bundle: installation,
            selection: { variant: candidate.variant, mineru: receipt.active.mineru, mcp: receipt.active.mcp } },
          installation, { files, registryRoot, signal, revision: receipt.revision,
            open: item => createReadStream(join(root, item.sha256 + '.tgz')) })
          receipt = result.installed
          delete state.candidate
          state.phase = 'current'
          const updated = save()
          for (const item of Object.values(files))
            await rm(join(root, item.sha256 + '.tgz'), { force: true }).catch(() => {})
          return updated
        }
        if (action === 'boot') {
          committing = true
          const commit = await admission()
          committing = false
          temporary = await mkdtemp(join(root, 'stage-'))
          const verifiedFile = join(temporary, 'release.tgz')
          await transfer(createReadStream(archive), asset, verifiedFile)
          const app = join(temporary, 'app')
          await mkdir(app)
          await unpack(verifiedFile, app, candidate.variant, asset.version)
          committing = true
          return await commit(async () => {
            const directory = 'release-' + randomUUID()
            await rename(app, join(root, directory))
            state.previous = active(state)
            state.active = { directory, version: asset.version, variant: candidate.variant }
            state.phase = 'current'
            delete state.candidate
            const result = save()
            consumed = archive
            return result
          })
        } else if (action === 'install') {
          requireValid(state.phase === 'ready' || state.phase === 'pending')
          state.phase = 'pending'
        } else if (state.phase === 'available') {
          temporary = await mkdtemp(join(root, 'download-'))
          const file = join(temporary, 'download')
          if (candidate.offline) requireValid(bundle)
          for (const item of receipt ? Object.values(files) : [asset]) {
            const source = candidate.offline ? createReadStream(join(bundle, item.file))
              : await response(fetcher, new URL(item.file, url))
            await transfer(source, item, file)
            await rename(file, join(root, item.sha256 + '.tgz'))
          }
          state.phase = adding ? 'pending' : 'ready'
        }
      } catch (error) {
        // Never commit twice or publish an in-memory pointer on an error.
        // Closing the writer aborts an uncommitted transaction.
        if (committing) {
          if (error.details?.reason === 'maintenance-release-unconfirmed') throw error
          if (receipt && action === 'boot' && !error.details && writer.isTransaction) {
            state.error = true
            state.phase = 'available'
            return save()
          }
          return { ...before, busy: true, deferred: error.details?.reason ?? 'maintenance-unavailable' }
        }
        state.error = true
        if (action === 'boot') state.phase = 'available'
        if (action === 'tick') state.checked = now()
      } finally {
        if (consumed) await rm(consumed, { force: true }).catch(() => {})
        if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {})
      }
      return save()
    } finally { writer.close() }
  }
  return { location, run }
}
