import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const plugins = ['babeldoc', 'mineru']

async function readRegularFile(path) {
  if (!(await lstat(path)).isFile()) throw new Error('Portable plugin entry must be a regular file: ' + path)
  return readFile(path)
}

export async function readPortablePluginFiles(root) {
  const directory = join(root, 'plugins')
  if (!(await lstat(directory)).isDirectory()) throw new Error('Portable plugins must be a real directory: ' + directory)
  const files = new Map()
  for (const plugin of plugins) {
    const prefix = 'plugins/' + plugin + '/'
    const source = join(directory, plugin)
    if (!(await lstat(source)).isDirectory()) throw new Error('Portable plugin must be a real directory: ' + source)
    const manifest = await readRegularFile(join(source, 'package.json'))
    const { files: members } = JSON.parse(manifest)
    if (!Array.isArray(members)) throw new Error('Portable plugin needs a file allowlist: ' + prefix + 'package.json')
    const seen = new Set(['package.json'])
    files.set(prefix + 'package.json', manifest)
    for (const member of members) {
      // These plugins ship individual flat filenames, with no npm glob expansion.
      if (typeof member !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(member) ||
          /(?:\.|\.py[co])$/i.test(member) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(member))
        throw new Error('Unsafe portable plugin member: ' + prefix + String(member))
      const key = member.toLowerCase()
      if (seen.has(key)) throw new Error('Duplicate portable plugin member: ' + prefix + member)
      seen.add(key)
      files.set(prefix + member, await readRegularFile(join(source, member)))
    }
  }
  return files
}

export async function stagePortablePlugins(root, appDir) {
  for (const [file, bytes] of await readPortablePluginFiles(root)) {
    const destination = join(appDir, file)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, bytes, { flag: 'wx' })
  }
}
