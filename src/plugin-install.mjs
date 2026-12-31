#!/usr/bin/env node
// Controlled offline delivery, not a loader or a second configuration platform.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { readFile, realpath, mkdir, mkdtemp, cp, lstat, rm, readdir, access } from 'node:fs/promises'
import { join, resolve, basename, sep, delimiter, isAbsolute, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { realpathSync, constants } from 'node:fs'
import semver from 'semver'
import { AppBoot, IVORAIGE_DSH_COMMIT, runProfilePnpm, writeFileAtomic } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { ensureProfile } from './model-settings.mjs'
import { isProgramBundle, programAnchor } from './plugin-location.mjs'
import { readPluginManifest, recordDelivery } from './plugin-ownership.mjs'
import { acquireProfile, recoverProfile, snapshotProfile, commitProfile, rollbackProfile } from './plugin-profile.mjs'

const require = createRequire(import.meta.url)
const fail = (code, message) => { throw new KernelError(code, message) }
export const pluginRuntime = Object.freeze({ hostApi: 1, dshCommit: IVORAIGE_DSH_COMMIT,
  cordisVersion: '4.0.4', dshVersion: AppBoot.getDshRuntimeVersion() })
async function manifestAt(directory) { return JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) }
function check(manifest) {
  if (!/^(@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(manifest.name ?? '') || !semver.valid(manifest.version))
    fail('INVALID_ARGUMENT', 'Plugin requires a valid package name and version')
  // New installs and re-enables cannot claim the program package name.
  // A pre-existing user dependency with that name can still be disabled or removed.
  if (isProgramBundle(manifest.name) || manifest.name === 'ivoraige-builtin-sources')
    fail('PRECONDITION_FAILED', 'A program bundle cannot be replaced')
  if (!manifest.dsh?.bundle?.patch) fail('INVALID_ARGUMENT', 'Plugin must declare a DSH bundle patch')
  if (manifest.ivoraige?.hostApi !== pluginRuntime.hostApi || manifest.ivoraige?.dshCommit !== pluginRuntime.dshCommit)
    fail('PRECONDITION_FAILED', 'Plugin host API or pinned DSH runtime does not match')
  const mismatch = AppBoot.evaluatePluginCompatibility(manifest)
  if (mismatch) fail('PRECONDITION_FAILED', AppBoot.pluginCompatibilityWarning(mismatch))
  // This first delivery slice accepts self-contained same-repository packages.
  // DSH/Cordis are provided by the host; pnpm must not install another copy.
  if (['dependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies'].some(key => Object.keys(manifest[key] ?? {}).length))
    fail('COMPONENT_MISSING', 'Install requires a self-contained package; external dependencies are not supplied by this offline delivery path')
  for (const name of Object.keys(manifest.peerDependencies ?? {})) {
    if (name !== '@deepseek-ai/dsh-app-boot' || manifest.peerDependenciesMeta?.[name]?.optional !== true)
      fail('COMPONENT_MISSING', `Unsupported required runtime peer: ${name}`)
  }
  if (Object.keys(manifest.scripts ?? {}).length) fail('PRECONDITION_FAILED', 'Plugin lifecycle scripts are not supported')
}

// Explicit IDs make every nested contribution an activation target. A group
// being active does not establish that its children loaded successfully.
function bundleRows(directory, manifest) {
  const flatten = rows => rows.flatMap(row => [row, ...(row.group && Array.isArray(row.config) ? flatten(row.config) : [])])
  const rows = flatten(AppBoot.composeEntries([AppBoot.bundlePatchPaths(directory, manifest.dsh.bundle)
    .flatMap(file => AppBoot.loadOverlayPatches('dsh', file))]))
  if (rows.some(row => typeof row.id !== 'string' || !row.id || typeof row.name !== 'string' || !row.name) ||
      new Set(rows.map(row => row.id)).size !== rows.length)
    fail('INVALID_ARGUMENT', 'Controlled bundle rows require explicit unique IDs and module names')
  return rows
}

// Development uses the exact lockfile dependency, published consumers can use
// an explicitly installed pnpm. Resolve before copying packages or journalling.
export async function resolvePnpm(command) {
  if (!command) {
    try {
      const bin = join(dirname(require.resolve('pnpm')), 'bin/pnpm.mjs')
      await access(bin)
      return { command: process.execPath, prefix: [bin] }
    } catch { command = 'pnpm' }
  }
  const names = process.platform === 'win32' && !/\.[^/\\]+$/.test(command)
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map(ext => command + ext) : [command]
  const directories = isAbsolute(command) || /[/\\]/.test(command) ? [''] : (process.env.PATH ?? '').split(delimiter)
  for (const directory of directories) for (const name of names) {
    const candidate = resolve(directory, name)
    try { await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK); return { command: candidate, prefix: [] } } catch {}
  }
  throw new KernelError('COMPONENT_MISSING', 'pnpm is not installed. Run npm ci for development, or install pnpm 11.29.1 and put it on PATH.')
}
async function pruneSources(directory, attempt) {
  const packages = join(directory, '.plugin-packages')
  const retained = new Set()
  const slots = new Set(), deliveries = new Set()
  // Treat unreadable or malformed references conservatively: no collection.
  for (const base of [directory, join(directory, '.plugin-previous'), join(directory, '.plugin-transaction')]) {
    let manifest
    try { manifest = await manifestAt(base) } catch (error) { if (error.code === 'ENOENT') continue; return }
    for (const delivery of Object.values(manifest.ivoraige?.deliveries ?? {})) {
      if (delivery) { slots.add(delivery.slot); deliveries.add(delivery.deliveryId) }
    }
    for (const value of Object.values(manifest.dependencies ?? {})) {
      if (typeof value === 'string' && value.startsWith('file:')) retained.add(resolve(directory, value.slice(5)))
    }
  }
  // Only collect completed runtime slots owned by this manager. Preparations
  // may still be downloading in parallel under a shared host lease.
  const resources = join(directory, '.plugin-runtimes')
  try {
    if ((await lstat(resources)).isDirectory()) {
      for (const entry of await readdir(resources, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name) || slots.has(entry.name)) continue
        const path = join(resources, entry.name)
        const marker = await readFile(join(path, '.ivoraige-delivery'), 'utf8').catch(() => '')
        if (!marker) continue
        const owner = JSON.parse(marker)
        if (owner.slot !== entry.name || !/^[a-f0-9]{64}$/.test(owner.deliveryId) ||
            !/^source-[a-zA-Z0-9]{6}$/.test(owner.adapter)) continue
        // Tasks and snapshots can outlive the last rollback point. Keep an
        // exact copy of each distinct delivery, without activating old code.
        if (entry.name !== attempt?.slot && !deliveries.has(owner.deliveryId))
          retained.add(join(packages, owner.adapter))
        else await rm(path, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  let entries
  try { entries = await readdir(packages, { withFileTypes: true }) } catch (error) { if (error.code === 'ENOENT') return; throw error }
  for (const entry of entries) if (entry.isDirectory() && entry.name.startsWith('source-')) {
    const path = join(packages, entry.name)
    if (!retained.has(path)) await rm(path, { recursive: true, force: true })
  }
}
async function updateManagedConfig(directory, name, row) {
  const path = join(directory, '.plugin-config.json')
  let managed = {}
  try { managed = JSON.parse(await readFile(path, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const patchPath = join(directory, 'cordis.patch.yml')
  let patches = AppBoot.loadOverlayPatches('dsh', patchPath)
  const old = managed[name]
  if (old) patches = patches.filter(item => JSON.stringify(item) !== JSON.stringify(old))
  if (row) { patches.push(row); managed[name] = row } else delete managed[name]
  await writeFileAtomic(patchPath, JSON.stringify(patches) + '\n', { mode: 0o600 })
  await writeFileAtomic(path, JSON.stringify(managed) + '\n', { mode: 0o600 })
}
export function parsePluginOptions(configuration) {
  const options = configuration ? JSON.parse(configuration) : {}
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['storePath', 'config', 'allowConfigOverwrite'].includes(key)))
    fail('INVALID_ARGUMENT', 'Plugin options allow only storePath, config and allowConfigOverwrite')
  if (options.allowConfigOverwrite !== undefined && typeof options.allowConfigOverwrite !== 'boolean')
    fail('INVALID_ARGUMENT', 'allowConfigOverwrite must be boolean')
  return options
}

/** All changes require a stopped host; data, credentials and record stores are never removed. */
export async function managePlugins({ directory, action, packageDirectory, name, storePath, config,
  signal, pnpmCommand, allowConfigOverwrite = false, delivery, beforeChange, verifySource } = {}) {
  if (typeof directory !== 'string' || !directory.trim()) fail('INVALID_ARGUMENT', 'A profile directory is required')
  directory = resolve(directory)
  if (action === 'list') {
    const manifest = await readPluginManifest(directory)
    return { runtime: pluginRuntime, observation: 'read-only; concurrent or incomplete changes may not be reflected',
      plugins: manifest.dependencies ? AppBoot.readProfilePlugins({ binName: 'dsh', profileDir: directory, installAnchor: programAnchor }).dependencies : [] }
  }
  // Only the managed delivery path may reuse an already installed source.
  const restoring = action === 'restore' && Boolean(delivery)
  if (restoring) action = 'install'
  if (config !== undefined && (action !== 'install' || !config || typeof config !== 'object' || Array.isArray(config)))
    fail('INVALID_ARGUMENT', 'config must be an install configuration object')
  if (action === 'install' || action === 'remove') pnpmCommand = await resolvePnpm(pnpmCommand)
  const lease = await acquireProfile(directory)
  directory = lease.directory
  try {
    const recovered = await recoverProfile(directory)
    await ensureProfile(directory)
    const location = { binName: 'dsh', profileDir: directory, installAnchor: programAnchor }
    if (action === 'recover') return { recovered, runtime: pluginRuntime,
      plugins: AppBoot.readProfilePlugins(location).dependencies }
    if (action === 'rollback') {
      await rollbackProfile(directory, { allowConfigOverwrite })
      return { application: 'restart-required' }
    }
    if (!['install', 'enable', 'disable', 'remove'].includes(action)) fail('INVALID_ARGUMENT', 'Unknown plugin action')
    let source
    if (action === 'install') {
      if (typeof packageDirectory !== 'string') fail('INVALID_ARGUMENT', 'A local package directory is required')
      source = await realpath(packageDirectory)
      const prepared = delivery && dirname(dirname(source)) === join(directory, '.plugin-runtimes') &&
        basename(dirname(source)).startsWith('.prepare-') && basename(source) === 'adapter'
      if (restoring && (source !== packageDirectory || dirname(source) !== join(directory, '.plugin-packages')))
        fail('PRECONDITION_FAILED', 'The previous adapter is no longer in this profile')
      if (source === directory || (!restoring && !prepared && source.startsWith(directory + sep)) || directory.startsWith(source + sep))
        fail('INVALID_ARGUMENT', 'Package source must be outside its profile')
      const manifest = await manifestAt(source)
      check(manifest)
      name = manifest.name
      // A plain local package must not inherit a managed runtime's overlay
      // or replay identity. Recheck ownership under the profile writer lease.
      if (!delivery && (await manifestAt(directory)).ivoraige?.deliveries?.[name])
        fail('CONFLICT', 'Remove the managed plugin before replacing it with an independent package.')
      bundleRows(source, manifest)
    } else {
      if (isProgramBundle(name)) fail('PRECONDITION_FAILED', 'A program bundle cannot be changed')
      const installed = AppBoot.readProfilePlugins(location).dependencies.find(row => row.name === name)
      if (!installed) fail('COMPONENT_MISSING', `Plugin is not installed: ${name}`)
      if (action === 'enable') check(await manifestAt(join(directory, 'node_modules', name)))
    }
    signal?.throwIfAborted()
    if (action === 'install' && !restoring) {
      // pnpm file-directory imports can hard-link the input. Never point its
      // dependency at an editable checkout or overwrite an earlier version.
      const packages = join(directory, '.plugin-packages')
      await mkdir(packages, { recursive: true })
      const staged = await mkdtemp(join(packages, 'source-'))
      await cp(source, staged, { recursive: true, filter: async path => {
        if (['node_modules', '.git'].includes(basename(path))) return false
        if ((await lstat(path)).isSymbolicLink()) fail('INVALID_ARGUMENT', 'Local package sources must not contain symlinks')
        return true
      } })
      source = staged
      const copy = await manifestAt(source)
      check(copy)
      if (copy.name !== name) fail('CONFLICT', 'The plugin name changed while staging the package.')
    }
    if (beforeChange) await beforeChange(await manifestAt(directory), name, source)
    await snapshotProfile(directory)
    let validationPid
    try {
      if (action === 'install' || action === 'remove') {
        const args = action === 'install' ? ['add', `file:${source}`] : ['remove', name]
        const result = await runProfilePnpm({ profile: 'ivoraige', dir: directory,
          installAnchor: location.installAnchor, cwd: directory }, args, {
          // Upstream repair invokes pnpm a second time using options.args, not
          // the primary argv. Keep every safety restriction on that shared prefix.
          args: [...pnpmCommand.prefix, '--config.offline=true', '--config.ignore-scripts=true',
            `--store-dir=${join(directory, '.plugin-store')}`, '--config.auto-install-peers=false',
            '--config.dedupe-peer-dependents=false', '--package-import-method=copy',
            '--config.manage-package-manager-versions=false',
            `--cache-dir=${join(directory, '.plugin-manager', 'cache')}`],
          env: { NODE_DISABLE_COMPILE_CACHE: '1', PNPM_HOME: join(directory, '.plugin-manager', 'home'),
            NPM_CONFIG_USERCONFIG: join(directory, '.plugin-manager', 'npmrc') },
          command: pnpmCommand.command, execution: 'service', outputBytes: 32768, idleTimeoutMs: 30000,
          signal, activateNewBundles: false,
        })
        if (result.exitCode !== 0 || result.timedOut) fail('UPSTREAM_FAILURE', result.output || 'Offline package operation failed')
      }
      signal?.throwIfAborted()
      if (action === 'install') check(await manifestAt(join(directory, 'node_modules', name)))
      const manifest = await manifestAt(directory)
      const bundles = (manifest.dsh?.profile?.bundles ?? []).filter(bundle => bundle !== name)
      if (action === 'install' || action === 'enable') bundles.push(name)
      if (action === 'install' || action === 'remove') recordDelivery(manifest, name, delivery)
      AppBoot.writeProfileBundles(directory, manifest, bundles)
      if (config !== undefined) {
        if (action !== 'install' || !config || typeof config !== 'object' || Array.isArray(config)) fail('INVALID_ARGUMENT', 'config must be an install configuration object')
        const installed = await manifestAt(join(directory, 'node_modules', name))
        const rows = AppBoot.composeEntries([AppBoot.bundlePatchPaths(join(directory, 'node_modules', name), installed.dsh.bundle)
          .flatMap(file => AppBoot.loadOverlayPatches('dsh', file))])
        if (rows.length !== 1 || !rows[0].id) fail('INVALID_ARGUMENT', 'config requires a single-entry bundle')
        await updateManagedConfig(directory, name, { id: rows[0].id, config })
      }
      if (action === 'remove') await updateManagedConfig(directory, name)
      if (action === 'install' || action === 'enable') {
        const installed = await manifestAt(join(directory, 'node_modules', name))
        const installedPath = join(directory, 'node_modules', name)
        const resolved = AppBoot.resolveBundleDir('dsh', name, programAnchor, directory)
        if (await realpath(resolved) !== await realpath(installedPath))
          fail('CONFLICT', 'A program package already provides this name. Choose a different plugin package.')
        const ids = bundleRows(installedPath, installed).map(row => row.id)
        // Fresh process: ESM caches must not validate a previous installed version.
        lease.releaseProbe()
        let validationFailure
        try {
          const validation = promisify(execFile)(process.execPath, [fileURLToPath(new URL('./plugin-validate.mjs', import.meta.url)),
          JSON.stringify({ directory, storePath, ids, verifySource })], { timeout: 30000, maxBuffer: 32768, windowsHide: true, signal })
          validationPid = validation.child.pid
          await validation
        }
        catch (error) { validationFailure = new KernelError('PRECONDITION_FAILED',
          `Plugin activation failed: ${error.stderr || error.message}`, {}, { cause: error }) }
        // A child may release its lease between this attempt and the outer
        // recovery retry. Do not replace its activation failure with a transient
        // ownership error when the retry can safely complete recovery.
        try { await lease.reacquireProbe() }
        catch (error) { throw validationFailure ?? error }
        if (validationFailure) throw validationFailure
      }
      await commitProfile(directory)
      return { name, application: 'restart-required', runtime: pluginRuntime }
    } catch (error) {
      // execFile cancellation/timeout can reject before a SIGTERM-resistant
      // validator exits. Never restore packages while that process owns them.
      try { await lease.reacquireProbe() }
      catch (cause) {
        throw new KernelError('CONFLICT', 'Plugin validation is still running; package recovery is pending until it exits',
          { recoveryPending: true, ...(validationPid ? { validationPid } : {}) }, { cause })
      }
      await recoverProfile(directory)
      throw error
    }
  } finally { await pruneSources(directory, restoring ? undefined : delivery).catch(() => {}); lease.release() }
}

// Only operational recovery fields cross the CLI boundary; never dump causes
// or arbitrary plugin-provided details into the diagnostic object.
export function pluginDiagnostic(error) {
  const details = {}
  if (error.details?.recoveryPending === true) details.recoveryPending = true
  if (Number.isSafeInteger(error.details?.validationPid) && error.details.validationPid > 0)
    details.validationPid = error.details.validationPid
  return { code: error.code ?? 'UPSTREAM_FAILURE', message: error.message,
    ...(Object.keys(details).length ? { details } : {}) }
}

function invokedAsCli() {
  if (!process.argv[1]) return false
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])) }
  catch { return false }
}

// Recovery remains available without starting AppBoot or the optional plugin.
// Canonicalize both sides for npm bin links and macOS temporary-directory aliases.
if (invokedAsCli()) {
  try {
    const [action, directory, target, configuration] = process.argv.slice(2)
    console.log(JSON.stringify(await managePlugins({ action, directory, name: target,
      packageDirectory: target, ...parsePluginOptions(configuration) })))
  } catch (error) {
    console.error(JSON.stringify(pluginDiagnostic(error)))
    process.exitCode = 1
  }
}
