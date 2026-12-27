import { realpath, stat } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { KernelError } from '../src/errors.mjs'
import { existsSync } from 'node:fs'
import { canonicalDirectory, defaultDataDirectory } from '../src/data-directory.mjs'
import { hostNativeFiles } from '../src/host-artifacts.mjs'
import { shellKey } from '../src/host-notification.mjs'

// Only the standalone source launch lacks the addon. Read metadata once
// from the selected tray EXE, before creating its mutex or refresh event.
function standaloneFlags(binary, dataDir) {
  const [addon] = hostNativeFiles()
  if (!addon || existsSync(new URL('../' + addon, import.meta.url))) return
  const { status, stdout } = spawnSync(binary, ['--probe-case', dataDir], {
    windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, maxBuffer: 32768,
  })
  if (status !== 0 || !stdout?.endsWith('\n'))
    throw new Error('Cannot read directory case rules. Use a matching Windows tray and launcher.')
  return stdout.slice(0, -1)
}

// Only a session hint. Owner authentication still happens over the local transport.
export async function shellDomain(directory = defaultDataDirectory(), expectedKey, trayBinary) {
  if (typeof directory !== 'string' || !directory) throw new Error('Select a data directory.')
  const dataDir = await canonicalDirectory(directory)
  const key = shellKey(dataDir, trayBinary && standaloneFlags(trayBinary, dataDir))
  if (expectedKey !== undefined && key !== expectedKey)
    throw new Error('The selected data directory changed. Open a new window.')
  return { dataDir, key }
}

// This acknowledges process creation only. The shell reports UI readiness separately.
export function startDetached(binary, args, cwd, env) {
  return new Promise((ready, reject) => {
    const child = spawn(binary, args, { cwd, env, stdio: 'ignore', windowsHide: true, detached: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); ready() })
  })
}

// A detached owner can outlive its caller. Only this short private pipe is
// kept until the actual window or browser handoff acknowledges the request.
const presentationErrors = {
  'tray-failed': 'The tray did not confirm its icon. Check or repair the tray installation.',
  'webview-missing': 'Microsoft Edge WebView2 Runtime is unavailable. Repair the desktop installation.',
  'host-permissions': 'Cannot open the private host directory. Check its Windows permissions.',
  'window-failed': 'The desktop did not open. Check the host, WebView2 and the installation.',
  'window-cancelled': 'The existing window was kept open.',
  'window-timeout': 'The desktop has not confirmed that it opened. Check the current window before retrying.',
  'browser-failed': 'The browser did not accept the request. Check the default browser and try again.',
  'repair-web': 'Repair the installed Web pages before trying again.',
}

export function startWithFeedback(binary, args, { cwd, env, browser = false, tray = false, timeout = 32_000 } = {}) {
  const expected = tray ? 'tray-ready' : browser ? 'opening-web' : 'window-ready'
  const failed = tray ? 'tray-failed' : browser ? 'browser-failed' : 'window-failed'
  return new Promise((resolveResult, reject) => {
    const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: true })
    let done = false, reply = ''
    const finish = status => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdout?.destroy()
      child.unref()
      if (status === expected) return resolveResult(status)
      const reason = Object.hasOwn(presentationErrors, status) ? status : failed
      reject(new KernelError('PRECONDITION_FAILED', presentationErrors[reason], { reason }))
    }
    const timer = setTimeout(() => finish(browser || tray ? failed : 'window-timeout'), timeout)
    child.once('error', () => finish(failed))
    child.once('close', () => finish(failed))
    child.stdout?.once('error', () => finish(failed))
    child.stdout?.once('end', () => finish(failed))
    child.stdout?.on('data', chunk => {
      reply += chunk.toString()
      if (reply.length > 64) return finish(failed)
      if (reply.includes('\n')) finish(reply.replace(/\r?\n$/, ''))
    })
  })
}

export async function shellExecutable(path, flag = '--binary', installed = false) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('These optional executables require Windows x64.')
  if (!path) throw new Error(`${flag} requires the path to the matching optional executable.`)
  const target = await realpath(resolve(path)).catch(() => null)
  const file = target && await stat(target).catch(() => null)
  if (installed && (!file?.isFile() || !file.size || relative(target, path) !== ''))
    throw new KernelError('COMPONENT_MISSING', 'Repair the installed executable before starting it.',
      { reason: 'entry-file-missing' })
  if (!target || !/\.exe$/i.test(target) || !file?.isFile())
    throw new Error(`${flag} must point to an existing .exe file.`)
  return target
}
