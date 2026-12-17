// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import { basename, dirname, win32 } from 'node:path'
import { windowsNative } from './windows-native.mjs'

// The addon and the standalone tray return the same per-parent case flags.
// Never silently fall back to folding a case-sensitive component.
export function windowsShellPath(dataDir, flags) {
  const { root } = win32.parse(dataDir)
  const parts = dataDir.slice(root.length).split(win32.sep).filter(Boolean)
  if (typeof flags !== 'string' || flags.length !== parts.length || /[^01]/.test(flags))
    throw new Error('Cannot verify directory case rules. Use a matching Windows tray and launcher.')
  return win32.join(root.toLowerCase(), ...parts.map((part, i) => flags[i] === '1' ? part : part.toLowerCase()))
}

// A hint can wake an observer or select a window. It never authenticates a request.
export function shellKey(dataDir, caseFlags) {
  const identity = process.platform === 'win32'
    ? windowsShellPath(dataDir, caseFlags ?? windowsNative().shellCaseFlags(dataDir)) : dataDir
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
