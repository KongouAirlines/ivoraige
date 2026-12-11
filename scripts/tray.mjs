import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { defaultDataDirectory } from '../src/data-directory.mjs'

const root = resolve(import.meta.dirname, '..')
const usage = 'Usage: node scripts/tray.mjs [--binary <tray.exe>] [--data-dir <directory>] [--desktop-binary <desktop.exe>] [--smoke]'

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

async function executable(path, label) {
  if (!/\.exe$/i.test(path) || !(await stat(path).catch(() => null))?.isFile())
    throw new Error(`${label} executable not found. Build it separately and pass its .exe path.`)
  return realpath(path)
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return 0 }
  if (process.platform !== 'win32') throw new Error('The independent tray is currently a Windows-only component.')
  const options = Object.create(null)
  for (let index = 0; index < args.length; ) {
    const name = args[index++]
    if (name === '--smoke' && !options[name]) { options[name] = true; continue }
    const value = args[index++]
    if (!['--binary', '--data-dir', '--desktop-binary'].includes(name) || name in options ||
        !value || value.startsWith('--')) throw new Error(usage)
    options[name] = value
  }
  if (options['--smoke'] && !options['--data-dir']) throw new Error('--smoke requires an explicit isolated --data-dir.')
  const binary = await executable(resolve(options['--binary'] ?? join(root, 'dist/tray/ivoraige-tray.exe')), 'Tray')
  const dataDir = await canonicalDirectory(resolve(options['--data-dir'] ?? defaultDataDirectory()))
  const desktop = options['--desktop-binary'] ? await executable(resolve(options['--desktop-binary']), 'Desktop') : ''
  const domain = createHash('sha256').update(userInfo().username).update('\0').update(dataDir.toLowerCase()).digest('hex')
  const nativeArgs = [process.execPath, join(root, 'tray/bridge.mjs'), dataDir, desktop, domain,
    options['--smoke'] ? 'smoke' : 'run']
  if (options['--smoke']) {
    const result = spawnSync(binary, nativeArgs, { cwd: root, stdio: 'inherit', windowsHide: true })
    if (result.error) throw result.error
    return result.status ?? 1
  }
  await new Promise((ready, reject) => {
    const child = spawn(binary, nativeArgs, { cwd: root, stdio: 'ignore', windowsHide: true, detached: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); ready() })
  })
  return 0
}

try { process.exitCode = await main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
