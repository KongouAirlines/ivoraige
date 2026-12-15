import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { KernelError } from './errors.mjs'

export function shellKey(dataDir) {
  const identity = process.platform === 'win32' ? dataDir.toLowerCase() : dataDir
  return createHash('sha256').update(userInfo().username).update('\0').update(identity).digest('hex')
}

const run = promisify(execFile)
const switches = ['login', 'autoHost', 'hide', 'minimize', 'desktopOnly']

export function preferenceCommand(body) {
  if (body && typeof body === 'object' && Object.keys(body).length === 1) {
    const [field] = Object.keys(body)
    if (field === 'startup' && ['desktop', 'web', 'tray'].includes(body.startup)) return [body.startup, '1']
    if (switches.includes(field) && typeof body[field] === 'boolean') return [field, body[field] ? '1' : '0']
  }
  throw new KernelError('INVALID_ARGUMENT', 'Invalid desktop preference')
}

// Only the bundled helper may contact the active tray. No paths or command
// strings from the browser. Absent tray means no preference controls.
export async function desktopPreferences(dataDir, command = ['read', '0']) {
  if (process.platform !== 'win32' || !import.meta.dirname) return null
  const binary = join(import.meta.dirname, '..', 'dist', 'tray', 'ivoraige-tray.exe')
  try {
    const { stdout } = await run(binary, ['--preferences', shellKey(dataDir), ...command],
      { windowsHide: true, timeout: 3500, maxBuffer: 128 })
    const bits = Number(stdout)
    if (!Number.isSafeInteger(bits) || bits > 1023 || bits < 1 || !(bits & 1)) return null
    return { desktop: !!(bits & 2), web: !!(bits & 4), startup: bits & 8 ? 'tray' : bits & 16 ? 'web' : 'desktop',
      autoHost: !!(bits & 32), login: !!(bits & 64), hide: !!(bits & 128),
      minimize: !!(bits & 256), desktopOnly: !!(bits & 512) }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new KernelError('CONFLICT', 'Desktop preferences unavailable')
  }
}
