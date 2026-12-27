import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { nonemptyFile, webDirectory } from '../src/web-assets.mjs'
import { isHostUuid, setHostMcp, stopHostGeneration } from '../src/host-shell.mjs'

const root = resolve(import.meta.dirname, '..')
const runtime = process.execPath
const phases = new Set(['starting', 'ready', 'draining', 'stopping', 'failed'])
const observeLocal = async options => (await import('../src/host-client.mjs')).observeHost(options)
const canRestartLocal = async options => (await import('../src/host-client.mjs')).canRestartWindowsHost(options)

function startProcess(file, args) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(file, args, { cwd: root, detached: true, windowsHide: true, stdio: 'ignore' })
    let failed = false
    child.once('error', reject)
    child.once('exit', (code, signal) => { failed = code !== 0 || signal !== null })
    child.once('spawn', () => { child.unref(); resolveResult(() => failed) })
  })
}

// The bridge is an action client. It never starts another CLI to poll state.
export async function trayAction({ action, dataDir, desktop = '', generation = '' }, {
  observe = observeLocal, stop, start = startProcess, isFile = nonemptyFile, attach, summary,
  pause = sleep, now = Date.now, canRestart = canRestartLocal,
} = {}) {
  const store = join(dataDir, 'store.sqlite')
  async function readState(timeoutMs) {
    const state = await observe({ store, timeoutMs })
    if (state?.status === 'absent' || state?.status === 'temporary') return state.status
    if (!phases.has(state?.status) || !isHostUuid(state.generation)) return 'unknown'
    return state.status + ' ' + state.generation
  }

  if (action === 'status') return readState(5000)
  if (action === 'start' || action === 'recover') {
    // Only an explicit menu command after the tray witnessed this process
    // exit uses recover. Never infer death from an unknown read or a timeout.
    const recovering = action === 'recover'
    if (recovering && !isHostUuid(generation)) return 'unknown'
    const initial = await readState(5000)
    if (recovering) {
      if (initial !== 'unknown') return initial
    } else if (initial === 'unknown') {
      if (!await canRestart({ store })) return initial
    } else if (initial !== 'absent' && initial !== 'temporary') return initial
    const launchFailed = await start(runtime, [join(root, 'src/launch.mjs'), '--no-open', '--data-dir', dataDir])
    const until = now() + 12_000
    while (now() < until) {
      await pause(Math.min(400, until - now()))
      if (now() >= until) break
      const state = await readState(Math.min(2000, until - now()))
      if (state.startsWith('ready ')) return state
      if (state === 'temporary' && launchFailed?.()) return state
      if (launchFailed?.() || state.startsWith('failed ')) return 'start-failed'
      // A just-starting owner can have a pending registration. Never spawn
      // again when a query times out, even if the owner has not published yet.
    }
    return 'pending-start'
  }
  if (action === 'web' || action === 'web-settings') {
    if (!await webDirectory(root, isFile)) return 'no-web'
    await start(runtime, [join(root, 'src/launch.mjs'), '--' + action, '--data-dir', dataDir])
    return 'opening-web'
  }
  if (action === 'workbench' || action === 'workbench-minimized' || action === 'settings') {
    if (!desktop || !await isFile(desktop)) return 'no-desktop'
    if (!await webDirectory(root, isFile)) return 'no-web'
    await start(runtime, [join(root, 'scripts/desktop.mjs'), '--binary', desktop,
      ...(action === 'settings' ? ['--settings'] : action === 'workbench-minimized' ? ['--minimized'] : []), '--data-dir', dataDir])
    // Spawn acknowledged by the launcher, not evidence of a visible window.
    return 'opening'
  }
  if (action === 'mcp-on' || action === 'mcp-off') {
    const current = await setHostMcp({ store, expectedGeneration: generation, enabled: action === 'mcp-on' },
      { attach, summary })
    if (current.status !== 'ready') return current.status
    const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff ? n : -1
    return ['ready', generation, Number(current.mcp.enabled), count(current.running),
      count(current.queued), count(current.ownerPid)].join(' ')
  }
  if (action !== 'stop') return 'unknown'
  return stopHostGeneration({ store, expectedGeneration: generation }, stop)
}

// Installed requests use the same detached launch protocol as the GUI. A
// request accepted by CreateProcess is not enough to report a usable desktop.
export async function installedView(action, dataDir, {
  installed = async () => (await import('../src/windows-installation.mjs')).installedWindowsApp(root, { fresh: true }),
  openDesktop = async args => (await import('../scripts/desktop.mjs')).runDesktop(args, { detached: true }),
  openWeb = async options => (await import('../src/windows-launch.mjs')).startWindowsWeb(options),
} = {}) {
  const browser = action === 'web' || action === 'web-settings'
  if (!browser && !['workbench', 'workbench-minimized', 'settings'].includes(action)) return null
  try {
    const current = await installed()
    if (!current) return null
    if (!current.entries.tray || !current.entries[browser ? 'web' : 'desktop']) return 'entry-removed'
    if (browser) {
      return await openWeb({ dataDir, settingsOnly: action === 'web-settings' }) === 0 ? 'opening-web' : 'browser-failed'
    }
    const options = action === 'settings' ? ['--settings'] : action === 'workbench-minimized' ? ['--minimized'] : []
    return await openDesktop([...options, '--data-dir', dataDir]) === 0 ? 'window-ready' : 'window-failed'
  } catch (error) {
    const reason = error.details?.reason
    if (['window-cancelled', 'window-timeout', 'host-permissions', 'webview-missing', 'repair-web'].includes(reason))
      return reason
    if (['entry-not-selected', 'installation-changed'].includes(reason)) return 'entry-removed'
    if (error.code === 'COMPONENT_MISSING') return browser ? 'repair-web' : 'repair-desktop'
    return browser ? 'browser-failed' : 'window-failed'
  }
}

// Only an explicit update request needs the installed copy's update queue.
async function managedAction(action, dataDir, desktop, generation) {
  if (!action.startsWith('update-')) {
    const view = await installedView(action, dataDir)
    return view ?? trayAction({ action, dataDir, desktop, generation })
  }
  if (!process.env.IVORAIGE_INSTALL_ROOT) return 'unavailable'
  const { installedWindowsApp } = await import('../src/windows-installation.mjs')
  const installation = await installedWindowsApp(root, { fresh: true })
  if (!installation?.entries.tray) return 'unavailable'
  const { openWindowsUpdates } = await import('../src/windows-updates.mjs')
  const channel = await openWindowsUpdates({ installation, dataDir })
  const command = action.slice(7)
  if (!['status', 'tick', ...channel.commands].includes(command)) return 'unavailable'
  return updateReply(await channel.run(command))
}

export function updateReply(status) {
  return [status.busy ? 'busy' : status.error ? 'failed' : status.handedOff ? 'opening' : status.phase,
    status.version ?? '-', +status.download, +status.nextStart, +status.remind, +status.windows].join(' ')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, dataDir, desktop, generation, ...extra] = process.argv.slice(2)
  let result = 'unknown'
  if (dataDir && !extra.length) {
    try { result = await managedAction(action, dataDir, desktop, generation) } catch {}
  }
  process.stdout.write(`${result}\n`)
}
