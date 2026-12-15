import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

const bootstrap = resolve(import.meta.dirname, '..')
let root = bootstrap
const exec = promisify(execFile)
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const version = 'HostControl@1'
const phases = new Set(['starting', 'ready', 'draining', 'stopping', 'failed'])

// Each helper handles a single native request, then exits. A missing channel
// must not load npm modules or create update storage in the icon-only path.
async function managedAction(action, dataDir, desktop, generation) {
  const configured = existsSync(join(bootstrap, 'desktop-channel.json'))
  const update = action.startsWith('update-')
  if (!configured && (update || action === 'boot')) return 'unavailable'
  if (configured) {
    const { openUpdates } = await import('../src/shell-updates.mjs')
    const variant = desktop && await localFile(desktop) ? 'desktop'
      : await localFile(join(bootstrap, 'dist/web/index.html')) ? 'web' : 'core'
    const channel = await openUpdates({ base: bootstrap, dataDir, variant }).catch(() => null)
    if (!channel) {
      if (update || action === 'active' || action === 'boot') return 'unavailable'
      // A broken feed must not prevent the base install from controlling its owner.
      return trayAction({ action, dataDir, desktop, generation })
    }
    root = channel.location()
    if (action === 'active') return root === bootstrap ? 'base' : (await channel.run('status')).variant
    if (action === 'boot') {
      const status = await channel.run('boot', { canActivate: async () =>
        await trayAction({ action: 'summary', dataDir }) === 'absent' })
      return channel.location() === bootstrap ? 'base' : status.variant
    }
    if (update) {
      const status = await channel.run(action.slice(7))
      return [status.busy ? 'busy' : status.error ? 'failed' : status.phase,
        status.version ?? '-', +status.download, +status.nextStart, +status.remind, +status.windows].join(' ')
    }
    process.env.IVORAIGE_CHANNEL_ROOT = bootstrap
    process.env.IVORAIGE_CHANNEL_VARIANT = variant
    if (root !== bootstrap) {
      process.env.IVORAIGE_APP_ROOT = root
      desktop = join(root, 'dist/native/ivoraige-desktop.exe')
    }
  }
  return trayAction({ action, dataDir, desktop, generation })
}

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
    if (reply?.interfaceVersion !== version || !state || typeof state.generation !== 'string' ||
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
      if (action !== 'summary') {
        if (app.generation !== generation) return 'changed'
        await app.client.request('shellMcp', { enabled: action === 'mcp-on' })
      }
      const state = app.client.attached.state.state
      if (!phases.has(state)) return 'unknown'
      if (state !== 'ready') return state + ' ' + app.generation
      const summary = await app.client.request('shellStatus')
      if (summary.generation !== app.generation) return 'changed'
      const mcp = summary.mcp
      const flag = !mcp?.available || mcp.busy ? -1 : Number(mcp.enabled === true)
      const count = n => Number.isSafeInteger(n) && n >= 0 ? n : -1
      return ['ready', app.generation, flag, count(summary.running), count(summary.queued)].join(' ')
    } catch (error) {
      const reason = error.details?.reason
      if (reason === 'owner-absent') return 'absent'
      if (reason === 'temporary-owner') return 'temporary'
      if (reason === 'stale-generation') return 'changed'
      if (app && action === 'summary') return 'limited ' + app.generation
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
    if (initial.result !== 'absent') return initial.generation ? `${initial.result} ${initial.generation}` : 'unknown'
    const launchFailed = await start(process.execPath, [join(root, 'src/launch.mjs'), '--no-open', '--data-dir', dataDir])
    const until = now() + 12_000
    do {
      await pause(400)
      const state = await isMissing(dataDir) ? { result: 'absent' } : await readState()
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
    try { result = await managedAction(action, dataDir, desktop, generation) } catch {}
  }
  process.stdout.write(`${result}\n`)
}
