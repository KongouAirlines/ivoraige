// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, win32 } from 'node:path'
import { hostNativeFiles } from './host-artifacts.mjs'
import { windowsNative } from './windows-native.mjs'

// Resolve existing aliases first. For a missing suffix, newly created
// directories ordinarily inherit the nearest existing parent's case policy.
export function windowsShellPath(dataDir, sensitivity) {
  const { root } = win32.parse(dataDir)
  let parent = root, identity = root.toLowerCase(), sensitive = false, missing = false
  for (const part of dataDir.slice(root.length).split(win32.sep)) {
    if (!part) continue
    if (!missing) {
      const actual = sensitivity(parent)
      if (actual === undefined) missing = true
      else sensitive = actual
    }
    parent = win32.join(parent, part)
    identity = win32.join(identity, sensitive ? part : part.toLowerCase())
  }
  return identity
}

// A hint can wake an observer or select a window. It never authenticates a
// request. A standalone icon build without a host retains the default Windows
// spelling convention. An installed host must still pass all native checks.
export function shellKey(dataDir) {
  let identity = dataDir
  if (process.platform === 'win32') {
    const [addon] = hostNativeFiles()
    identity = existsSync(new URL('../' + addon, import.meta.url))
      ? windowsShellPath(dataDir, windowsNative().directoryCaseSensitive) : dataDir.toLowerCase()
  }
  return createHash('sha256').update(userInfo().username).update('\0').update(identity).digest('hex')
}

export function trayNotifications(app, store, lifetime) {
  if (process.platform !== 'win32' || basename(store).toLowerCase() !== 'store.sqlite') return
  let key
  try { key = shellKey(dirname(store)) } catch { return }
  const signal = () => {
    try { windowsNative().signalTray(key) } catch { /* The tray is optional. */ }
  }
  // A one-shot owner has no endpoint to watch. Signal only publication
  // and removal of its temporary marker. It needs no task subscriptions.
  if (lifetime === 'ephemeral') return { signal, close() {} }
  let detach
  if (app.records?.activeTaskCounts) {
    let last = app.records.activeTaskCounts()
    detach = app.ctx.on('domain/changed', change => {
      if (change.domain !== 'ivoraige_records' || !['documents', 'imports'].includes(change.table)) return
      const counts = app.records.activeTaskCounts()
      if (counts.running !== last.running || counts.queued !== last.queued) signal()
      last = counts
    })
  }
  return { signal, close() {
    const stop = detach
    detach = undefined
    try { stop?.() } catch { /* Notification teardown cannot block storage disposal. */ }
  } }
}
