import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { KernelError } from './errors.mjs'

export function defaultDataDirectory() {
  return process.env.IVORAIGE_DATA_DIR ?? join(process.platform === 'win32'
    ? process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    : process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'ivoraige')
}

async function existingDirectory(path) {
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new KernelError('INVALID_ARGUMENT', 'Expected a directory path')
  return canonical
}

export async function canonicalDirectory(path) {
  if (path === undefined) return null
  const absolute = resolve(path)
  try { return await existingDirectory(absolute) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    // A missing leaf must still bind to the real parent. macOS commonly
    // resolves /var to /private/var after a settings directory is created;
    // comparing the unresolved spelling before creation would reject the
    // same composition on the next start. Do not treat dangling links as
    // missing leaves, since their future target could change the binding.
    let entry
    try { entry = await lstat(absolute) }
    catch (cause) { if (cause.code !== 'ENOENT') throw cause }
    // A competing launcher may have created the directory after realpath
    // missed it. Recheck its canonical path and type once, without recursion.
    if (entry?.isDirectory()) return existingDirectory(absolute)
    if (entry) throw new KernelError('INVALID_ARGUMENT',
      entry.isSymbolicLink() ? 'Directory path is a dangling link' : 'Expected a directory path')
    const parent = dirname(absolute)
    if (parent === absolute) throw error
    return join(await canonicalDirectory(parent), basename(absolute))
  }
}
