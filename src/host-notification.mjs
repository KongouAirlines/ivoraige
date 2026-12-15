// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import { basename, dirname } from 'node:path'
import { windowsNative } from './windows-native.mjs'

// Existing desktop/tray session identity. This is only a wake-up key:
// it never authenticates a request or names an owner generation.
export function shellKey(dataDir) {
  // Callers resolve existing aliases first. Windows can also have distinct
  // case-sensitive siblings, so never fold an already canonical path again.
  return createHash('sha256').update(userInfo().username).update('\0').update(dataDir).digest('hex')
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
