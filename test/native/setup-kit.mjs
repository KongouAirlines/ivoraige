// Windows x64 integration. Pass the "Ready" path printed by build-setup-format1.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import { verifySetupKit } from '../../scripts/verify-setup-kit.mjs'
import { releaseInfo } from '../../scripts/release-docs.mjs'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { shellKey } from '../../src/host-notification.mjs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

assert.equal(process.platform, 'win32')
const kit = resolve(process.argv[2])
const production = process.argv.includes('--production')
if (production && (!process.argv.includes('--headless') || process.argv.includes('--startup') || process.argv.includes('--ui')))
  throw new Error('Production kit checks must use --headless; use test media for interactive/invalid-channel probes')
const setup = join(kit, 'ivoraige-setup.exe')
const media = join(kit, 'media')
if (production) {
  const keyPath = process.env.IVORAIGE_RELEASE_PUBLIC_KEY_FILE
  if (!keyPath) throw new Error('Production kit checks require IVORAIGE_RELEASE_PUBLIC_KEY_FILE')
  const key = createPublicKey(await readFile(keyPath))
  const source = await releaseInfo(resolve(import.meta.dirname, '../..'))
  await verifySetupKit(kit, key, source)
} else if (existsSync(join(kit, 'build-evidence.json')) || existsSync(join(kit, 'build-evidence.sig'))) {
  throw new Error('Production kit requires --production --headless')
}
const hasMineru = !production || (await readdir(media)).some(name => /^ivoraige-mineru-.*\.tgz$/.test(name))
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
  const { available, mediaVariant } = await invoke('list')
  assert.equal(mediaVariant, available.some(item => item.variant === 'desktop') ? 'desktop' : 'web')
  await assert.rejects(invoke('install', { quote: { version: available[0].version, download: 1 } }), /catalog changed/)
  assert.equal(existsSync(destination), false)
  assert.equal(available[0].variant, 'core')
  assert.ok(available.every(item => !item.download && Boolean(item.mineru) === hasMineru))
  const headless = process.argv.includes('--headless')
  if (headless && (process.argv.includes('--startup') || process.argv.includes('--ui')))
    throw new Error('Choose either headless or interactive checks')
  if (process.argv.includes('--ui')) run(setup, ['--ui-smoke'])
  await assert.rejects(invoke('install', { scope: 'machine' }), /Program Files/)
  await assert.rejects(invoke('install', { destination: join(dataDir, 'bad') }), /Invalid installation/)
  if (existsSync(join(kit, 'fixtures', 'alternate'))) {
    for (const expected of ['core', 'web']) {
      const options = { destination: join(root, '介质 ' + expected), dataDir: join(root, '数据 ' + expected),
        bundle: join(kit, 'fixtures', expected) }
      await mkdir(options.dataDir)
      const catalog = await invoke('list', options)
      assert.equal(catalog.mediaVariant, expected)
      assert.equal(existsSync(options.destination), false)
      const { active } = (await invoke('install', { ...options,
        selection: { ...selection, variant: catalog.mediaVariant } })).installed
      const app = join(options.destination, active.id, 'app')
      assert.equal(active.variant, expected)
      assert.equal(active.mcp, false)
      assert.equal(existsSync(join(app, 'dist/web/app.js')), expected === 'web')
      assert.equal(existsSync(join(app, 'dist/native')), false)
      assert.equal(existsSync(join(app, 'plugins/mineru')), false)
      assert.equal(existsSync(join(options.dataDir, 'store.sqlite')), false)
      console.log('Installed advertised offline variant without optional components', expected)
    }
  }
  const base = (await invoke('install')).installed.active
  const installed = join(destination, 'ivoraige-setup.exe')
  assert.equal(existsSync(join(dir(base), 'app/dist/web')), false)
  assert.equal(existsSync(join(dir(base), 'app/plugins/mineru')), false)
  assert.equal(existsSync(join(dir(base), 'app/dist/native')), false)
  const noConfiguration = () => assert.throws(() => run(join(dir(base), 'node.exe'),
    [join(dir(base), 'app/src/mcp-configuration.mjs'), join(dataDir, 'store.sqlite')]),
    error => error.status === 1 && error.stdout === '')
  noConfiguration()
  if (!headless) run(installed, ['--smoke'])
  const cli = join(destination, 'ivoraige-cli.exe')
  const exerciseCli = async active => {
    assert.match(run(cli, []), /ivoraige web/)
    assert.match(run(cli, ['help']), /ivoraige web/)
    assert.throws(() => run(cli, ['unknown-argument', '--json']), error =>
      error.status === 2 && JSON.parse(error.stdout).error.code === 'INVALID_ARGUMENT')
    const file = '第一句 ' + active.variant + '.txt'
    await writeFile(join(root, file), 'A single line.')
    const title = '来自 “CLI” ' + active.variant + ' & more'
    const doc = JSON.parse(run(cli, ['import', file, '--source-lang', 'en', '--title', title])).document
    assert.equal(doc.title, title)
    assert.equal(existsSync(join(dataDir, 'store.sqlite')), true)
  }
  if (!headless && process.argv.includes('--startup')) {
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
    const receipt = join(destination, 'installation.json')
    const folder = (await readdir(profile)).find(name => name.startsWith('.ivoraige-updates-'))
    const hint = join(profile, folder, 'tray.hint')
    const pending = await readFile(hint, 'utf8')
    assert.ok(pending.endsWith('1'))
    const changed = (await invoke('modify', { selection: { ...selection,
      variant: available.some(item => item.variant === 'desktop') ? 'desktop' : 'web' } }, installed)).installed
    assert.deepEqual(changed.previous, base)
    assert.equal(update('status').phase, 'idle')
    const idle = await readFile(hint, 'utf8')
    assert.equal(idle, '0000' + changed.revision + '0')
    console.log('Explicit modify retired the queued update')
    observe('disabled')
    observe('disabled')
    // Simulate a crash or a concurrent stale publisher. Even if the file
    // survives, only the current revision can ask the tray to wake Node.
    await writeFile(hint, pending)
    observe('disabled')
    await writeFile(hint, idle)
    const before = await readFile(receipt)
    const tray = join(dir(base), 'ivoraige-tray.exe')
    const backup = join(root, 'tray-backup')
    await rename(tray, backup)
    try {
      await assert.rejects(invoke('rollback', {}, installed), /Invalid installation/)
      assert.deepEqual(await readFile(receipt), before)
      await writeFile(tray, 'not a tray')
      await assert.rejects(invoke('rollback', {}, installed), /Invalid installation/)
      assert.deepEqual(await readFile(receipt), before)
      await checkData()
      run(installed, ['--smoke'])
    } finally {
      await rm(tray, { force: true })
      await rename(backup, tray)
    }
    console.log('Missing and replaced previous tray rejected, receipt and working launcher preserved')
    assert.equal(update('web', media).phase, 'pending')
    const restored = (await invoke('rollback', {}, installed)).installed
    assert.deepEqual(restored.active, base)
    assert.equal(await readFile(hint, 'utf8'), '0000' + restored.revision + '0')
    observe('disabled')
    assert.equal(update('web', media).phase, 'pending')
    observe('boot')
    assert.equal((await status()).variant, 'web')
    assert.deepEqual((await invoke('rollback', {}, installed)).installed.active, base)
  }
  console.log(run(join(dir(base), 'node.exe'), [join(import.meta.dirname, 'setup-recovery-kit.mjs'),
    join(root, '连接 恢复')], join(dir(base), 'app')))
  console.log(run(join(dir(base), 'node.exe'), [join(import.meta.dirname, 'basic-settings-kit.mjs')], join(dir(base), 'app')))
  assert.deepEqual(host(base), { adapters: ['txt', 'markdown'], mcp: false })
  // The loopback service used by basic-settings-kit has already shut down.
  // Reading this task must work unchanged across every slot and runtime.
  const translations = () => JSON.parse(run(cli, ['tasks', '--json'])).items.filter(task => task.kind === 'translate')
  const initial = translations()
  assert.equal(initial.length, 1)
  assert.equal(initial[0].state, 'succeeded')
  const checkTranslation = () => {
    assert.equal(run(cli, ['text', '--task', initial[0].id]), '下午三点发车。')
    assert.deepEqual(translations().map(task => task.id), [initial[0].id])
  }
  checkTranslation()
  await exerciseCli(base)
  assert.throws(() => run(cli, ['web']), error => error.status !== 0 && /Web workbench unavailable/.test(error.stderr))
  console.log('Installed core and checked stable CLI with System32-only PATH', base.runtime)
  const bundled = join(kit, 'fixtures', 'alternate')
  const extended = { ...selection, variant: 'web', mineru: hasMineru, mcp: true }
  if (existsSync(bundled)) {
    await assert.rejects(invoke('modify', { bundle: join(kit, 'fixtures', 'broken') }))
    assert.deepEqual(await status(), base)
    console.log('Signed but unusable runtime left previous release active')
  }
  const web = (await invoke('modify', { selection: extended,
    bundle: existsSync(bundled) ? bundled : media }, installed)).installed.active
  if (existsSync(bundled)) assert.notEqual(base.runtime, web.runtime)
  await exerciseCli(web)
  checkTranslation()
  console.log(run(join(dir(web), 'node.exe'), [join(import.meta.dirname, 'mcp-settings-kit.mjs')], join(dir(web), 'app')))
  const plugin = join(dir(web), 'app/plugins/mineru')
  if (hasMineru) {
    const source = resolve(import.meta.dirname, '../../plugins/mineru')
    const pkg = JSON.parse(await readFile(join(source, 'package.json')))
    assert.equal((await readdir(plugin)).length, pkg.files.length + 1)
    for (const name of ['package.json', ...pkg.files])
      assert.deepEqual(await readFile(join(plugin, name)), await readFile(join(source, name)), name)
  } else assert.equal(existsSync(plugin), false)
  assert.deepEqual(host(web), { adapters: hasMineru ? ['txt', 'markdown', 'mineru'] : ['txt', 'markdown'], mcp: true })
  console.log('Changed runtime, Web, MCP and selected components', web.runtime)
  const module = join(dir(base), 'app/src/web-assets.mjs')
  const backup = join(root, 'core-module.mjs')
  await rename(module, backup)
  try {
    await assert.rejects(invoke('rollback', {}, installed), /Invalid installation/)
    assert.deepEqual(await status(), web)
    checkTranslation()
  } finally {
    await rename(backup, module)
  }
  console.log('Missing core CLI module blocked rollback, active Web slot and task preserved')
  assert.deepEqual((await invoke('rollback', {}, installed)).installed.active, base)
  assert.deepEqual(host(base), { adapters: ['txt', 'markdown'], mcp: false })
  await checkData()
  assert.match(run(cli, ['documents']), /来自/)
  checkTranslation()
  const unrelated = join(destination, 'user.txt')
  await writeFile(unrelated, 'keep')
  await assert.rejects(invoke('uninstall'), /Unrecognized files/)
  await rename(unrelated, join(root, 'safe.txt'))
  if (process.argv.includes('--startup')) {
    const cmd = [join(dir(base), 'app/src/managed-install.mjs'), 'web', media]
    assert.equal(JSON.parse(run(join(dir(base), 'node.exe'), cmd)).phase, 'pending')
  }
  noConfiguration()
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
  if (variant === 'desktop') {
    // A console-subsystem shell opens a second, visible window when the
    // installed tray starts it without an inherited terminal. Inspect the
    // shipped PE optional header so a headless runner also catches this.
    const binary = await readFile(join(dir(restored), 'app/dist/native/ivoraige-desktop.exe'))
    const pe = binary.readUInt32LE(0x3c)
    assert.equal(binary.readUInt32LE(pe), 0x4550)
    assert.equal(binary.readUInt16LE(pe + 24 + 68), 2, 'The installed desktop must use the Windows GUI subsystem')
  }
  assert.deepEqual(await readFile(join(dataDir, 'store.sqlite')), store)
  if (process.argv.includes('--startup')) {
    const folder = (await readdir(profile)).find(name => name.startsWith('.ivoraige-updates-'))
    const { revision } = (await invoke('status')).installed
    assert.equal(await readFile(join(profile, folder, 'tray.hint'), 'utf8'), '0000' + revision + '0')
  }
  if (variant === 'desktop') {
    // Pair with the actual installed owner's loopback API. A browser can
    // request missing views but cannot downgrade desktop to Web.
    const response = JSON.parse(run(join(dir(restored), 'node.exe'), ['--input-type=module', '-e', [
      "import { launch } from './src/launch.mjs'",
      'process.env.IVORAIGE_CHANNEL_ROOT = process.cwd()',
      "process.env.IVORAIGE_CHANNEL_VARIANT = 'desktop'",
      'const host = await launch({ open: false, port: 0 })',
      'try {',
      "  const headers = { Origin: host.url, 'Content-Type': 'application/json' }",
      "  const session = await fetch(host.url + '/api/host/session', { method: 'POST', headers,",
      '    body: JSON.stringify({ credential: host.app.host.browserBootstrap().credential }) })',
      "  headers.Cookie = session.headers.get('set-cookie').split(';')[0]",
      "  headers['X-Ivoraige-CSRF'] = (await session.json()).csrfToken",
      "  const url = host.url + '/api/desktop-updates'",
      "  const result = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ action: 'web' }) })",
      '  const state = await (await fetch(url, { headers })).json()',
      '  console.log(JSON.stringify({ status: result.status, variant: state.variant, phase: state.phase }))',
      '} finally { await host.close() }',
    ].join('\n')], join(dir(restored), 'app')))
    assert.deepEqual(response, { status: 400, variant: 'desktop', phase: 'idle' })
    console.log('Paired installed desktop rejected a Web replacement via HTTP')
  }
  assert.deepEqual(host(restored), { adapters: ['txt', 'markdown'], mcp: false })
  checkTranslation()
  console.log('Tray translation recovered via stable CLI after upgrade, rollback and reinstall')
  await invoke('uninstall')
  await checkData()
  console.log('Rollback, foreign file protection, uninstall, reinstall and existing store passed', variant)
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
