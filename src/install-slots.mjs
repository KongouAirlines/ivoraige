// SPDX-License-Identifier: MIT
// Private worker for the native launcher. Trust settings and binaries are
// pinned by the launcher. Only payloads may come from an external folder.
import { createHash, createPublicKey, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as tar from 'tar'
import semver from 'semver'
import { applicationEntryFiles } from './host-artifacts.mjs'
import { stageApplication } from './managed-install.mjs'
import { verified, fetchManifest, response, transfer, reconcileUpdates } from './shell-updates.mjs'
import { choices, essentials, planInstallation, workbenches } from './install-plan-format1.mjs'
import { canonicalDirectory, defaultDataDirectory } from './data-directory.mjs'
import { shellKey } from './host-notification.mjs'
import { prepareHostMaintenance } from './host-maintenance.mjs'

const run = promisify(execFile)
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const optional = async file => {
  try { return await read(file) } catch (e) { if (e.code !== 'ENOENT') throw e }
}
const inside = (parent, child) => {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}
const check = ok => { if (!ok) throw new Error('Invalid installation selection') }
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
const names = [...essentials, ...workbenches, 'mineru']

async function catalog(bundle, channel, online) {
  const key = createPublicKey(channel.publicKey)
  const url = new URL(channel.manifest)
  check(key.asymmetricKeyType === 'ed25519' && url.protocol === 'https:' && !url.username && !url.password)
  const local = {}, remote = {}, declared = []
  const envelope = await optional(join(bundle, 'offline.json'))
  if (envelope) {
    for (const name of names) {
      let item
      try { item = verified(envelope, key, name, Date.now(), true) } catch { continue }
      if (workbenches.includes(name)) declared.push(name)
      const stat = await lstat(join(bundle, item.file)).catch(() => null)
      if (stat?.isFile() && stat.size === item.bytes) local[name] = item
    }
    if (!Object.keys(local).length) throw new Error('Invalid or incomplete signed media')
  }
  if (online) {
    try {
      const signed = await fetchManifest((url, options) => fetch(url, {
        ...options, signal: AbortSignal.timeout(4500),
      }), url)
      for (const name of names) {
        try { remote[name] = verified(signed, key, name, Date.now()) } catch {}
      }
    } catch { /* network unavailable, retain local choices */ }
  }
  return { local, remote, declared }
}

// The candidate was just extracted from authenticated media. Seal the
// installed file names and bytes once, not on every normal tray startup.
// Before executing any previous runtime, check the same complete tree.
async function releaseDigest(folder, spec) {
  check((await lstat(folder)).isDirectory())
  const app = join(folder, 'app')
  const config = await read(join(app, 'desktop-channel.json'))
  check(config.managed && config.variant === spec.variant &&
    config.mineru === spec.mineru && config.mcp === spec.mcp &&
    (await read(join(app, 'package.json'))).version === spec.version)
  const files = await inventory(folder, { filesOnly: true })
  const required = [...essentials, 'ivoraige.cmd', 'app/tray/bridge.mjs', 'app/src/managed-install.mjs',
    'app/dist/host/win32-x64/ivoraige.node']
  for (const name of applicationEntryFiles()) {
    const file = await lstat(join(app, name)).catch(() => null)
    check(file?.isFile() && file.size > 0)
  }
  if (spec.variant !== 'core') required.push('app/dist/web/index.html', 'app/dist/web/app.js', 'app/dist/web/app.css')
  if (spec.variant === 'desktop') required.push('app/dist/native/ivoraige-desktop.exe')
  if (spec.mineru) required.push('app/plugins/mineru/index.mjs', 'app/plugins/mineru/pdf_recovery.py')
  for (const name of required) check(files.includes(join(name)))
  const hash = createHash('sha256')
  for (let i = 0; i < files.length; i += 16) {
    const names = files.slice(i, i + 16)
    const sums = await Promise.all(names.map(async name => {
      const content = createHash('sha256')
      for await (const chunk of createReadStream(join(folder, name))) content.update(chunk)
      return content.digest()
    }))
    for (const [index, name] of names.entries()) hash.update(name).update('\0').update(sums[index])
  }
  return hash.digest('hex')
}

async function probe(folder, spec) {
  const runtime = join(folder, 'node.exe')
  // Execute only after package verification. No profile, host or real DB.
  const script = [
    "import { windowsNative } from './src/windows-native.mjs'",
    "import './src/app.mjs'",
    'windowsNative()',
    spec.mineru ? "await import('./plugins/mineru/index.mjs')" : '',
    'console.log(process.versions.node)',
  ].join('\n')
  const { stdout } = await run(runtime, ['--input-type=module', '-e', script], {
    cwd: join(folder, 'app'), windowsHide: true, timeout: 30000,
  })
  check(semver.valid(stdout.trim()))
  return stdout.trim()
}

async function mineru(folder, item, source) {
  const file = join(folder, 'mineru.tgz')
  await transfer(await source(item), item, file)
  const dest = join(folder, 'app/plugins/mineru')
  await mkdir(dest, { recursive: true })
  const members = new Set()
  let invalid = false
  await tar.t({ file, strict: true, onReadEntry(entry) {
    if (!/^[a-z0-9_.-]+$/i.test(entry.path) || entry.type !== 'File' ||
        members.has(entry.path.toLowerCase())) invalid = true
    members.add(entry.path.toLowerCase())
  } })
  check(!invalid && members.has('pdf_recovery.py') && members.has('package.json'))
  await tar.x({ cwd: dest, file, strict: true, preserveOwner: false })
  const pkg = await read(join(dest, 'package.json'))
  check(pkg.name === '@ivoraige/mineru-source' && pkg.files.every(name => members.has(name.toLowerCase())))
  await rm(file)
}

async function inventory(dir, { filesOnly = false } = {}) {
  const pending = [''], files = []
  while (pending.length) {
    const current = pending.pop()
    for (const entry of await readdir(join(dir, current), { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) pending.push(path)
      else if (!entry.isFile()) throw new Error('Unexpected link in installation')
      if (!filesOnly || entry.isFile()) files.push(path)
    }
  }
  return files.sort()
}

export async function inspect(target) {
  const receipt = await optional(join(target, 'installation.json'))
  if (receipt) {
    check(receipt.product === 'ivoraige' && receipt.format === 1 && receipt.destination === target)
    check(['user', 'machine'].includes(receipt.scope))
    for (const release of [receipt.active, receipt.previous].filter(Boolean))
      check(/^release-[a-f0-9-]{36}$/.test(release.id))
  }
  return receipt
}

async function save(target, record) {
  const file = join(target, 'installation.json')
  const tmp = file + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(record), { flag: 'wx' })
  try { await rename(tmp, file) }
  finally { await rm(tmp, { force: true }) }
}

export async function manageSetup(request, kit, cached) {
  const { action, destination, bundle, cancel } = request
  const config = await read(join(kit, 'setup.json'))
  if (process.platform !== 'win32') throw new Error('Native setup requires Windows x64')
  const channel = config.channel
  check(isAbsolute(destination) && isAbsolute(bundle))
  const target = resolve(destination)
  const installed = await inspect(target)
  if (action === 'status') return { installed }
  if (action === 'list') {
    const sources = await catalog(bundle, channel, request.online)
    // A damaged preloaded variant stays visible even if the online list
    // happens to offer a smaller runnable combination.
    const mediaVariant = ['desktop', 'web', 'core'].find(id => sources.declared.includes(id)) ?? null
    return { available: choices(sources), mediaVariant, online: Boolean(Object.keys(sources.remote).length), installed }
  }
  check(['install', 'modify', 'rollback', 'uninstall'].includes(action))
  check(action === 'install' ? !installed && !existsSync(target) : installed)
  if (cached) check(installed?.revision === cached.revision)
  const scope = installed?.scope ?? request.scope
  const data = await canonicalDirectory(installed?.dataDir || request.dataDir || defaultDataDirectory())
  const parent = await realpath(dirname(target))
  check(relative(parent, dirname(target)) === '' && !inside(data, target) && !inside(target, data))
  check(['machine', 'user'].includes(scope))
  if (scope === 'machine') {
    if (request.dataDir || !process.env.ProgramFiles || relative(await realpath(process.env.ProgramFiles), parent))
      throw new Error('Machine setup requires Program Files and per-user data')
    if (installed) throw new Error('Shared changes require cross-session maintenance')
  }
  if (installed) check(relative(target, await realpath(target)) === '')
  const cancelled = () => {
    cached?.signal?.throwIfAborted()
    if (cancel && existsSync(cancel)) throw new Error('Cancelled before commit')
  }
  cancelled()
  await mkdir(data, { recursive: true })
  const commit = await prepareHostMaintenance({ store: join(data, 'store.sqlite'), registryRoot: cached?.registryRoot,
    signal: cached?.signal, timeoutMs: 155000 })
  const current = async () => {
    cancelled()
    if (installed) check((await inspect(target))?.revision === installed.revision)
    else check(!existsSync(target))
  }
  async function committed(record) {
    // Never misreport the pointer switch if the optional per-user cache
    // was busy. Both the database reader and native launcher gate on revision.
    if (!cached && scope === 'user') {
      try { await reconcileUpdates(target, data, record.revision) }
      catch { return { installed: record, updateRefreshPending: true } }
    }
    return { installed: record }
  }
  if (action === 'rollback') {
    check(installed.previous)
    const previous = installed.previous
    const folder = join(target, previous.id)
    check(previous.integrity && await releaseDigest(folder, previous) === previous.integrity)
    check(await probe(folder, previous) === previous.runtime)
    return commit(async () => {
      await current()
      const record = { ...installed, active: installed.previous, previous: null, revision: randomUUID() }
      await save(target, record)
      return committed(record)
    })
  }
  if (action === 'uninstall') {
    // The inventory is never interpreted as a list of paths to delete. Refuse
    // unexpected content and detach the program as one directory under lease.
    const expected = new Set(await read(join(target, 'owned.json')))
    check(expected.has('installation.json') && expected.has('ivoraige-setup.exe') && expected.has(installed.active.id))
    const actual = await inventory(target)
    if (actual.some(path => !expected.has(path))) throw new Error('Unrecognized files in program directory')
    const retired = join(parent, '.ivoraige-retired-' + randomUUID())
    await commit(async () => {
      await current()
      await rename(target, retired)
    })
    // Recheck after the rename so a late unrelated file is never swept up.
    if ((await inventory(retired)).some(path => !expected.has(path))) {
      await rename(retired, target)
      throw new Error('Unrecognized files in program directory')
    }
    if (request.selfRemoval && resolve(request.selfRemoval) === target) {
      for (const name of await readdir(retired)) {
        if (name !== 'ivoraige-setup.exe') await rm(join(retired, name), { recursive: true, maxRetries: 3 })
      }
      return { removed: true, retained: data, retired }
    }
    await rm(retired, { recursive: true, maxRetries: 3 })
    return { removed: true, retained: data }
  }
  const sources = cached ? { local: cached.files } : await catalog(bundle, channel, request.online)
  const { variant, mineru: includeMineru, mcp } = request.selection
  const selected = planInstallation({ ...sources, variant, mineru: includeMineru, mcp })
  if (!selected) throw new Error('Selected components unavailable')
  if (request.quote && (request.quote.version !== selected.version || request.quote.download !== selected.download))
    throw new Error('Installation catalog changed. Refresh before applying.')
  if (installed && semver.lt(selected.version, installed.active.version)) throw new Error('Older release')
  const stage = await mkdtemp(join(parent, '.ivoraige-stage-'))
  const id = 'release-' + randomUUID()
  const folder = join(stage, id)
  const source = async item => {
    cancelled()
    if (cached) return cached.open(item)
    emit({ progress: item.name })
    return item.source === 'local' ? createReadStream(join(bundle, item.file))
      : response(fetch, new URL(item.file, channel.manifest))
  }
  try {
    await mkdir(folder)
    await stageApplication({ stage: folder, variant: selected.variant, channel, scope,
      data, source, selection: selected })
    if (selected.mineru) await mineru(folder, selected.files.find(f => f.name === 'mineru'), source)
    cancelled()
    if (!cached) emit({ progress: 'probe' })
    const integrity = await releaseDigest(folder, selected)
    const runtime = await probe(folder, selected)
    const active = { id, variant: selected.variant, version: selected.version,
      mcp: selected.mcp, mineru: selected.mineru, runtime, integrity }
    const record = { product: 'ivoraige', format: 1, revision: randomUUID(), destination: target,
      key: scope === 'user' ? shellKey(data) : undefined,
      dataDir: scope === 'user' ? data : undefined, scope, active, previous: installed?.active }
    if (!installed) {
      for (const file of ['ivoraige-setup.exe', 'setup.json', ...Object.keys(config.files)]) {
        await mkdir(dirname(join(stage, file)), { recursive: true })
        // Pin the maintenance runtime to the original release. Share its bytes
        // on filesystems supporting links, even after the active version changes.
        const node = selected.files.find(item => item.name === 'node.exe')
        if (file === 'tools/node.exe' && node.sha256 === config.files[file]) {
          await link(join(folder, 'node.exe'), join(stage, file))
            .catch(() => copyFile(join(kit, file), join(stage, file)))
        } else await copyFile(join(kit, file), join(stage, file))
      }
      await writeFile(join(stage, 'ivoraige.cmd'),
        '@echo off\r\n"%~dp0ivoraige-setup.exe" --launch %*\r\n')
      await save(stage, record)
      await writeFile(join(stage, 'owned.json'), JSON.stringify([...(await inventory(stage)), 'owned.json']))
    }
    const additions = installed ? await inventory(stage) : []
    return await commit(async () => {
      await current()
      if (!installed) await rename(stage, target)
      else {
        const owned = join(target, 'owned.json')
        const tmp = owned + '.' + id
        await writeFile(tmp, JSON.stringify([...(await read(owned)), ...additions]), { flag: 'wx' })
        await rename(tmp, owned)
        await rename(folder, join(target, id))
        await save(target, record)
      }
      return committed(record)
    })
  } finally { await rm(stage, { force: true, recursive: true, maxRetries: 3 }) }
}
