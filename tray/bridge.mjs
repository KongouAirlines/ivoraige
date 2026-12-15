import { execFile, spawn } from 'node:child_process'
import { lstat, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..')
const exec = promisify(execFile)
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const version = 'HostControl@1'
const phases = new Set(['starting', 'ready', 'draining', 'stopping', 'failed'])

async function invoke(args) {
  try {
    const result = await exec(process.execPath, [join(root, 'src/cli.mjs'), ...args], {
      windowsHide: true, encoding: 'utf8', timeout: 6000, maxBuffer: 128 * 1024,
    })
    return JSON.parse(result.stdout)
  } catch (error) {
    if (!error.killed && typeof error.code === 'number') {
      try { return JSON.parse(error.stdout) } catch {}
    }
    return null
  }
}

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

async function missingDirectory(path) {
  try { await lstat(path); return false }
  catch (error) { return error.code === 'ENOENT' }
}

// Small private pipe protocol. Never return raw paths, errors or credentials to the tray.
async function resident(dataDir) {
  const { attachHost } = await import('../src/host-bootstrap.mjs')
  return attachHost({ store: join(dataDir, 'store.sqlite') })
}

export async function trayAction({ action, dataDir, desktop = '', generation = '' }, {
  call = invoke, attach = resident, start = startProcess, isFile = localFile, isMissing = missingDirectory,
  pause = sleep, now = Date.now,
} = {}) {
  const host = (action, ...args) => call(['host', action, ...args, '--store', join(dataDir, 'store.sqlite'), '--json'])
  const readState = async () => {
    const reply = await host('state')
    if (reply?.error?.details?.reason === 'owner-absent') return { result: 'absent' }
    const state = reply?.state
    if (reply?.error?.details?.reason === 'temporary-owner' || state?.lifetime === 'ephemeral') return { result: 'temporary' }
    if (reply?.interfaceVersion !== version || state?.lifetime !== 'resident' || typeof state.generation !== 'string' ||
        !uuid.test(state.generation) || !phases.has(state.state)) return { result: 'unknown' }
    return { result: state.state, generation: state.generation }
  }

  if (action === 'web' || action === 'web-settings') {
    if (!await isFile(join(root, 'dist/web/index.html'))) return 'no-web'
    await start(process.execPath, [join(root, 'src/launch.mjs'), '--' + action, '--data-dir', dataDir])
    return 'opening-web'
  }
  if (['summary', 'mcp-on', 'mcp-off'].includes(action)) {
    if (await isMissing(dataDir)) return 'absent'
    let app
    try {
      app = await attach(dataDir)
      if (!uuid.test(app.generation)) return 'unknown'
      const { state, ownerProcess } = app.client.attached
      if (state?.lifetime === 'ephemeral') return 'temporary'
      if (state?.lifetime !== 'resident' || !phases.has(state.state) || state.generation !== app.generation) return 'unknown'
      if (state.state !== 'ready') return state.state + ' ' + app.generation
      if (action !== 'summary') {
        if (app.generation !== generation) return 'changed'
        try { await app.client.request('shellMcp', { enabled: action === 'mcp-on' }) }
        catch (error) {
          if (error.details?.reason === 'stale-generation') return 'changed'
          // Never replay a toggle. Read back the actual state after an uncertain result.
        }
      }
      const summary = await app.client.request('shellStatus')
      if (summary.generation !== app.generation) return 'changed'
      const mcp = summary.mcp
      const flag = mcp?.available === false ? -2 : mcp?.busy === true ? -3 :
        mcp?.available === true && mcp.busy === false && typeof mcp.enabled === 'boolean' ? Number(mcp.enabled) : -1
      const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff ? n : -1
      const pid = count(ownerProcess?.pid)
      const mismatch = action !== 'summary' && flag !== Number(action === 'mcp-on')
      return [mismatch ? 'mcp-failed' : 'ready', app.generation, flag, count(summary.running),
        count(summary.queued), ...(pid > 0 ? [pid] : [])].join(' ')
    } catch (error) {
      const reason = error.details?.reason
      if (reason === 'owner-absent') return 'absent'
      if (reason === 'temporary-owner') return 'temporary'
      if (reason === 'stale-generation') return 'changed'
      if (app && uuid.test(app.generation) && action === 'summary') return 'limited ' + app.generation
      return 'unknown'
    } finally { await app?.dispose() }
  }
  if (action === 'status') {
    // The CLI requires an existing store parent; the tray must also work before
    // the first Owner creates that directory. A missing directory is not used
    // as proof that a previous Owner released its registration.
    if (await isMissing(dataDir)) return 'absent'
    const { result, generation } = await readState()
    return generation ? `${result} ${generation}` : result
  }
  if (action === 'start') {
    const initial = await isMissing(dataDir) ? { result: 'absent' } : await readState()
    if (initial.result === 'temporary') return 'temporary'
    if (initial.result !== 'absent') return initial.generation ? `${initial.result} ${initial.generation}` : 'unknown'
    const launchFailed = await start(process.execPath, [join(root, 'src/launch.mjs'), '--no-open', '--data-dir', dataDir])
    const until = now() + 12_000
    do {
      await pause(400)
      const state = await isMissing(dataDir) ? { result: 'absent' } : await readState()
      if (state.result === 'temporary') return 'temporary'
      if (state.result === 'ready') return `ready ${state.generation}`
      if (launchFailed?.() || state.result === 'failed') return 'start-failed'
      if (state.result === 'unknown') return 'unknown'
    } while (now() < until)
    return 'pending-start'
  }
  if (action === 'workbench' || action === 'settings') {
    if (!desktop || !await isFile(desktop)) return 'no-desktop'
    if (!await isFile(join(root, 'dist/web/index.html'))) return 'no-web'
    await start(process.execPath, [join(root, 'scripts/desktop.mjs'), '--binary', desktop,
      ...(action === 'settings' ? ['--settings'] : []), '--data-dir', dataDir])
    // Spawn acknowledged by the launcher, not evidence of a visible window.
    return 'opening'
  }
  if (action !== 'stop' || !uuid.test(generation)) return 'unknown'
  const accepted = await host('exit', '--expected-generation', generation, '--budget-ms', '15000')
  if (accepted?.error?.details?.reason === 'stale-generation') return 'changed'
  if (accepted?.interfaceVersion !== version || accepted.accepted !== true ||
      accepted.generation !== generation || typeof accepted.operationId !== 'string' ||
      !uuid.test(accepted.operationId)) return 'unknown'
  const until = now() + 18_000
  do {
    // Check the already-accepted operation through this same generation; never
    // send another exit as part of observing its result.
    const reply = await host('operation', accepted.operationId, '--expected-generation', generation)
    if (reply?.error?.details?.reason === 'stale-generation') return 'changed'
    if (reply?.interfaceVersion === version && reply.operation?.generation === generation &&
        reply.operation?.operationId === accepted.operationId && reply.operation?.status === 'blocked') return 'blocked'
    const state = await readState()
    // Registration absent after this generation accepted exit. Not proof of OS process termination.
    if (state.result === 'absent') return 'released'
    if (state.generation && state.generation !== generation) return 'changed'
    await pause(500)
  } while (now() < until)
  return 'pending-stop'
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, dataDir, desktop, generation, ...extra] = process.argv.slice(2)
  let result = 'unknown'
  if (dataDir && !extra.length) {
    try { result = await trayAction({ action, dataDir, desktop, generation }) } catch {}
  }
  process.stdout.write(`${result}\n`)
}
