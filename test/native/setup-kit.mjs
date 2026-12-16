// Windows x64 integration. Pass the "Ready" path printed by build-setup.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { shellKey } from '../../src/host-notification.mjs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

assert.equal(process.platform, 'win32')
const kit = resolve(process.argv[2])
const setup = join(kit, 'ivoraige-setup.exe')
const media = join(kit, 'media')
const root = await mkdtemp(join(tmpdir(), 'ivoraige-setup-'))
const destination = join(root, '安装 127')
const dataDir = join(root, '用户数据')
const request = join(root, 'request.json')
const profile = join(root, 'user')
const registry = join(root, 'registry')
const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot,
  PATH: join(process.env.SystemRoot, 'System32'), TEMP: root, TMP: root,
  LOCALAPPDATA: profile, USERPROFILE: profile, APPDATA: profile,
  ProgramFiles: process.env.ProgramFiles, IVORAIGE_HOST_REGISTRY_ROOT: registry,
  IVORAIGE_DATA_DIR: dataDir }
const run = (exe, args, cwd = root) => execFileSync(exe, args, {
  env, cwd, encoding: 'utf8', timeout: 360000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
}).trim()
const selection = { variant: 'core', mcp: false, mineru: false }
async function invoke(action, options = {}, exe = setup) {
  await writeFile(request, JSON.stringify({ destination, bundle: media, scope: 'user', dataDir,
    action, selection, online: false, ...options }))
  try { return JSON.parse(run(exe, ['--request', request])) }
  catch (error) { throw new Error(String(error.stderr || error.message)) }
}
const status = async () => (await invoke('status')).installed.active
const dir = active => join(destination, active.id)
const host = active => JSON.parse(run(join(dir(active), 'node.exe'), ['--input-type=module', '-e', [
  "import { launch } from './src/launch.mjs'",
  'const host = await launch({ open:false, port:0 })',
  "console.log(JSON.stringify({ adapters:host.app.parse.listAdapters(), mcp:Boolean(host.app.ctx.get('ivoraige.mcpEntry')) }))",
  'await host.close()',
].join('\n')], join(dir(active), 'app')))
const keep = join(dataDir, 'untouched.txt')
const checkData = async () => assert.equal(await readFile(keep, 'utf8'), 'keep')
try {
  for (const path of [dataDir, profile, registry]) await mkdir(path)
  await writeFile(keep, 'keep')
  assert.throws(() => run(join(env.PATH, 'where.exe'), ['node.exe']))
  const { available } = await invoke('list')
  assert.equal(available[0].variant, 'core')
  assert.ok(available.every(item => !item.download && item.mineru))
  if (process.argv.includes('--ui')) run(setup, ['--ui-smoke'])
  await assert.rejects(invoke('install', { scope: 'machine' }), /Program Files/)
  await assert.rejects(invoke('install', { destination: join(dataDir, 'bad') }), /Invalid installation/)
  const base = (await invoke('install')).installed.active
  const installed = join(destination, 'ivoraige-setup.exe')
  assert.equal(existsSync(join(dir(base), 'app/dist/web')), false)
  assert.equal(existsSync(join(dir(base), 'app/plugins/mineru')), false)
  assert.equal(existsSync(join(dir(base), 'app/dist/native')), false)
  run(installed, ['--smoke'])
  if (process.argv.includes('--startup')) {
    const probe = resolve(import.meta.dirname, '../../dist/test/windows-setup-startup.exe')
    const key = (await invoke('status')).installed.key
    assert.equal(key, shellKey(dataDir))
    const update = (...args) => {
      const cmd = [join(dir(base), 'app/src/managed-install.mjs'), ...args]
      try { return JSON.parse(run(join(dir(base), 'node.exe'), cmd)) }
      catch (error) {
        // The kit's .invalid channel records the failed tick on subsequent
        // preference/status responses until the next explicit operation.
        if (error.status !== 1 || !['status', 'remind-off'].includes(args[0])) throw error
        const result = JSON.parse(error.stdout)
        assert.ok(result.checked && result.error && !result.busy)
        return result
      }
    }
    function observe(mode) {
      console.log(mode)
      try { console.log(run(probe, [installed, key, mode])) }
      catch (error) { console.error(error.stdout, error.stderr); throw error }
      assert.equal(existsSync(join(dataDir, 'store.sqlite')), false)
    }
    assert.equal(update('remind-off').remind, false)
    assert.equal(update('download-off').download, false)
    observe('disabled')
    assert.equal(update('remind-on').remind, true)
    observe('enabled')
    assert.ok(update('status').checked)
    update('remind-off')
    assert.equal(update('web', media).phase, 'pending')
    observe('boot')
    assert.equal((await status()).variant, 'web')
    assert.deepEqual((await invoke('rollback', {}, installed)).installed.active, base)
  }
  assert.deepEqual(host(base), { adapters: ['txt', 'markdown'], mcp: false })
  console.log('Installed core and ran tray with System32-only PATH', base.runtime)
  const bundled = join(kit, 'fixtures', 'alternate')
  const extended = { ...selection, variant: 'web', mineru: true, mcp: true }
  if (existsSync(bundled)) {
    await assert.rejects(invoke('modify', { bundle: join(kit, 'fixtures', 'broken') }))
    assert.deepEqual(await status(), base)
    console.log('Signed but unusable runtime left previous release active')
  }
  const web = (await invoke('modify', { selection: extended,
    bundle: existsSync(bundled) ? bundled : media }, installed)).installed.active
  if (existsSync(bundled)) assert.notEqual(base.runtime, web.runtime)
  const plugin = join(dir(web), 'app/plugins/mineru')
  const source = resolve(import.meta.dirname, '../../plugins/mineru')
  const pkg = JSON.parse(await readFile(join(source, 'package.json')))
  assert.equal((await readdir(plugin)).length, pkg.files.length + 1)
  for (const name of ['package.json', ...pkg.files])
    assert.deepEqual(await readFile(join(plugin, name)), await readFile(join(source, name)), name)
  assert.deepEqual(host(web), { adapters: ['txt', 'markdown', 'mineru'], mcp: true })
  console.log('Changed runtime, Web, MCP and all MinerU source files', web.runtime)
  assert.deepEqual((await invoke('rollback', {}, installed)).installed.active, base)
  assert.deepEqual(host(base), { adapters: ['txt', 'markdown'], mcp: false })
  await checkData()
  const unrelated = join(destination, 'user.txt')
  await writeFile(unrelated, 'keep')
  await assert.rejects(invoke('uninstall'), /Unrecognized files/)
  await rename(unrelated, join(root, 'safe.txt'))
  const store = await readFile(join(dataDir, 'store.sqlite'))
  const removed = await invoke('uninstall', {}, installed)
  assert.ok(removed.retired)
  for (let retry = 0; retry < 150 && existsSync(removed.retired); retry++)
    await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(existsSync(removed.retired), false)
  assert.equal(existsSync(destination), false)
  await checkData()
  assert.deepEqual(await readFile(join(dataDir, 'store.sqlite')), store)
  const variant = available.some(item => item.variant === 'desktop') ? 'desktop' : 'core'
  const restored = (await invoke('install', { selection: { ...selection, variant } })).installed.active
  if (variant === 'desktop') assert.ok(existsSync(join(dir(restored), 'app/dist/native/ivoraige-desktop.exe')))
  assert.deepEqual(await readFile(join(dataDir, 'store.sqlite')), store)
  assert.deepEqual(host(restored), { adapters: ['txt', 'markdown'], mcp: false })
  await invoke('uninstall')
  await checkData()
  console.log('Rollback, foreign file protection, uninstall, reinstall and existing store passed', variant)
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
