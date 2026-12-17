// SPDX-License-Identifier: MIT
// Windows preview. Trust comes from the calling setup program, never from
// the folder containing the optional payloads.
import { createPublicKey } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { canonicalDirectory, defaultDataDirectory } from './data-directory.mjs'
import { prepareHostMaintenance } from './host-maintenance.mjs'
import { openUpdates, updateCommands, transfer, unpack, verified } from './shell-updates.mjs'

const variants = ['core', 'web', 'desktop']
const json = async file => JSON.parse(await readFile(file, 'utf8'))
function within(parent, child) {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

export async function installBundle({ bundle, channel, destination, scope, variant, dataDir, registryRoot }) {
  if (process.platform !== 'win32' || !['user', 'machine'].includes(scope) ||
      !variants.includes(variant) || !isAbsolute(destination)) throw new Error('Invalid Windows installation')
  const key = createPublicKey(channel.publicKey)
  const url = new URL(channel.manifest)
  if (key.asymmetricKeyType !== 'ed25519' || url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error('Invalid installation channel')
  const parent = await realpath(dirname(destination))
  const target = join(parent, basename(destination))
  // Shared programs require a protected parent. Never elevate a helper or
  // write a user-specific data path into the shared launcher.
  if (scope === 'machine' && (dataDir || !process.env.ProgramFiles ||
      relative(await realpath(process.env.ProgramFiles), parent) !== ''))
    throw new Error('Select an authorized Program Files destination and per-account data')
  const data = await canonicalDirectory(dataDir ?? defaultDataDirectory())
  if (within(target, data) || within(data, target)) throw new Error('Keep application and data separate')
  const envelope = await json(join(bundle, 'offline.json'))
  const asset = verified(envelope, key, variant, undefined, true)
  await mkdir(data, { recursive: true })
  const commit = await prepareHostMaintenance({ store: join(data, 'store.sqlite'), registryRoot })
  const stage = await mkdtemp(join(parent, '.ivoraige-setup-'))
  try {
    await stageApplication({ stage, envelope, key, variant, channel, scope, data, source: item => createReadStream(join(bundle, item.file)) })
    return await commit(async () => {
      // Fail on any existing destination, even an empty directory or link.
      try { await lstat(target); throw new Error('Installation destination exists') }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      await rename(stage, target)
      return { target, scope, variant, version: asset.version }
    })
  } finally { await rm(stage, { recursive: true, force: true, maxRetries: 3 }) }
}

// Both the original CLI and the graphical installer prepare immutable files here.
export async function stageApplication({ stage, envelope, key, variant, channel, scope, data, source, offline = true, selection }) {
  const url = new URL(channel.manifest)
  const selected = name => selection ? selection.files.find(file => file.name === name)
    : verified(envelope, key, name, Date.now(), offline)
  const asset = selected(variant)
  const app = join(stage, 'app')
  await mkdir(app)
  for (const file of ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']) {
    const item = selected(file)
    if (item.file !== file) throw new Error('Invalid bootstrap file')
    await transfer(await source(item), item, join(stage, file))
  }
  const archive = join(stage, 'selected.tgz')
  await transfer(await source(asset), asset, archive)
  await unpack(archive, app, variant, asset.version)
  await rm(archive)
  await writeFile(join(app, 'desktop-channel.json'), JSON.stringify({
    publicKey: channel.publicKey, manifest: url.href, scope, variant,
    ...(selection ? { managed: true, mineru: selection.mineru, mcp: selection.mcp } : {}),
    dataDir: scope === 'user' ? data : undefined,
  }), { flag: 'wx' })
  await writeFile(join(stage, 'ivoraige.cmd'),
    '@echo off\r\n"%~dp0node.exe" "%~dp0app\\src\\managed-install.mjs" %*\r\n', { flag: 'wx' })
  return asset.version
}

async function main(args) {
  if (args[0] === 'setup') {
    const [, bundle, trustedConfig, destination, scope, variant, dataDir, ...extra] = args
    if (extra.length) throw new Error('Unexpected setup arguments')
    return installBundle({ bundle, channel: await json(trustedConfig), destination, scope, variant, dataDir })
  }
  const base = resolve(import.meta.dirname, '..')
  const config = await json(join(base, 'desktop-channel.json'))
  const [action = 'launch', bundle, ...extra] = args
  const dataDir = await canonicalDirectory(config.dataDir ?? defaultDataDirectory())
  if (extra.length || (bundle && !variants.includes(action))) throw new Error('Invalid maintenance arguments')
  if (action === 'launch' || action === 'smoke') {
    const { runTray } = await import('../scripts/tray.mjs')
    process.exitCode = await runTray(['--binary', join(base, '..', 'ivoraige-tray.exe'),
      '--data-dir', dataDir, '--' + action])
    return
  }
  if (!['status', 'rollback', ...updateCommands, ...variants].includes(action))
    throw new Error('Unknown maintenance action')
  const channel = await openUpdates({ base, dataDir, variant: config.variant })
  return { scope: config.scope, ...await channel.run(action, { bundle }) }
}

if (import.meta.main && basename(import.meta.filename) === 'managed-install.mjs') {
  // Let module evaluation finish before the slot controller imports
  // stageApplication from this module during a managed CLI request.
  main(process.argv.slice(2)).then(result => {
    if (result) console.log(JSON.stringify(result))
    if (result?.error || result?.busy) process.exitCode = 1
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
}
