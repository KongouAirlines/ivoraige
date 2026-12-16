import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostConfigBinding } from '../src/host-bootstrap.mjs'
import { createApp } from '../src/app.mjs'
import { launch } from '../src/launch.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

test('a launch reuses the owner that created settings between realpath and lstat', async t => {
  const defer = createCleanup(t)
  const dataDir = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige-binding-'))
  defer(() => rm(dataDir, { recursive: true, force: true }))
  const options = { dataDir, open: false }
  const settings = join(dataDir, 'settings')
  const original = fs.lstat
  let owner
  function restore() { fs.lstat = original; syncBuiltinESMExports() }
  // Let another real launcher finish before inspecting the missing leaf.
  fs.lstat = async (path, ...args) => {
    if (path === settings) {
      restore()
      owner = await launch(options)
      defer(() => owner.close())
      assert.ok((await original(settings)).isDirectory())
    }
    return original(path, ...args)
  }
  syncBuiltinESMExports()
  try {
    const joined = await launch(options)
    defer(() => joined.close())
    assert.ok(owner)
    assert.equal(joined.reused, true)
    assert.equal(joined.generation, owner.generation)
    assert.equal(joined.url, owner.url)
  } finally { restore() }
})

test('new settings and component paths bind to a canonical parent before creation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-binding-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const actual = join(root, 'actual'), alias = join(root, 'alias')
  await mkdir(actual)
  const canonicalActual = await realpath(actual)
  try { await symlink(actual, alias, process.platform === 'win32' ? 'junction' : 'dir') }
  catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) { t.skip('Directory symlinks are blocked'); return }
    throw error
  }
  const settingsDir = join(alias, 'new', 'settings')
  const componentDir = join(alias, 'new', 'components')
  const options = { store: join(actual, 'store.sqlite'), registryRoot: join(root, 'registry'),
    settingsDir, components: { directory: componentDir } }
  const before = await hostConfigBinding(options)
  assert.equal(before.settingsDir, join(canonicalActual, 'new', 'settings'))
  assert.equal(before.componentDir, join(canonicalActual, 'new', 'components'))
  await mkdir(settingsDir, { recursive: true })
  await mkdir(componentDir, { recursive: true })
  const after = await hostConfigBinding(options)
  assert.deepEqual(after, before)
  let app = await createApp(options)
  const domain = app.dataDomainRef
  await app.dispose()
  app = await createApp(options)
  try { assert.equal(app.dataDomainRef, domain) }
  finally { await app.dispose() }
  const dangling = join(root, 'dangling')
  await symlink(join(root, 'absent'), dangling, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(hostConfigBinding({ settingsDir: join(dangling, 'settings') }),
    { code: 'INVALID_ARGUMENT', message: 'Directory path is a dangling link' })
})
