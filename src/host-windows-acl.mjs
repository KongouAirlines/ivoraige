// SPDX-License-Identifier: MIT
import { windowsNative } from './windows-native.mjs'

// The native completion, including failure, is the lifetime fence for each
// filesystem operation. In particular, do not race a registry write with a
// timeout and then let a finally block release the registry lease.
let pending = 0
export async function windowsFsOperation(operation, path, target = '') {
  if (pending >= 256) throw new Error('Windows filesystem queue is full')
  pending++
  try { return await windowsNative().files(operation, path, target) }
  catch (error) {
    if (operation === 'createFile' && [80, 183].includes(error.win32)) return 'EEXIST'
    throw error
  } finally { pending-- }
}
