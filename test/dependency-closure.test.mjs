import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gte } from 'semver'
import packageInfo from '../package.json' with { type: 'json' }
import lockInfo from '../package-lock.json' with { type: 'json' }

import { bundledMinimumVersions as minimumVersions, installedMinimumVersions, assertSecurityBaseline,
  assertProductionSecurityBaseline } from './fixtures/dependency-security-baseline.mjs'

test('security baseline rejects known affected dependency versions', () => {
  for (const [name, version] of [
    ['tar', '8.0.3'], ['undici', '7.30.3'], ['ws', '8.23.3'], ['hono', '4.13.27'],
  ]) {
    assert.throws(() => assertSecurityBaseline(name, version, installedMinimumVersions.get(name)), /is below/)
  }
})


test('production security baseline checks nested and scoped actual manifests', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-security-closure-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const modules = join(directory, 'node_modules')
  async function install(path, name, version) {
    const target = join(modules, path)
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'package.json'), JSON.stringify({ name, version }))
  }
  for (const name of ['zod', 'fast-uri', 'tar', 'undici', 'hono'])
    await install(name, name, installedMinimumVersions.get(name))
  await install('@test/consumer', '@test/consumer', '1.0.0')
  const nested = '@test/consumer/node_modules/hono'
  await install(nested, 'hono', '4.13.27')
  await assert.rejects(assertProductionSecurityBaseline(modules), /hono@4\.13\.27 is below/)
  await install(nested, 'hono', installedMinimumVersions.get('hono'))
  await assertProductionSecurityBaseline(modules)
  // An optional production appearance of a dev-only package is still checked.
  await install('@test/consumer/node_modules/ws', 'ws', '8.23.3')
  await assert.rejects(assertProductionSecurityBaseline(modules), /ws@8\.23\.3 is below/)
  await install('@test/consumer/node_modules/ws', 'ws', installedMinimumVersions.get('ws'))
  await assertProductionSecurityBaseline(modules)
  await rm(join(modules, 'fast-uri'), { recursive: true })
  await assert.rejects(assertProductionSecurityBaseline(modules), /Missing installed production dependency: fast-uri/)
})
test('lockfile and installed packages retain the dependency security baseline', async () => {
  for (const [name, minimum] of installedMinimumVersions) {
    const suffix = `node_modules/${name}`
    const entries = Object.entries(lockInfo.packages).filter(([path]) => path === suffix || path.endsWith(`/${suffix}`))
    assert.ok(entries.length, `Missing locked dependency: ${name}`)
    for (const [path, locked] of entries) {
      assertSecurityBaseline(path, locked.version, minimum)
      const installed = JSON.parse(await readFile(new URL(`../${path}/package.json`, import.meta.url), 'utf8'))
      assert.equal(installed.version, locked.version, `Installed/locked version mismatch: ${path}`)
    }
  }
  const server = packageInfo.dependencies['@modelcontextprotocol/server']
  assert.equal(packageInfo.devDependencies['@modelcontextprotocol/client'], server)
  for (const name of ['server', 'client', 'core']) {
    assert.equal(lockInfo.packages[`node_modules/@modelcontextprotocol/${name}`].version, server)
  }
})

test('the DSH bundle actually consumes the patched schema and URI dependencies', async () => {
  const evidence = JSON.parse(await readFile(new URL('../dist/build-evidence.json', import.meta.url), 'utf8'))
  assert.equal(evidence.target, 'node26', 'The default DSH build targets Node 26')
  const notices = await readFile(new URL('../dist/THIRD_PARTY_LICENSES.txt', import.meta.url), 'utf8')
  const roots = new Set(evidence.inputs.map(input => input.replaceAll('\\', '/').match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)(?:\/|$)/)?.[1]).filter(Boolean))
  const seen = new Set()
  for (const root of roots) {
    const pkg = JSON.parse(await readFile(new URL(`../${root}/package.json`, import.meta.url), 'utf8'))
    const minimum = minimumVersions.get(pkg.name)
    if (!minimum) continue
    seen.add(pkg.name)
    assert.ok(gte(pkg.version, minimum), `Bundled ${pkg.name}@${pkg.version} is below ${minimum}`)
    assert.ok(notices.includes(`${pkg.name} ${pkg.version} (`), `Missing matching notice for ${pkg.name}`)
  }
  assert.deepEqual([...seen].sort(), [...minimumVersions.keys()].sort())
})
