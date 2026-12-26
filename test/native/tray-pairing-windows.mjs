// SPDX-License-Identifier: MIT
// No foreground UI. Only replace Explorer's icon sink in the resident build.
// The session probe, launcher, owner, event, worker and Job accounting are real.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { shellDomain } from '../../scripts/shell-domain.mjs'
import { createApp } from '../../src/app.mjs'
import { launch } from '../../src/launch.mjs'

assert.equal(process.platform, 'win32')
const repo = resolve(import.meta.dirname, '../..')
const tray = join(repo, 'dist/tray/ivoraige-tray.exe')
const fixture = join(repo, 'dist/test/windows-tray-tips.exe')
const probe = join(repo, 'dist/test/windows-tray-probe.exe')
execFileSync(process.execPath, ['scripts/build-windows-host.mjs', '--tray-tips-test'],
  { cwd: repo, windowsHide: true, stdio: 'inherit' })

const home = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige tray pairing 0.1.x-'))
const bare = join(home, 'standalone')
const parent = join(home, 'parent')
const dataDir = join(parent, 'Mixed Case')
const sibling = join(parent, 'mixed case')
const store = join(dataDir, 'store.sqlite')
process.env.IVORAIGE_HOST_REGISTRY_ROOT = join(home, 'registry')

// Read only the private test sink. No menu, hover, manual signal or status command.
let cursor = 0
async function expectTip(pattern) {
  const until = performance.now() + 10_000
  let log = ''
  do {
    log = await readFile(join(home, 'tips.txt'), 'utf8').catch(e => {
      if (e.code !== 'ENOENT') throw e
      return ''
    })
    assert.doesNotMatch(log, /private-name|store\.sqlite/)
    const end = log.lastIndexOf('\0') + 1
    const found = log.slice(cursor, end).split('\0').find(line => pattern.test(line))
    cursor = end
    if (found) { console.log('Passive tray:', found); return }
    await delay(50)
  } while (performance.now() < until)
  assert.fail('No automatic update for ' + pattern + ' in ' + JSON.stringify(log))
}

try {
  for (const name of ['scripts/tray.mjs', 'scripts/shell-domain.mjs', 'src/data-directory.mjs', 'src/errors.mjs', 'src/web-assets.mjs',
    'src/windows-installation.mjs', 'src/host-artifacts.mjs', 'src/host-notification.mjs', 'src/windows-native.mjs', 'tray/bridge.mjs']) {
    await mkdir(dirname(join(bare, name)), { recursive: true })
    await copyFile(join(repo, name), join(bare, name))
  }
  const standalone = await import(pathToFileURL(join(bare, 'scripts/shell-domain.mjs')))
  const select = path => standalone.shellDomain(path, undefined, tray)
  await assert.rejects(standalone.shellDomain(dataDir, undefined, join(home, 'missing.exe')), /case rules/)
  const ordinary = join(home, 'Ordinary')
  await mkdir(ordinary)
  const alias = join(home, 'ordinary')
  if (await realpath(alias).catch(() => null) === await realpath(ordinary))
    assert.equal((await select(alias)).key, (await shellDomain(ordinary)).key)

  await mkdir(parent)
  const flag = spawnSync(join(process.env.SystemRoot, 'System32/fsutil.exe'),
    ['file', 'setCaseSensitiveInfo', parent, 'enable'], { windowsHide: true, timeout: 5000 })
  if (flag.error) throw flag.error
  // Some Windows images lack the feature. Always exercise the native pairing;
  // require a real case-sensitive fixture for the explicit NTFS acceptance run.
  const sensitive = flag.status === 0
  if (process.argv.includes('--require-sensitive')) assert.ok(sensitive, 'NTFS case-sensitive fixture unavailable')
  console.log('Case-sensitive parent:', sensitive, 'fsutil exit:', flag.status)
  const missing = join(dataDir, 'Future', 'Leaf')
  assert.deepEqual(await select(missing), await shellDomain(missing))
  const before = await select(dataDir)
  assert.deepEqual(before, await shellDomain(dataDir))
  assert.deepEqual(await readdir(parent), [])
  await mkdir(dataDir)
  if (sensitive) {
    await mkdir(sibling)
    assert.notEqual((await stat(dataDir, { bigint: true })).ino, (await stat(sibling, { bigint: true })).ino)
  }
  assert.deepEqual(await shellDomain(dataDir), before)
  assert.deepEqual(await select(dataDir), before)
  assert.equal((await select(sibling)).key === before.key, !sensitive)
  assert.deepEqual(await select(sibling), await shellDomain(sibling))

  const monitor = spawn(probe, ['--resident', fixture, process.execPath, join(bare, 'tray/bridge.mjs'), dataDir, before.key],
    { cwd: home, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, IVORAIGE_TEST_RECORD_TIPS: '1' } })
  const done = once(monitor, 'exit')
  const lines = createInterface({ input: monitor.stdout })[Symbol.asyncIterator]()
  const absent = /没有已登记的宿主|无常驻后台/
  try {
    assert.ok(JSON.parse((await lines.next()).value).ready)
    await expectTip(absent)
    const smoke = (root, directory) => spawnSync(process.execPath,
      [join(root, 'scripts/tray.mjs'), '--binary', fixture, '--data-dir', directory, '--smoke'],
      { cwd: home, windowsHide: true, timeout: 15_000, stdio: 'inherit' }).status
    // Smoke returns 3 only for an existing mutex. Distinct stores may coexist.
    for (const root of [bare, repo]) {
      assert.equal(smoke(root, dataDir), 3)
      assert.equal(smoke(root, sibling), sensitive ? 0 : 3)
    }
    assert.deepEqual(await readdir(dataDir), [])
    const owner = await launch({ dataDir, open: false })
    try {
      await expectTip(/运行中 0 · 排队 0/)
      const records = owner.app.records
      const task = await records.createImportTask('private-name.txt')
      await expectTip(/运行中 0 · 排队 1/)
      await records.updateTask(task.id, row => ({ ...row, state: 'running' }))
      await expectTip(/运行中 1 · 排队 0/)
      await records.updateTask(task.id, row => ({ ...row, state: 'canceled' }))
      await expectTip(/运行中 0 · 排队 0/)
    } finally { await owner.close() }
    await expectTip(absent)
    const temporary = await createApp({ store, settingsDir: join(dataDir, 'settings'),
      components: { directory: join(dataDir, 'components') } })
    try { await expectTip(/临时命令登记/) } finally { await temporary.dispose() }
    await expectTip(absent)
  } finally {
    monitor.stdin.end('close\n')
    assert.deepEqual(await done, [0, null])
  }
  const result = JSON.parse((await lines.next()).value)
  assert.equal(result.processes, 1)
  console.log('Resident tray job:', result)
} finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }) }
