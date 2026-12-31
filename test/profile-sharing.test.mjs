import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, access, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { bootModelSettings, bootProfile, ensureProfile } from '../src/model-settings.mjs'
import { AppBoot } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import { pluginCatalog } from '../src/plugin-catalog.mjs'
import { managePlugins, parsePluginOptions, resolvePnpm } from '../src/plugin-install.mjs'
import { acquireProfile } from '../src/plugin-profile.mjs'

test('different stores share prepared settings; package writer remains excluded', async t => {
  const root = await mkdtemp(join(tmpdir(), 'profile-sharing-'))
  const settingsDir = join(root, 'settings')
  // The unissued 0.1.0 Windows candidate only had the managed settings bundle.
  AppBoot.initProfile(settingsDir, ['ivoraige-model-settings'])
  const apps = []
  t.after(async () => { for (const app of apps) await app.dispose(); await rm(root, { recursive: true, force: true }) })
  apps.push(await createApp({ store: join(root, 'a.sqlite'), settingsDir }))
  apps.push(await createApp({ store: join(root, 'b.sqlite'), settingsDir }))
  for (const app of apps) {
    assert.ok(app.parse.listFormats().includes('md'))
    const { plugins } = await app.operations.invoke('pluginList')
    assert.equal(plugins.find(item => item.id === 'markdown').ready, true)
    assert.equal((await app.parse.parse({ format: 'md', content: '# Profile Markdown\n' })).format, 'md')
    assert.equal((await app.parse.parse({ format: 'txt', content: 'Core text.' })).format, 'txt')
  }
  const profile = AppBoot.readProfileManifest('dsh', settingsDir)
  assert.deepEqual(profile.dependencies, {})
  await assert.rejects(access(join(settingsDir, 'node_modules', 'ivoraige-builtin-sources')), { code: 'ENOENT' })
  await assert.rejects(acquireProfile(settingsDir), error => error.code === 'CONFLICT' && /Settings profile/.test(error.message))
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { acquireProfile } from ${JSON.stringify(new URL('../src/plugin-profile.mjs', import.meta.url).href)}; try { const lease = await acquireProfile(${JSON.stringify(settingsDir)}); lease.release(); process.exitCode = 2 } catch (error) { console.log(error.code) }`], { encoding: 'utf8', timeout: 5000 })
  assert.equal(child.status, 0)
  assert.match(child.stdout, /CONFLICT/)
  assert.match((await managePlugins({ directory: settingsDir, action: 'list' })).observation, /read-only/)
  await apps.pop().dispose()
  await assert.rejects(acquireProfile(settingsDir), { code: 'CONFLICT' })
  await apps.pop().dispose()
  const lease = await acquireProfile(settingsDir)
  lease.release()
  const reopened = await createApp({ store: join(root, 'a.sqlite'), settingsDir })
  apps.push(reopened)
  assert.equal((await reopened.parse.parse({ format: 'md', content: '# Restarted\n' })).format, 'md')
  assert.equal((await reopened.parse.parse({ format: 'txt', content: 'Still here.' })).format, 'txt')
  assert.deepEqual(AppBoot.readProfileManifest('dsh', settingsDir), profile)
  // A disabled Loader row must not be resurrected by a second registration.
  await apps.pop().dispose()
  const patch = join(settingsDir, 'cordis.patch.yml')
  await writeFile(patch, JSON.stringify([{ id: 'ivoraige-markdown-source', disabled: true }]))
  const disabled = await createApp({ settingsDir })
  apps.push(disabled)
  assert.deepEqual(disabled.parse.listFormats(), ['txt'])
  const { plugins } = await disabled.operations.invoke('capabilities')
  const md = plugins.find(entry => entry.id === 'markdown')
  assert.deepEqual([md.installed, md.enabled, md.active, md.ready, md.actions], [true, false, false, false, []])
  await assert.rejects(disabled.parse.parse({ adapterId: 'markdown', content: '# Hidden' }), { code: 'COMPONENT_MISSING' })
})

test('a prepared profile without the source template reports repair and keeps TXT', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-partial-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await ensureProfile(directory)
  const manifest = AppBoot.readProfileManifest('dsh', directory)
  AppBoot.writeProfileBundles(directory, manifest, ['ivoraige-model-settings'])
  const warnings = []
  t.mock.method(process.stderr, 'write', value => { warnings.push(String(value)); return true })
  const app = await bootProfile({ directory, prepared: true })
  try {
    assert.match(warnings.join(''), /Repair .*Markdown/)
    const parser = app.ctx.get('ivoraige.parse')
    assert.deepEqual(parser.listFormats(), ['txt'])
    const catalog = await pluginCatalog({}, null, parser)
    assert.equal(catalog.find(item => item.id === 'markdown').unavailableCode, 'missing-template')
  } finally { await app.dispose() }
})

test('fresh settings use the program template and keep synthetic credentials in the profile', async t => {
  const root = await mkdtemp(join(tmpdir(), 'profile-template-'))
  const directory = join(root, 'settings')
  let boot
  t.after(async () => { await boot?.dispose(); await rm(root, { recursive: true, force: true }) })
  boot = await bootModelSettings({ directory })
  const layers = AppBoot.loadProfileDirectory('dsh', directory, fileURLToPath(new URL('../package.json', import.meta.url))).layers
  const model = layers.find(layer => layer.packageName === 'ivoraige-model-settings')
  assert.equal(model?.packageDir, join(fileURLToPath(new URL('../node_modules/', import.meta.url)), 'ivoraige-model-settings'))
  await assert.rejects(access(join(directory, 'node_modules', 'ivoraige-model-settings')), { code: 'ENOENT' })
  const credentialsPath = join(directory, '.credentials.yaml')
  const credentialEntry = boot.ctx.get('configEditor').configuration()
    .find(row => row.entry.options.id === 'credentials')
  assert.ok(credentialEntry, 'the profile editor sees the program-owned credentials entry')
  await boot.ctx.credentials.set('IVORAIGE_PR17B_FIXTURE', 'synthetic-only-value')
  assert.match(await readFile(credentialsPath, 'utf8'), /synthetic-only-value/)
  await boot.dispose()
  boot = await bootModelSettings({ directory })
  assert.equal((await boot.ctx.credentials.describe('IVORAIGE_PR17B_FIXTURE')).configured, true)
  assert.ok(boot.ctx.get('configEditor').configuration()
    .some(row => row.entry.options.id === 'credentials'))
  await assert.rejects(access(join(directory, 'node_modules', 'ivoraige-model-settings')), { code: 'ENOENT' })
})

test('list never creates a missing profile, and CLI cannot override operation fields', async t => {
  const root = await mkdtemp(join(tmpdir(), 'profile-list-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'absent')
  assert.deepEqual((await managePlugins({ directory, action: 'list' })).plugins, [])
  await assert.rejects(access(directory), { code: 'ENOENT' })
  for (const key of ['action', 'directory', 'name', 'packageDirectory', 'pnpmCommand', 'signal', 'delivery', 'beforeChange'])
    assert.throws(() => parsePluginOptions(JSON.stringify({ [key]: 'x' })), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual(parsePluginOptions('{"storePath":"x","config":{}}'), { storePath: 'x', config: {} })
  await assert.rejects(resolvePnpm(join(root, 'missing-pnpm')), { code: 'COMPONENT_MISSING' })
})

// Explicitly remove global executable discovery: the locked package supplies pnpm.
test('pnpm development dependency works without a global executable', async () => {
  const oldPath = process.env.PATH
  try {
    process.env.PATH = ''
    const resolved = await resolvePnpm()
    assert.equal(resolved.command, process.execPath)
    const manifest = new URL(import.meta.resolve('pnpm'))
    const { bin } = JSON.parse(await readFile(manifest, 'utf8'))
    assert.equal(resolved.prefix[0], fileURLToPath(new URL(bin.pnpm, manifest)))
    const { execFileSync } = await import('node:child_process')
    assert.equal(execFileSync(resolved.command, [...resolved.prefix, '--version'], { encoding: 'utf8' }).trim(), '11.29.1')
  } finally { process.env.PATH = oldPath }
})


for (const initialized of [false, true]) test(`concurrent processes share ${initialized ? 'initialized' : 'empty'} profile`, { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'profile-parallel-'))
  const settingsDir = join(root, 'settings')
  const children = []
  t.after(async () => { for (const child of children) child.kill(); await rm(root, { recursive: true, force: true }) })
  if (initialized) {
    const app = await createApp({ store: join(root, 'init.sqlite'), settingsDir })
    await app.dispose()
  }
  const script = `import { createApp } from ${JSON.stringify(new URL('../src/app.mjs', import.meta.url).href)};
    process.send('ready');
    process.once('message', async () => {
      try {
        const app = await createApp({ store: process.argv[1], settingsDir: process.argv[2] });
        process.send('started');
        process.once('message', async () => { await app.dispose(); process.disconnect(); });
      } catch (error) { console.error(error); process.exit(1); }
    });`
  const ready = [], started = [], exited = []
  for (let i = 0; i < 4; i++) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, join(root, `${i}.sqlite`), settingsDir], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    children.push(child)
    let stderr = ''
    child.stderr.on('data', data => { stderr += data })
    ready.push(new Promise(resolve => child.on('message', message => { if (message === 'ready') resolve() })))
    started.push(new Promise((resolve, reject) => {
      child.on('message', message => { if (message === 'started') resolve() })
      child.on('exit', code => { if (code !== 0) reject(new Error(stderr)) })
    }))
    exited.push(new Promise(resolve => child.on('exit', code => resolve({ code, stderr }))))
  }
  await Promise.all(ready)
  for (const child of children) child.send('start')
  await Promise.all(started)
  await assert.rejects(acquireProfile(settingsDir), { code: 'CONFLICT' })
  for (const child of children) child.send('close')
  for (const result of await Promise.all(exited)) assert.equal(result.code, 0, result.stderr)
})
