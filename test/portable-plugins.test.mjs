import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { checkArchivePlugins } from '../scripts/verify-release.mjs'
import { stagePluginTool } from '../scripts/portable-plugins.mjs'

test('private pnpm installs and removes a local plugin without system tools or the checkout', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ivoraige-plugin-tool-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  // TEMP can be an alias (macOS /var or a Windows short name). Exercise that
  // case everywhere and use one physical root for resolution and both pnpm runs.
  const target = join(temp, 'target'), alias = join(temp, 'alias')
  await mkdir(target)
  await symlink(target, alias, 'junction')
  const dir = await realpath(alias)
  const root = resolve(import.meta.dirname, '..')
  const app = join(dir, 'app')
  await stagePluginTool(app)
  const tool = join(app, 'node_modules/pnpm')
  const require = createRequire(join(app, 'src/plugin-install.mjs'))
  assert.equal(require.resolve('pnpm'), join(tool, 'package.json'))
  const pkg = require('pnpm')
  assert.equal(pkg.version, '11.29.1')
  const members = (await readdir(join(app, 'node_modules'), { recursive: true, withFileTypes: true }))
    .filter(entry => !entry.isDirectory()).map(entry => relative(tool, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  assert.deepEqual(members.sort(), ['LICENSE', 'THIRD_PARTY_NOTICES.txt', 'bin/pnpm.mjs', 'dist/pnpm.mjs', 'dist/pnpmrc', 'dist/worker.js', 'package.json'])
  for (const name of members) {
    const source = name === 'THIRD_PARTY_NOTICES.txt'
      ? join(root, 'scripts/licenses/0.1.0', 'pnpm-' + pkg.version + '.txt')
      : join(root, 'node_modules/pnpm', name)
    assert.deepEqual(await readFile(join(tool, name)), await readFile(source))
  }

  const cwd = join(dir, '插件 profile')
  const source = join(cwd, '.plugin-packages/local')
  await mkdir(source, { recursive: true })
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'test-profile', private: true }))
  await writeFile(join(source, 'package.json'), JSON.stringify({
    name: 'sample-plugin', version: '1.0.0', scripts: { postinstall: 'exit 1' },
  }))
  // Even if a test runner puts TEMP below the checkout, no module outside
  // this isolated application can satisfy pnpm's conditional imports.
  const guard = join(dir, 'isolate.mjs')
  await writeFile(guard, `
    import { registerHooks } from 'node:module'
    import { Socket } from 'node:net'
    Socket.prototype.connect = () => { throw new Error('Unexpected network request') }
    registerHooks({ resolve(specifier, context, next) {
      const result = next(specifier, context)
      if (result.url.startsWith('node:') || result.url.startsWith(new URL('./', import.meta.url).href)) return result
      throw Object.assign(new Error('External dependency: ' + specifier), { code: 'MODULE_NOT_FOUND' })
    } })
  `)
  const env = { PATH: '', USERPROFILE: dir, HOME: dir, LOCALAPPDATA: dir, APPDATA: dir, TMPDIR: dir, TEMP: dir, TMP: dir,
    SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, NODE_DISABLE_COMPILE_CACHE: '1',
    PNPM_HOME: join(cwd, '.plugin-manager/home'), NPM_CONFIG_USERCONFIG: join(cwd, '.plugin-manager/npmrc') }
  const run = (...args) => execFileSync(process.execPath, ['--no-global-search-paths', '--import', pathToFileURL(guard).href,
    join(tool, pkg.bin.pnpm), '--config.offline=true', '--config.ignore-scripts=true', '--config.auto-install-peers=false',
    '--config.dedupe-peer-dependents=false', '--package-import-method=copy', '--store-dir=' + join(cwd, '.plugin-store'),
    '--cache-dir=' + join(cwd, '.plugin-manager/cache'), ...args], { cwd, env, stdio: 'pipe', timeout: 30000, windowsHide: true })
  run('add', 'file:' + source)
  const manifest = join(cwd, 'node_modules/sample-plugin/package.json')
  assert.equal(JSON.parse(await readFile(manifest)).version, '1.0.0')
  run('remove', 'sample-plugin')
  await assert.rejects(readFile(manifest), { code: 'ENOENT' })
})

test('the portable ZIP has the offline tool and its notices, without optional plugins', {
  skip: !['win32', 'darwin'].includes(process.platform) && 'ZIP release verification requires bsdtar',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-plugin-zip-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stage = join(dir, 'stage'), app = join(stage, 'app'), archive = join(dir, 'portable.zip')
  await stagePluginTool(app)
  const check = async () => {
    execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-acf', archive, '-C', stage, '.'], { windowsHide: true })
    await checkArchivePlugins(archive)
  }
  await check()
  for (const [directory, file] of [['plugins', 'mineru/runner.py'], ['sidecars', 'babeldoc/server.py']]) {
    const unwanted = join(app, directory, file)
    await mkdir(dirname(unwanted), { recursive: true })
    await writeFile(unwanted, 'unwanted')
    await assert.rejects(check(), /unexpected portable plugin member/)
    await rm(join(app, directory), { recursive: true })
  }
  const license = join(app, 'node_modules/pnpm/THIRD_PARTY_NOTICES.txt')
  await writeFile(license, 'stale')
  await assert.rejects(check(), /embeds stale node_modules\/pnpm\/THIRD_PARTY_NOTICES\.txt/)
  await rm(license)
  await assert.rejects(check(), /missing app\/node_modules\/pnpm\/THIRD_PARTY_NOTICES\.txt/)
})
