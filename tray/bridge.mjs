import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..')
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const phases = new Set(['starting', 'ready', 'draining', 'stopping', 'failed'])
const observeLocal = async options => (await import('../src/host-client.mjs')).observeHost(options)
const stopLocal = async options => (await import('../src/host-client.mjs')).exitAndObserve(options)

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
  observe = observeLocal, stop = stopLocal, start = startProcess, isFile = localFile,
  pause = sleep, now = Date.now,
} = {}) {
  const store = join(dataDir, 'store.sqlite')
  async function readState(timeoutMs) {
    const state = await observe({ store, timeoutMs })
    if (state?.status === 'absent' || state?.status === 'temporary') return state.status
    if (!phases.has(state?.status) || typeof state.generation !== 'string' || !uuid.test(state.generation)) return 'unknown'
    return state.status + ' ' + state.generation
  }

  if (action === 'status') return readState(5000)
  if (action === 'start') {
    const initial = await readState(5000)
    // A temporary marker can outlive a crashed command. Only an explicit
    // launch may test the real lock. An unverifiable resident stays unknown.
    if (initial !== 'absent' && initial !== 'temporary') return initial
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
  if (action === 'workbench' || action === 'settings') {
    if (!desktop || !await isFile(desktop)) return 'no-desktop'
    await start(process.execPath, [join(root, 'scripts/desktop.mjs'), '--binary', desktop,
      ...(action === 'settings' ? ['--settings'] : []), '--data-dir', dataDir])
    // Spawn acknowledged by the launcher, not evidence of a visible window.
    return 'opening'
  }
  if (action !== 'stop' || !uuid.test(generation)) return 'unknown'
  try {
    const answer = await stop({ store, expectedGeneration: generation, budgetMs: 15_000 })
    const proof = answer?.exitObservation
    if (answer?.accepted !== true || answer.generation !== generation || !uuid.test(answer.operationId) ||
        proof?.generation !== generation || proof.operationId !== answer.operationId) return 'unknown'
    if (answer.operationStatus === 'blocked') return 'blocked'
    if (proof.observation !== 'stopped' || !proof.processExited || !proof.ownerReleased) return 'pending-stop'
    return proof.cleanupOutcome === 'confirmed' ? 'stopped' : 'stopped-unconfirmed'
  } catch (error) {
    return error.details?.reason === 'stale-generation' ? 'changed' : 'unknown'
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, dataDir, desktop, generation, ...extra] = process.argv.slice(2)
  let result = 'unknown'
  if (dataDir && !extra.length) {
    try { result = await trayAction({ action, dataDir, desktop, generation }) } catch {}
  }
  process.stdout.write(`${result}\n`)
}
