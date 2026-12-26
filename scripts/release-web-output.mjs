import { lstat, realpath, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'

// Only clear this checkout's generated Web output, never sibling outputs or
// paths redirected through a junction/symlink to another location.
export async function clearReleaseWeb(root) {
  const checkout = await realpath(root)
  const dist = join(checkout, 'dist'), web = join(dist, 'web')
  for (const directory of [dist, web]) {
    const entry = await lstat(directory).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!entry) return
    if (!entry.isDirectory() || entry.isSymbolicLink() ||
        relative(checkout, await realpath(directory)) !== relative(checkout, directory))
      throw new Error('Refusing to clear redirected or non-directory generated output: ' + directory)
  }
  await rm(web, { recursive: true, force: true })
}
