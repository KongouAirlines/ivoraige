import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { shellDomain, shellExecutable } from './shell-domain.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const manifest = resolve(appRoot, 'desktop/Cargo.toml')

export async function runDesktop(args, { source = false, stdout = process.stdout, signal } = {}) {
  const usage = source ? 'Usage: node scripts/desktop.mjs [--binary <desktop.exe>] [--settings] [--data-dir <directory>]'
    : 'Usage: ivoraige desktop --binary <desktop.exe> [--settings] [--data-dir <directory>] (Windows x64)'
  if (args.length === 1 && args[0] === '--help') { stdout.write(usage + '\n'); return 0 }
  const options = Object.create(null)
  for (let index = 0; index < args.length;) {
    const name = args[index++]
    if ((name === '--settings' || name === '--minimized') && !options[name]) {
      options[name] = true
      continue
    }
    const value = args[index++]
    if (!['--binary', '--data-dir'].includes(name) || name in options) throw new Error(usage)
    if (!value || value.startsWith('--')) throw new Error(name === '--binary'
      ? '--binary requires the path to the matching ivoraige desktop executable.' : usage)
    options[name] = value
  }

  const useBinary = !source || options['--binary'] !== undefined
  const command = source ? (useBinary ? resolve(options['--binary']) : 'cargo') : await shellExecutable(options['--binary'])
  if (!source && (!existsSync(resolve(appRoot, 'dist/web/index.html')) || !existsSync(resolve(appRoot, 'dist/web/app.js'))))
    throw new Error('Install the matching Web workbench before starting the desktop.')
  const { dataDir, key } = await shellDomain(options['--data-dir'])
  // The native entry recognizes --settings only as the first argument.
  const nativeArgs = [...(options['--settings'] ? ['--settings'] : []), '--data-dir', dataDir]
  signal?.throwIfAborted()
  const env = { ...process.env, IVORAIGE_APP_ROOT: appRoot, IVORAIGE_DESKTOP_KEY: key,
    IVORAIGE_DESKTOP_NODE: process.execPath, IVORAIGE_DESKTOP_APP_ROOT: appRoot }
  if (options['--minimized'] && !options['--settings']) env.IVORAIGE_DESKTOP_MINIMIZED = '1'
  else delete env.IVORAIGE_DESKTOP_MINIMIZED
  const result = spawnSync(command, useBinary ? nativeArgs : ['run', '--locked', '--manifest-path', manifest, '--', ...nativeArgs], {
    stdio: 'inherit',
    env,
  })
  if (result.error) console.error(!useBinary && result.error.code === 'ENOENT'
    ? 'The desktop source launcher requires Cargo on PATH.' : result.error.message)
  return result.status ?? 1
}

if (import.meta.main) {
  try { process.exitCode = await runDesktop(process.argv.slice(2), { source: existsSync(manifest) }) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
