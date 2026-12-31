// SPDX-License-Identifier: MIT
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// DSH first resolves application bundles here, then falls back to the profile.
export const programAnchor = fileURLToPath(new URL('../package.json', import.meta.url))

// A relative DSH template resolves beside the installed application, including
// inside an npm tarball. Only this reference lives in the profile manifest.
export const sourceBundle = './src/bundles/sources'
export const sourceBundleDir = join(dirname(programAnchor), sourceBundle)
export function isProgramBundle(name) {
  return name === 'ivoraige-model-settings' || name === sourceBundle
}
