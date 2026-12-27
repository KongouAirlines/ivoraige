import assert from 'node:assert/strict'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { gte } from 'semver'

export const bundledMinimumVersions = new Map([
  ['zod', '4.6.7'],
  ['fast-uri', '3.1.9'],
])

// Release-tested minimums, shared by development and isolated package smoke.
export const installedMinimumVersions = new Map([
  ...bundledMinimumVersions,
  ['tar', '8.2.1'], ['undici', '7.30.4'], ['ws', '8.23.4'],
  ['cross-spawn', '7.1.1'], ['parse5', '8.1.1'], ['hono', '4.13.28'],
])

// These packages are expected in the current production closure. Other
// reviewed dependencies may be absent, but must meet their floor if installed.
const productionRequired = ['zod', 'fast-uri', 'tar', 'undici', 'hono']

export function assertSecurityBaseline(name, version, minimum) {
  assert.ok(gte(version, minimum), `${name}@${version} is below ${minimum}`)
}

async function packageDirectories(modules) {
  let entries
  try { entries = await readdir(modules, { withFileTypes: true }) }
  catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  return (await Promise.all(entries.filter(entry => !entry.name.startsWith('.') &&
    (entry.isDirectory() || entry.isSymbolicLink())).map(async entry => {
    const path = join(modules, entry.name)
    if (!entry.name.startsWith('@')) return [path]
    const scoped = await readdir(path, { withFileTypes: true })
    return scoped.filter(child => !child.name.startsWith('.') &&
      (child.isDirectory() || child.isSymbolicLink())).map(child => join(path, child.name))
  }))).flat()
}

// Read actual installed manifests, not the source lockfile: npm consumers
// can resolve transitive versions independently. Never resolve from ancestors.
export async function assertProductionSecurityBaseline(modules) {
  const visited = new Set()
  const seen = new Set()
  async function inspect(directory) {
    for (const path of await packageDirectories(directory)) {
      const canonical = await realpath(path)
      if (visited.has(canonical)) continue
      visited.add(canonical)
      const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'))
      const minimum = installedMinimumVersions.get(pkg.name)
      if (minimum) {
        assertSecurityBaseline(path, pkg.version, minimum)
        seen.add(pkg.name)
      }
      await inspect(join(path, 'node_modules'))
    }
  }
  await inspect(modules)
  for (const name of productionRequired) assert.ok(seen.has(name), `Missing installed production dependency: ${name}`)
}
