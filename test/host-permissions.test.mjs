import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, lstat, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assertPrivateDirectory, assertPrivateFile, createPrivateFile, ensurePrivateDirectory } from '../src/host-permissions.mjs'
import { windowsFsOperation } from '../src/host-windows-acl.mjs'
import { runWindowsProbe } from './fixtures/windows-probe.mjs'

const windows = { skip: process.platform !== 'win32', timeout: 60_000 }
const everyone = 'S-1-1-0'
const trustedInstaller = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
const permissionDenied = { code: 'PRECONDITION_FAILED', details: { reason: 'owner-permissions-unverified' } }
const probe = async (...args) => (await runWindowsProbe(...args)).stdout.trim()

async function temporaryDirectory(t) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-host-permissions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('private directory accepts a safe system-owned ancestor alias', { skip: process.platform !== 'darwin' }, async t => {
  // macOS commonly reports /var/folders/... for tmpdir while realpath expands
  // the root-owned /var -> /private/var alias.
  const root = await temporaryDirectory(t)
  const directory = join(root, 'control')
  await ensurePrivateDirectory(directory)
  await assertPrivateDirectory(directory)
})

test('private directory rejects a user-owned ancestor symlink', { skip: process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t)
  const actual = join(root, 'actual')
  await ensurePrivateDirectory(actual)
  const alias = join(root, 'alias')
  await symlink(actual, alias)
  await assert.rejects(assertPrivateDirectory(alias), { code: 'PRECONDITION_FAILED' })
  const nested = join(actual, 'nested')
  await ensurePrivateDirectory(nested)
  await assert.rejects(assertPrivateDirectory(join(alias, 'nested')), { code: 'PRECONDITION_FAILED' })
})

test('concurrent private creation publishes a directory safely and creates one file only', async t => {
  const root = await temporaryDirectory(t)
  const directory = join(root, 'control')
  await Promise.all(Array.from({ length: 4 }, () => ensurePrivateDirectory(directory)))
  await assertPrivateDirectory(directory)
  const file = join(directory, 'exclusive')
  const results = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => createPrivateFile(file, String(i))))
  const winner = results.findIndex(item => item.status === 'fulfilled')
  assert.notEqual(winner, -1)
  assert.equal(results.filter(item => item.status === 'rejected' && item.reason.code === 'EEXIST').length, 3)
  assert.equal(await readFile(file, 'utf8'), String(winner))
  await assertPrivateFile(file)
  if (process.platform === 'win32') {
    const sid = await probe('sid')
    assert.equal(await probe('assert-private-path', directory), sid)
    assert.equal(await probe('assert-private-path', file), sid)
  }
})

test('private Windows file rejects a foreign access rule', windows, async t => {
  const root = await temporaryDirectory(t)
  const directory = join(root, 'control')
  await ensurePrivateDirectory(directory)
  const file = join(directory, 'secret')
  await createPrivateFile(file, 'secret')
  await assertPrivateFile(file)
  await probe('allow-path-rule', file, everyone, 'ReadData')
  await assert.rejects(assertPrivateFile(file), permissionDenied)
})

test('Windows ancestor ACL distinguishes immediate creation and ancestor replacement rights', windows, async t => {
  for (const [location, sid, right, rejected] of [
    ['root', everyone, 'AppendData', false],
    ['parent', everyone, 'AppendData', true],
    ['root', everyone, 'Delete', true],
    ['root', everyone, 'ChangePermissions', true],
    ['root', everyone, 'TakeOwnership', true],
    ['root', everyone, 'DeleteSubdirectoriesAndFiles', true],
    ['root', trustedInstaller, 'DeleteSubdirectoriesAndFiles', false],
  ]) {
    const root = await temporaryDirectory(t)
    const parent = join(root, 'parent')
    const leaf = join(parent, 'leaf')
    await ensurePrivateDirectory(parent)
    await ensurePrivateDirectory(leaf)
    await probe('allow-path-rule', location === 'root' ? root : parent, sid, right)
    if (rejected) await assert.rejects(assertPrivateDirectory(leaf), permissionDenied)
    else await assertPrivateDirectory(leaf)
  }
})

