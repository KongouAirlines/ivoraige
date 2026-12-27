// SPDX-License-Identifier: MIT
import { fileURLToPath } from 'node:url'

// DSH first resolves application bundles here, then falls back to the profile.
export const programAnchor = fileURLToPath(new URL('../package.json', import.meta.url))
