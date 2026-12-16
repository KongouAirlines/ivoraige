// SPDX-License-Identifier: MIT
// Rebuild and compare local candidates without creating or changing release tags.
import { resolve } from 'node:path'
import { verifyCandidate } from './verify-release.mjs'

const [commit, ...paths] = process.argv.slice(2)
if (!paths.length) throw new Error('Usage: node scripts/verify-candidate.mjs <full-commit> <build-evidence.json> [...]')
const results = []
for (const path of paths) results.push(await verifyCandidate(resolve(import.meta.dirname, '..'), commit, path))
console.log(JSON.stringify(results, null, 2))
