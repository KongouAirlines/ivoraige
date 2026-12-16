import { KernelError } from './errors.mjs'
import { shellKey } from './host-notification.mjs'
import { windowsNative } from './windows-native.mjs'

// Scalar preference IDs shared with the Windows tray menu.
const fields = { web: 12, tray: 13, autoHost: 14, login: 15, hide: 16, minimize: 17,
  desktopOnly: 18, desktop: 19, startMinimized: 20 }
const switches = ['login', 'autoHost', 'hide', 'minimize', 'desktopOnly', 'startMinimized']

export function preferenceCommand(body) {
  if (body && typeof body === 'object' && Object.keys(body).length === 1) {
    const [field] = Object.keys(body)
    if (field === 'startup' && ['desktop', 'web', 'tray'].includes(body.startup)) return [body.startup, '1']
    if (switches.includes(field) && typeof body[field] === 'boolean') return [field, body[field] ? '1' : '0']
  }
  throw new KernelError('INVALID_ARGUMENT', 'Invalid desktop preference')
}

export async function desktopPreferences(dataDir, command) {
  if (process.platform !== 'win32') return null
  try {
    const bits = await windowsNative().trayPreferences(shellKey(dataDir),
      command ? fields[command[0]] : 0, command?.[1] === '1')
    if (!bits) return null
    return { desktop: !!(bits & 2), web: !!(bits & 4), startup: bits & 8 ? 'tray' : bits & 16 ? 'web' : 'desktop',
      autoHost: !!(bits & 32), login: !!(bits & 64), hide: !!(bits & 128),
      minimize: !!(bits & 256), desktopOnly: !!(bits & 512), startMinimized: !!(bits & 1024) }
  } catch {
    throw new KernelError('CONFLICT', 'Desktop preferences unavailable')
  }
}
