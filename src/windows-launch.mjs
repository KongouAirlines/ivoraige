// SPDX-License-Identifier: MIT
import { isAbsolute } from 'node:path'
import { defaultDataDirectory } from './data-directory.mjs'
import { installedWindowsApp, windowsEntry } from './windows-installation.mjs'

const usage = 'ivoraige.exe [--desktop | --web | --tray-only] [--settings] [--data-dir DIRECTORY]'

function options(args) {
  let view, dataDir, login = false, settings = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (!view && ['--desktop', '--web', '--tray-only'].includes(arg)) {
      view = arg === '--tray-only' ? 'tray' : arg.slice(2)
    } else if (arg === '--data-dir' && !dataDir && args[index + 1] && isAbsolute(args[index + 1])) {
      dataDir = args[++index]
    } else if (arg === '--settings' && !settings) settings = true
    else if (arg === '--login' && !login) login = true
    else throw new Error(usage)
  }
  if ((login || view === 'tray') && settings) throw new Error(usage)
  return { view, dataDir: dataDir ?? defaultDataDirectory(), login, settings }
}

// Keep all entry points lazy. An icon or desktop launch never loads the host here.
async function startWeb(options) {
  const { launch, waitForWeb } = await import('./web-launch.mjs')
  const running = await launch(options)
  if (running.openFailed) {
    await running.close()
    return 4
  }
  return waitForWeb(running)
}

export async function runWindowsLauncher(args, {
  installed = installedWindowsApp,
  desktop = async args => (await import('../scripts/desktop.mjs')).runDesktop(args, { detached: true }),
  tray = async args => (await import('../scripts/tray.mjs')).runTray(args),
  web = startWeb,
  stderr = process.stderr,
} = {}) {
  const { view, dataDir, login, settings } = options(args)
  const installation = await installed()
  if (!installation) throw new Error('Use the launcher in the ivoraige installation directory.')
  const { entries } = installation
  // A stale sign-in item must never open a different interface after maintenance.
  if (login && !view && !entries.tray) return 0
  const selected = view ?? (login ? 'tray' : entries.desktop ? 'desktop' : entries.web ? 'web' : 'tray')
  if (!view && !entries.tray && selected === 'tray')
    throw new Error('No graphical entry selected. Use ivoraige-cli.exe or add one in installation maintenance.')
  windowsEntry(installation, selected)
  const domain = ['--data-dir', dataDir]
  if (selected === 'tray') {
    if (settings) throw new Error('Select a workbench to open settings.')
    return tray(domain)
  }
  if (entries.tray) {
    try {
      if (await tray(domain)) throw new Error('Check or repair the tray in installation maintenance.')
    } catch (error) {
      stderr.write('Could not start the optional tray. ' + error.message + '\n')
    }
  }
  if (selected === 'desktop') return desktop(settings ? ['--settings', ...domain] : domain)
  return web({ dataDir, shell: true, settingsOnly: settings })
}

if (import.meta.main) {
  try { process.exitCode = await runWindowsLauncher(process.argv.slice(2)) }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
}
