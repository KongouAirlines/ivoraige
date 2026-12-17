// SPDX-License-Identifier: MIT
export function hostNativeFiles({ platform = process.platform, arch = process.arch } = {}) {
  if (platform !== 'win32') return []
  if (arch !== 'x64') throw new Error(`Windows native host supports x64 only (got ${arch})`)
  return ['dist/host/win32-x64/ivoraige.node']
}
