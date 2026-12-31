// SPDX-License-Identifier: MIT
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// DSH first resolves application bundles here, then falls back to the profile.
export const programAnchor = fileURLToPath(new URL('../package.json', import.meta.url))

// The settings package retains its bare name for rollback to the previous host.
export const settingsBundle = 'ivoraige-model-settings'
export const settingsBundleDir = join(dirname(programAnchor), 'node_modules', settingsBundle)
// Source templates use an installation-relative reference.
export const sourceBundle = './src/bundles/sources'
export const sourceBundleDir = join(dirname(programAnchor), sourceBundle)
export function isProgramBundle(name) {
  return name === settingsBundle || name === sourceBundle
}