test('Windows private directory rejects a junction anywhere in its ancestry', windows, async t => {
  const root = await temporaryDirectory(t)
  const actual = join(root, 'actual')
  const leaf = join(actual, 'nested')
  await ensurePrivateDirectory(actual)
  await ensurePrivateDirectory(leaf)
  const alias = join(root, 'alias')
  await symlink(actual, alias, 'junction')
  await assert.rejects(assertPrivateDirectory(join(alias, 'nested')), permissionDenied)
  await assert.rejects(ensurePrivateDirectory(join(alias, 'new')), permissionDenied)
  await assert.rejects(lstat(join(actual, 'new')), { code: 'ENOENT' })
})

test('Windows permission failure completes independently of successful mutations and permits retry', windows, async t => {
  const root = await temporaryDirectory(t)
  const unsafe = join(root, 'unsafe')
  await ensurePrivateDirectory(unsafe)
  await probe('allow-path-rule', unsafe, everyone, 'DeleteSubdirectoriesAndFiles')
  const blocked = join(unsafe, 'control')
  const allowed = join(root, 'safe')
  await Promise.all([
    assert.rejects(ensurePrivateDirectory(blocked), permissionDenied),
    ensurePrivateDirectory(allowed),
  ])
  await assert.rejects(lstat(blocked), { code: 'ENOENT' })
  assert.match(await probe('assert-private-path', allowed), /^S-1-/)
  await probe('remove-path-rule', unsafe, everyone, 'DeleteSubdirectoriesAndFiles')
  await ensurePrivateDirectory(blocked)
  assert.match(await probe('assert-private-path', blocked), /^S-1-/)
})

test('Windows asynchronous replacement settles after installing the complete private file', windows, async t => {
  const root = await temporaryDirectory(t)
  const directory = join(root, 'control')
  await ensurePrivateDirectory(directory)
  const active = join(directory, 'registration')
  const staging = join(directory, 'staging')
  await createPrivateFile(active, 'previous')
  await createPrivateFile(staging, 'replacement')

  await windowsFsOperation('moveReplace', staging, active)
  await assert.rejects(lstat(staging), { code: 'ENOENT' })
  assert.equal(await readFile(active, 'utf8'), 'replacement')
  assert.match(await probe('assert-private-path', active), /^S-1-/)

  await assert.rejects(windowsFsOperation('moveReplace', staging, active), { win32: 2 })
  assert.equal(await readFile(active, 'utf8'), 'replacement')
})

test('Windows private creation finishes before a standalone process exits', windows, async t => {
  const root = await temporaryDirectory(t)
  const directory = join(root, "control'; literal [目录]")
  const script = `import { createPrivateFile, ensurePrivateDirectory } from './src/host-permissions.mjs'
    await ensurePrivateDirectory(process.argv[1])
    await createPrivateFile(process.argv[1] + '/ready', 'done')
    console.log('done')`
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, directory],
    { cwd: new URL('..', import.meta.url), timeout: 15_000, windowsHide: true })
  assert.equal(stdout.trim(), 'done')
  const file = join(directory, 'ready')
  assert.equal(await readFile(file, 'utf8'), 'done')
  assert.match(await probe('assert-private-path', file), /^S-1-/)
})

test('preexisting Windows directory with inherited ACL is never normalized', windows, async t => {
  const root = await temporaryDirectory(t)
  const directory = join(root, 'preexisting')
  await mkdir(directory)
  const before = await probe('path-sddl', directory)
  await assert.rejects(ensurePrivateDirectory(directory), permissionDenied)
  assert.equal(await probe('path-sddl', directory), before)
})

test('preexisting Windows administrator-owned directory is never normalized', windows, async t => {
  const root = await temporaryDirectory(t)
  const directory = join(root, 'preexisting')
  await ensurePrivateDirectory(directory)
  const result = await probe('set-administrator-owner', directory)
  if (result === 'not-elevated') { t.skip('Current token is not elevated'); return }
  assert.equal(result, 'elevated')
  const before = await probe('path-sddl', directory)
  assert.equal(await probe('path-owner', directory), 'S-1-5-32-544')
  await assert.rejects(ensurePrivateDirectory(directory), permissionDenied)
  assert.equal(await probe('path-sddl', directory), before)
})
