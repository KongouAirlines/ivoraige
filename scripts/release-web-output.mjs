import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'

export const kitFiles = ['ui/tokens.css', 'ui/controls.css', 'ui/symbols.svg',
  'brand/ivoraige-mark-day.svg', 'brand/ivoraige-mark-night.svg',
  'brand/ivoraige-lockup-day.svg', 'brand/ivoraige-lockup-night.svg']
export const designImages = ['paper-day.jpg', 'paper-night.jpg', 'flowers.png']

// Keep the release set independent of leftovers in a previous dist/web build.
export async function webAssetFiles(root) {
  const source = join(root, 'web/assets')
  const files = await readdir(source, { recursive: true, withFileTypes: true })
  return [
    ...kitFiles.map(name => name.split('/')[1]), ...designImages,
    ...files.filter(entry => entry.isFile()).map(entry =>
      relative(source, join(entry.parentPath, entry.name)).replaceAll('\\', '/')),
  ].sort()
}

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
