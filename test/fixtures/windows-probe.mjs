import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export const windowsProbe = fileURLToPath(new URL('../../dist/test/windows-probe.exe', import.meta.url))
export const runWindowsProbe = (...args) => promisify(execFile)(windowsProbe, args,
  { windowsHide: true, timeout: 40_000, maxBuffer: 8192 })
