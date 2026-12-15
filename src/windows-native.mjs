// SPDX-License-Identifier: MIT
import { createRequire } from 'node:module'
import { KernelError } from './errors.mjs'

const require = createRequire(import.meta.url)
let binding

export function windowsNative() {
  if (binding) return binding
  try {
    if (process.platform === 'win32' && process.arch === 'x64') {
      binding = require('../dist/host/win32-x64/ivoraige.node')
      return binding
    }
  } catch { /* Do not expose installation paths or loader diagnostics to peers. */ }
  throw new KernelError('PRECONDITION_FAILED',
    'Windows host support is missing or incompatible. Repair the installation or run npm run build in a source checkout.',
    { reason: 'owner-permissions-unverified' })
}
