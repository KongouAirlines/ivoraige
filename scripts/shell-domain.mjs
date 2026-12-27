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
