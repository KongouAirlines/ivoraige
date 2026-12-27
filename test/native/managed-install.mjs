// Windows x64 only. Run after build-distribution.mjs and the native tray build.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { shellKey } from '../../src/host-notification.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildManagedUpdate } from '../../scripts/build-managed-update-format1.mjs'
import { installBundle } from '../../src/managed-install.mjs'
import { hostNativeFiles } from '../../src/host-artifacts.mjs'

assert.equal(process.platform, 'win32')
const headless = process.argv.includes('--headless')
assert.ok(!headless || !process.argv.includes('--menu'))
const root = resolve(import.meta.dirname, '../..')
const { version } = JSON.parse(await readFile(join(root, 'package.json')))
const stage = join(root, 'evaluation/runs/distribution-' + version, 'windows-x64')
const work = await mkdtemp(join(tmpdir(), 'ivoraige-setup-'))
const bootstrap = join(work, 'bootstrap')
const bundle = join(work, 'media')
const destination = join(work, '程序 127')
const dataDir = join(work, '用户数据')
const registryRoot = join(work, 'registry')
const app = join(destination, 'app')
const env = { ...process.env, LOCALAPPDATA: work, IVORAIGE_HOST_REGISTRY_ROOT: registryRoot,
  PATH: join(process.env.SystemRoot, 'System32') }
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const channel = { manifest: 'https://fixture.invalid/current.json',
  publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }
const setup = { destination, dataDir, registryRoot, bundle, channel, scope: 'user', variant: 'core' }
const run = (...args) => execFileSync(join(destination, 'node.exe'), args,
  { env, cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000 }).trim()
const maintain = (...args) => JSON.parse(run(join(app, 'src/managed-install.mjs'), ...args))
const bridge = action => run(join(app, 'tray/bridge.mjs'), action, dataDir, '', '')
async function checkLegacyMenu() {
  const driver = join(root, 'dist/tray/driver.exe')
  const key = shellKey(dataDir)
  for (const iteration of [1, 2]) {
    const tray = spawn(join(destination, 'ivoraige-tray.exe'), [join(destination, 'node.exe'),
      join(app, 'tray/bridge.mjs'), dataDir, '', key, 'launch', '--tray-only', 'off'],
    { env, cwd: destination, stdio: 'ignore', windowsHide: true })
    const exit = once(tray, 'exit')
    const command = action => execFileSync(driver, [String(tray.pid), action],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 })
    try {
      for (let retry = 0; retry < 100; retry++) {
        await wait(1200)
        assert.equal(tray.exitCode, null)
        if (maintain('status').variant === 'web') break
      }
      await wait(2800)
      const active = maintain('status')
      assert.equal(active.variant, 'web')
      assert.equal(active.phase, 'current')
      const menu = command('0')
      assert.match(menu, /打开工作台/)
      assert.doesNotMatch(menu, /安装 Web 工作台/)
      assert.equal(existsSync(join(dataDir, 'store.sqlite')), false)
      console.log('Legacy tray launch', iteration, 'offers installed Web')
    } finally {
      if (tray.exitCode === null) command('close')
      const [code] = await Promise.race([exit, wait(18000, [-1], { ref: false })])
      assert.equal(code, 0)
    }
  }
}
try {
  await mkdir(bootstrap)
  await mkdir(dataDir)
  await writeFile(join(dataDir, 'keep.txt'), 'keep')
  for (const file of ['node.exe', 'NODE-LICENSE.txt'])
    await copyFile(join(stage, 'runtime', file), join(bootstrap, file))
  await copyFile(join(root, 'dist/tray/ivoraige-tray.exe'), join(bootstrap, 'ivoraige-tray.exe'))
  const { assets } = await buildManagedUpdate({ app: join(stage, 'app'), output: bundle, bootstrap,
    variants: ['core', 'web'], privateKey, expires: Date.now() + 3600000 })
  await rm(join(bundle, 'current.json'))
  // Prove the minimum installation does not even read the Web archive.
  const web = join(bundle, assets.web.file)
  await rename(web, web + '.offline')
  await assert.rejects(installBundle({ ...setup, scope: 'machine' }), /Program Files/)
  await assert.rejects(installBundle({ ...setup, variant: 'web' }))
  assert.equal(existsSync(destination), false)
  assert.equal((await installBundle(setup)).version, version)
  assert.equal(existsSync(join(app, hostNativeFiles()[0])), true)
  for (const path of ['dist/web', 'dist/native', 'plugins/mineru'])
    assert.equal(existsSync(join(app, path)), false)
  if (!headless) run(join(app, 'src/managed-install.mjs'), 'smoke')
  assert.equal(maintain('status').variant, 'core')
  await rename(web + '.offline', web)
  assert.equal(maintain('remind-off').remind, false)
  assert.equal(maintain('download-off').download, false)
  assert.equal(maintain('web', bundle).phase, 'pending')
  if (process.argv.includes('--menu')) await checkLegacyMenu()
  else {
    assert.equal(bridge('boot'), 'web')
    assert.equal(bridge('active'), 'web')
    assert.equal(bridge('boot'), 'web')
    console.log('Legacy Web survived two headless boots')
  }
  assert.equal(maintain('status').variant, 'web')
  assert.equal(maintain('core', bundle).phase, 'pending')
  assert.equal(bridge('boot'), 'core')
  assert.equal(maintain('status').variant, 'core')
  // The prior Web release is separate from both the base and active core.
  const [channel] = (await readdir(work)).filter(name => name.startsWith('.ivoraige-updates-'))
  const cache = join(work, channel)
  const webReleases = (await readdir(cache)).filter(name => name.startsWith('release-') &&
    existsSync(join(cache, name, 'dist/web/app.js')))
  assert.equal(webReleases.length, 1)
  const script = join(cache, webReleases[0], 'dist/web/app.js')
  const original = await readFile(script)
  const saved = join(work, 'held-app.js')
  const before = maintain('status')
  const hint = await readFile(join(cache, 'tray.hint'))
  assert.equal(before.canRollback, true)
  await rename(script, saved)
  try {
    assert.throws(() => maintain('rollback'), error =>
      error.status === 1 && JSON.parse(error.stdout).deferred === 'rollback-target-invalid')
    assert.deepEqual(maintain('status'), before)
    assert.equal(bridge('active'), 'core')
    assert.deepEqual(await readFile(join(cache, 'tray.hint')), hint)
    assert.equal(await readFile(join(dataDir, 'keep.txt'), 'utf8'), 'keep')
    assert.equal(existsSync(join(dataDir, 'store.sqlite')), false)
    console.log('Legacy Web missing app.js refused, active core and previous preserved')
  } finally { await rename(saved, script) }
  assert.deepEqual(await readFile(script), original)
  assert.equal(maintain('rollback').variant, 'web')
  assert.equal(bridge('active'), 'web')
  assert.equal(await readFile(join(dataDir, 'keep.txt'), 'utf8'), 'keep')
  assert.equal(existsSync(join(dataDir, 'store.sqlite')), false)
  console.log('Offline setup, Web add/remove and rollback passed', version,
    'core', assets.core.bytes, 'web', assets.web.bytes)
} finally { await rm(work, { recursive: true, force: true, maxRetries: 5 }) }
