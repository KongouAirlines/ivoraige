import { windowsNative } from './windows-native.mjs'
import { KernelError } from './errors.mjs'

const unverified = () => new KernelError('PRECONDITION_FAILED', 'Cannot verify the original host process',
  { reason: 'owner-process-unverified' })

// Only accept process metadata from a verified attach. The next request must
// still prove possession of the same per-process nonce on the same generation.
export function watchHostProcess(owner) {
  if (!Number.isInteger(owner?.pid) || owner.pid <= 0 || owner.pid > 0x7fffffff ||
      !Number.isSafeInteger(owner.runtimeStartTimeMs) || owner.runtimeStartTimeMs <= 0 ||
      typeof owner.nonce !== 'string' || !/^[0-9a-f-]{36}$/i.test(owner.nonce)) throw unverified()
  const { pid } = owner
  if (process.platform === 'win32') {
    try {
      const native = windowsNative()
      const handle = native.watchProcess(pid)
      return {
        exited: () => native.processExited(handle, false),
        close: () => native.processExited(handle, true),
      }
    } catch { throw unverified() }
  }
  // Probe before dispatch. A later ESRCH proves the authenticated process is
  // gone. EPERM, an ambiguous failure or PID reuse cannot establish exit.
  const exited = () => {
    try { process.kill(pid, 0); return false }
    catch (error) { if (error.code === 'ESRCH') return true; throw unverified() }
  }
  if (exited()) throw unverified()
  return { exited, close() {} }
}
