import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { webDirectory } from '../src/web-assets.mjs'
import { installedWindowsApp, windowsEntry } from '../src/windows-installation.mjs'
import { shellDomain, shellExecutable, startWithFeedback } from './shell-domain.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const manifest = resolve(appRoot, 'desktop/Cargo.toml')

export async function runDesktop(args, { source = false, stdout = process.stdout, signal, detached = false } = {}) {
  const installed = await installedWindowsApp(appRoot)
  const usage = source ? 'Usage: node scripts/desktop.mjs [--binary <desktop.exe>] [--settings] [--data-dir <directory>]'
    : installed ? 'Usage: ivoraige desktop [--settings] [--data-dir <directory>] (Windows x64)'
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

  const binary = windowsEntry(installed, 'desktop', options['--binary'])
  const useBinary = !source || binary !== undefined
  const command = source && !installed ? (useBinary ? resolve(binary) : 'cargo')
    : await shellExecutable(binary, '--binary', !!installed)
  if ((!source || installed) && !await webDirectory(appRoot)) {
    if (installed) throw Object.assign(new Error('Repair the shared desktop pages in installation maintenance.'),
      { code: 'COMPONENT_MISSING' })
    throw new Error('Install the matching Web workbench before starting the desktop.')
  }
  const { dataDir, key } = await shellDomain(options['--data-dir'])
  // The native entry recognizes --settings only as the first argument.
  const nativeArgs = [...(options['--settings'] ? ['--settings'] : []), '--data-dir', dataDir]
  signal?.throwIfAborted()
  const env = { ...process.env, IVORAIGE_APP_ROOT: appRoot, IVORAIGE_DESKTOP_KEY: key,
    IVORAIGE_DESKTOP_NODE: process.execPath, IVORAIGE_DESKTOP_APP_ROOT: appRoot }
  if (options['--minimized'] && !options['--settings']) env.IVORAIGE_DESKTOP_MINIMIZED = '1'
  else delete env.IVORAIGE_DESKTOP_MINIMIZED
  if (detached && installed) {
    env.IVORAIGE_DESKTOP_FEEDBACK = '1'
    await startWithFeedback(command, nativeArgs, { cwd: appRoot, env })
    return 0
  }
  delete env.IVORAIGE_DESKTOP_FEEDBACK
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
