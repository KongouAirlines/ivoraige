import { realpath, stat } from 'node:fs/promises'
import { dirname, basename, join, resolve } from 'node:path'
import { KernelError } from './errors.mjs'

export async function canonicalStorePath(store) {
  const absolute = resolve(store)
  try { return await realpath(absolute) }
  catch (error) {
    if (error.code === 'ENOTDIR') throw new KernelError('INVALID_ARGUMENT',
      `Store parent is not a directory: ${dirname(absolute)}`, { parent: dirname(absolute) }, { cause: error })
    if (error.code !== 'ENOENT') throw error
    // The database need not exist yet, but its parent must exist before boot.
    const parent = dirname(absolute)
    try { return join(await realpath(parent), basename(absolute)) }
    catch (cause) {
      if (cause.code === 'ENOENT' || cause.code === 'ENOTDIR') throw new KernelError('INVALID_ARGUMENT',
        `Store parent directory does not exist or is not a directory: ${parent}`, { parent }, { cause })
      throw cause
    }
  }
}

// On a local filesystem with working SQLite locks, BEGIN IMMEDIATE provides
// process ownership and the OS releases it after a crash. Network filesystems
// (including NFS/SMB) are outside this guarantee; keep stores on local disks.
// This sidecar is ownership coordination only. DSH owns the application database
// and all records. Never unlink the sidecar while an owner may still be running.
export async function acquireStoreLock(store, { deferBusy = false, beforeAcquire } = {}) {
  const path = await canonicalStorePath(store)
  try {
    if ((await stat(path)).nlink > 1) {
      throw new KernelError('CONFLICT',
        `Store has hard-linked aliases: ${path}. Open the database through one path after removing its hard links.`,
        { store: path })
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const { DatabaseSync } = await import('node:sqlite')
  // Run cancellation checks after asynchronous path resolution and imports,
  // immediately before opening (and potentially creating) the sidecar.
  beforeAcquire?.()
  const lockPath = `${path}.owner.sqlite`
  let db
  try {
    db = new DatabaseSync(lockPath, { timeout: 0 })
    db.exec('BEGIN IMMEDIATE')
  } catch (error) {
    try { db?.close() } catch { /* Preserve the acquisition error. */ }
    // SQLite primary result codes: BUSY=5, LOCKED=6 (extended codes retain low byte).
    const sqliteCode = Number.isInteger(error.errcode) ? error.errcode & 0xff : undefined
    if (sqliteCode === 5 || sqliteCode === 6 ||
        (sqliteCode === undefined && error.message?.includes('database is locked'))) {
      if (deferBusy) return null
      throw new KernelError('CONFLICT',
        `Store is already open by another process: ${path}. CLI commands attach through the same --store; --url only verifies its HTTP origin. Close the owner first if attachment is unavailable.`,
        { store: path })
    }
    throw error
  }
  let released = false
  return {
    path,
    release() {
      if (released) return
      db.close() // Closing rolls back the open ownership transaction.
      released = true
    },
  }
}
