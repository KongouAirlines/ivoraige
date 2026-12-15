import { createHash } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { defaultDataDirectory } from '../src/data-directory.mjs'

async function canonicalDirectory(path) {
  try {
    const canonical = await realpath(path)
    if (!(await stat(canonical)).isDirectory()) throw new Error('--data-dir must be a directory.')
    return canonical
  }
  catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error
    try { await lstat(path); throw new Error('--data-dir cannot be a dangling link.') }
    catch (cause) { if (cause.code !== 'ENOENT') throw cause }
    return join(await canonicalDirectory(dirname(path)), basename(path))
  }
}

export async function shellDomain(directory = defaultDataDirectory()) {
  const dataDir = await canonicalDirectory(resolve(directory))
  const identity = process.platform === 'win32' ? dataDir.toLowerCase() : dataDir
  const key = createHash('sha256').update(userInfo().username).update('\0').update(identity).digest('hex')
  return { dataDir, key }
}
