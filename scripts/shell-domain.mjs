import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { canonicalDirectory, defaultDataDirectory } from '../src/data-directory.mjs'
import { shellKey } from '../src/host-notification.mjs'

// Only a session hint. Owner authentication still happens over the local transport.
export async function shellDomain(directory = defaultDataDirectory(), expectedKey) {
  if (typeof directory !== 'string' || !directory) throw new Error('Select a data directory.')
  const dataDir = await canonicalDirectory(directory)
  const key = shellKey(dataDir)
  if (expectedKey !== undefined && key !== expectedKey)
    throw new Error('The selected data directory changed. Open a new window.')
  return { dataDir, key }
}

export async function shellExecutable(path, flag = '--binary') {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('These optional executables require Windows x64.')
  if (!path) throw new Error(`${flag} requires the path to the matching optional executable.`)
  const target = await realpath(resolve(path)).catch(() => null)
  if (!target || !/\.exe$/i.test(target) || !(await stat(target).catch(() => null))?.isFile())
    throw new Error(`${flag} must point to an existing .exe file.`)
  return target
}
