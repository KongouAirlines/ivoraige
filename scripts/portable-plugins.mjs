import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

async function readRegularFile(path) {
  if (!(await lstat(path)).isFile()) throw new Error('Portable plugin entry must be a regular file: ' + path)
  return readFile(path)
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
  // Keep upstream files untouched. A tool update needs its matching notices.
  const notices = await readRegularFile(join(root, 'scripts/licenses/0.1.0', 'pnpm-' + pkg.version + '.txt'))
  if (!notices.length) throw new Error('Empty private pnpm notices')
  files.set(prefix + '/THIRD_PARTY_NOTICES.txt', notices)
  return files
}

export async function stagePluginTool(appDir) {
  for (const [file, bytes] of await readPluginToolFiles()) {
    const destination = join(appDir, file)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, bytes, { flag: 'wx' })
  }
}
