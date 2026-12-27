// SPDX-License-Identifier: MIT
import { isAbsolute, join, resolve } from 'node:path'
import { defaultDataDirectory } from './data-directory.mjs'
import { installedWindowsApp, windowsEntry, windowsUpdateRoot } from './windows-installation.mjs'
import { readFile } from 'node:fs/promises'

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

// The helper may become the resident owner. The GUI and tray can return once
// Windows accepts the browser request, without waiting for the owner to exit.
export async function startWindowsWeb({ dataDir, settingsOnly }) {
  const { startWithFeedback } = await import('../scripts/shell-domain.mjs')
  const app = resolve(import.meta.dirname, '..')
  await startWithFeedback(process.execPath, [join(app, 'src/web-launch.mjs'),
    settingsOnly ? '--web-settings' : '--web', dataDir], { cwd: app, env: process.env, browser: true })
  return 0
}

// One small hint keeps the normal startup path free of SQLite and update checks.
// It grants no authority to launch a binary or choose its location.
async function scheduledUpdate(installation, dataDir) {
  const hint = await readFile(join(windowsUpdateRoot(installation), 'tray.hint'), 'utf8')
  if (hint.slice(4, 41) !== installation.revision + '1') return false
  const { openWindowsUpdates } = await import('./windows-updates.mjs')
  const channel = await openWindowsUpdates({ installation, dataDir })
  return (await channel.run('boot')).handedOff
}

export async function runWindowsLauncher(args, {
  installed = installedWindowsApp,
  boot = scheduledUpdate,
  desktop = async args => (await import('../scripts/desktop.mjs')).runDesktop(args, { detached: true }),
  tray = async args => (await import('../scripts/tray.mjs')).runTray(args, { waitForIcon: true }),
  web = startWindowsWeb,
  preference = process.env.IVORAIGE_STARTUP_VIEW,
  minimized = process.env.IVORAIGE_START_MINIMIZED === '1',
  stderr = process.stderr,
} = {}) {
  const { view, dataDir, login, settings } = options(args)
  const installation = await installed()
  if (!installation) throw new Error('Use the launcher in the ivoraige installation directory.')
  const { entries } = installation
  // A stale sign-in item must never open a different interface after maintenance.
  if (login && !view && !entries.tray) return 0
  const preferred = entries.tray && ['web', 'desktop'].includes(preference) && entries[preference] ? preference : null
  const selected = view ?? preferred ?? (login ? 'tray' : entries.desktop ? 'desktop' : entries.web ? 'web' : 'tray')
  if (!view && !entries.tray && selected === 'tray')
    throw new Error('No graphical entry selected. Use ivoraige-cli.exe or add one in installation maintenance.')
  windowsEntry(installation, selected)
  const domain = ['--data-dir', dataDir]
  if (selected === 'tray') {
    if (settings) throw new Error('Select a workbench to open settings.')
    return tray(domain)
  }
  // Setup reopens the ordinary shortcut. Never lose an explicit view,
  // settings request or data directory by replacing it with that shortcut.
  if (args.length === 0 && installation.scope === 'user') {
    try { if (await boot(installation, dataDir)) return 0 }
    catch { /* A missing or broken schedule must not stop the requested launch. */ }
  }
  if (entries.tray) {
    try {
      if (await tray(domain)) throw new Error('Check or repair the tray in installation maintenance.')
    } catch (error) {
      stderr.write('Could not start the optional tray. ' + error.message + '\n')
    }
  }
  if (selected === 'desktop') {
    if (settings) return desktop(['--settings', ...domain])
    return desktop(!view && minimized && entries.tray ? ['--minimized', ...domain] : domain)
  }
  return web({ dataDir, shell: true, settingsOnly: settings })
}

if (import.meta.main) {
  try { process.exitCode = await runWindowsLauncher(process.argv.slice(2)) }
  catch (error) {
    process.stderr.write(error.message + '\n')
    const failures = { 'webview-missing': 10, 'host-permissions': 11, 'window-timeout': 12,
      'window-cancelled': 13, 'browser-failed': 14 }
    process.exitCode = failures[error.details?.reason] ?? 1
  }
}
