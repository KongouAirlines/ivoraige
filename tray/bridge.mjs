import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { isHostUuid, setHostMcp, stopHostGeneration } from '../src/host-shell.mjs'

const root = resolve(import.meta.dirname, '..')
const phases = new Set(['starting', 'ready', 'draining', 'stopping', 'failed'])
const observeLocal = async options => (await import('../src/host-client.mjs')).observeHost(options)

function startProcess(file, args) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(file, args, { cwd: root, detached: true, windowsHide: true, stdio: 'ignore' })
    let failed = false
    child.once('error', reject)
    child.once('exit', (code, signal) => { failed = code !== 0 || signal !== null })
    child.once('spawn', () => { child.unref(); resolveResult(() => failed) })
  })
}

async function localFile(path) {
  try { return (await stat(path)).isFile() } catch { return false }
}

// The bridge is an action client. It never starts another CLI to poll state.
export async function trayAction({ action, dataDir, desktop = '', generation = '' }, {
  observe = observeLocal, stop, start = startProcess, isFile = localFile, attach, summary,
  pause = sleep, now = Date.now,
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
    if (recovering ? initial !== 'unknown' : initial !== 'absent' && initial !== 'temporary') return initial
    const launchFailed = await start(process.execPath, [join(root, 'src/launch.mjs'), '--no-open', '--data-dir', dataDir])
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
    if (!await isFile(join(root, 'dist/web/index.html')) || !await isFile(join(root, 'dist/web/app.js'))) return 'no-web'
    await start(process.execPath, [join(root, 'src/launch.mjs'), '--' + action, '--data-dir', dataDir])
    return 'opening-web'
  }
  if (action === 'workbench' || action === 'workbench-minimized' || action === 'settings') {
    if (!desktop || !await isFile(desktop)) return 'no-desktop'
    await start(process.execPath, [join(root, 'scripts/desktop.mjs'), '--binary', desktop,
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, dataDir, desktop, generation, ...extra] = process.argv.slice(2)
  let result = 'unknown'
  if (dataDir && !extra.length) {
    try { result = await trayAction({ action, dataDir, desktop, generation }) } catch {}
  }
  process.stdout.write(`${result}\n`)
}
