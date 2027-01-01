// SPDX-License-Identifier: MIT
// Only a live, store-owning host can hold a prepared change. The receipt is
// diagnostic data, never an instruction to execute a package after a crash.
import { createHash, randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { writeFileAtomic } from '../dist/dsh.mjs'

const codes = new Set(['CONFLICT', 'PRECONDITION_FAILED', 'COMPONENT_MISSING', 'INVALID_ARGUMENT',
  'NOT_FOUND', 'UPSTREAM_FAILURE', 'DISK_FULL', 'INTERRUPTED', 'WINDOWS_VC_RUNTIME_REQUIRED'])

export function pluginFailureCode(error) {
  if (error.code === 'ENOSPC') return 'DISK_FULL'
  if (error.code === 'ENOENT') return 'NOT_FOUND'
  if (error instanceof SyntaxError || error.code === 'TAR_BAD_ARCHIVE') return 'INVALID_ARGUMENT'
  return codes.has(error.code) ? error.code : 'UPSTREAM_FAILURE'
}

export class PluginReceipt {
  constructor(directory, storePath) {
    // Multiple stores may share a profile. The current store lease protects
    // this host's receipt without an additional lock.
    const owner = createHash('sha256').update(storePath).digest('hex')
    this.resources = join(directory, '.plugin-runtimes')
    this.path = join(directory, '.plugin-change-' + owner + '.json')
  }

  async read() {
    let saved
    try { saved = JSON.parse(await readFile(this.path, 'utf8')) }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return; throw error }
    if (!saved || !/^[a-z0-9-]+$/.test(saved.id) || !codes.has(saved.code) ||
        !['install', 'remove', 'enable', 'disable', 'restore'].includes(saved.action)) return
    const { id, action, code } = saved
    if (saved.stage && /^\.prepare-[a-zA-Z0-9]{6}$/.test(saved.stage) && typeof saved.owner === 'string') {
      const stage = join(this.resources, saved.stage)
      try {
        if ((await lstat(this.resources)).isDirectory() && (await lstat(stage)).isDirectory() &&
            await readFile(join(stage, '.ivoraige-preparation'), 'utf8') === saved.owner)
          await rm(stage, { recursive: true, force: true, maxRetries: 3 })
      } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    return { id, action, code }
  }

  async record({ id, action }, code, stage) {
    const record = { id, action, code }
    if (stage) {
      record.stage = basename(stage)
      record.owner = randomUUID()
      await writeFile(join(stage, '.ivoraige-preparation'), record.owner, { flag: 'wx' })
    }
    await writeFileAtomic(this.path, JSON.stringify(record), { mode: 0o600 })
  }

  clear() { return rm(this.path, { force: true }) }
}
