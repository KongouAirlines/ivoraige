import { shellKey } from '../src/desktop-preferences.mjs'
import { lstat, realpath, stat } from 'node:fs/promises'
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
  const key = shellKey(dataDir)
  return { dataDir, key }
}
