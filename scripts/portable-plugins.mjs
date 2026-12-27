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

// pnpm is a private build input even when the application stage was installed
// with npm ci --omit=dev. Only the offline add/remove path is supported here.
export async function readPluginToolFiles() {
  const root = join(import.meta.dirname, '..')
  const prefix = 'node_modules/pnpm'
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const pinned = lock.packages[prefix]
  const files = new Map()
  for (const dir of ['node_modules', prefix, prefix + '/bin', prefix + '/dist']) {
    if (!(await lstat(join(root, dir))).isDirectory()) throw new Error('Expected a private pnpm directory: ' + dir)
  }
  for (const name of ['package.json', 'LICENSE', 'bin/pnpm.mjs', 'dist/pnpm.mjs', 'dist/pnpmrc', 'dist/worker.js']) {
    const data = await readRegularFile(join(root, prefix, name))
    if (!data.length) throw new Error('Empty private pnpm file: ' + name)
    files.set(prefix + '/' + name, data)
  }
  const pkg = JSON.parse(files.get(prefix + '/package.json'))
  if (pkg.name !== 'pnpm' || !pinned?.dev || pkg.version !== pinned.version || pkg.license !== 'MIT' ||
      pkg.bin?.pnpm !== 'bin/pnpm.mjs' || pkg.exports?.['.'] !== './package.json')
    throw new Error('Private pnpm does not match the lockfile or the supported CLI layout')
  return files
}

export async function stagePortablePlugins(root, appDir) {
  const files = [...await readPortablePluginFiles(root), ...await readPluginToolFiles()]
  for (const [file, bytes] of files) {
    const destination = join(appDir, file)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, bytes, { flag: 'wx' })
  }
}
