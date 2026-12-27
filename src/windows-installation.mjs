// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { KernelError } from './errors.mjs'
import { windowsComponentFiles } from './host-artifacts.mjs'

const appRoot = resolve(import.meta.dirname, '..')
const members = windowsComponentFiles()
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const version = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/
const same = (a, b) => typeof a === 'string' && isAbsolute(a) && relative(a, b) === ''

export function windowsUpdateRoot(installation, parent = process.env.LOCALAPPDATA) {
  if (!parent || !isAbsolute(parent) || !uuid.test(installation.installId)) invalid()
  return join(parent, 'ivoraige-updates', installation.installId)
}

function invalid(reason = 'installation-invalid') {
  throw new KernelError('COMPONENT_MISSING', 'Check or repair the active ivoraige installation.', { reason })
}

function parse(text, directory) {
  let record
  try { record = JSON.parse(text) } catch { invalid() }
  const active = record?.active
  const entries = active?.entries
  if (record?.product !== 'ivoraige' || record.format !== 2 || !['user', 'machine'].includes(record.scope) ||
      ![record.installId, record.revision].every(value => typeof value === 'string' && uuid.test(value)) ||
      typeof active?.version !== 'string' || !version.test(active.version) ||
      typeof active.id !== 'string' || !active.id.startsWith(active.version + '-') ||
      !/^[0-9a-f]{12}$/.test(active.id.slice(active.version.length + 1)) ||
      !entries || Object.keys(entries).length !== 3 ||
      !['web', 'desktop', 'tray'].every(id => typeof entries[id] === 'boolean')) invalid()
  if (active.id !== basename(directory)) invalid('installation-changed')
  return record
}

// Native launches already captured the committed receipt. A direct module invocation
// in a version directory, or copying configuration for another process, needs disk.
export async function installedWindowsApp(folder = appRoot, { fresh = false } = {}) {
  const { IVORAIGE_INSTALL_ROOT: suppliedRoot, IVORAIGE_INSTALL_STATE: state,
    IVORAIGE_APP_ROOT: suppliedApp, IVORAIGE_INSTALL_REVISION: revision } = process.env
  const native = suppliedRoot !== undefined || state !== undefined
  const app = resolve(folder)
  const directory = dirname(app)
  const root = dirname(dirname(directory))
  if (basename(app) !== 'app' || basename(dirname(directory)) !== 'versions') {
    if (native) invalid()
    return null
  }

  let record
  if (native) {
    if (!same(suppliedRoot, root) || !same(suppliedApp, app)) invalid()
    record = parse(state, directory)
    if (revision !== record.revision) invalid('installation-changed')
  }
  if (!native || fresh) {
    let text
    try { text = await readFile(join(root, 'maintenance', 'installation.json'), 'utf8') }
    catch (error) {
      // An unrelated portable directory named versions/<name>/app has no receipt.
      if (!native && error.code === 'ENOENT' && !/^\d+\.\d+\.\d+-[0-9a-f]{12}$/.test(basename(directory))) return null
      invalid()
    }
    const committed = parse(text, directory)
    if (record && (record.installId !== committed.installId || record.revision !== committed.revision))
      invalid('installation-changed')
    record = committed
  }
  const { active, installId, scope } = record
  const { entries } = active
  return {
    root, app, installId, scope, revision: record.revision, version: active.version, entries,
    cli: join(root, 'ivoraige-cli.exe'), runtime: join(directory, members.runtime[0]),
    desktop: entries.desktop ? join(directory, members.desktop[0]) : null,
    tray: entries.tray ? join(directory, members.tray[0]) : null,
  }
}

// The tray bridge can repeat the selected desktop path. No override grants an entry.
export function windowsEntry(installation, entry, binary) {
  if (!installation) return binary
  if (!installation.entries[entry])
    throw new KernelError('COMPONENT_MISSING', 'Add the ' + entry + ' entry in installation maintenance.',
      { reason: 'entry-not-selected', entry })
  const selected = installation[entry]
  if (binary !== undefined && !same(binary, selected))
    throw new KernelError('INVALID_ARGUMENT', 'Use the installed ' + entry + ' entry without a binary override.')
  return selected
}
