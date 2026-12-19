import assert from 'node:assert/strict'
import { syncBuiltinESMExports } from 'node:module'
import childProcess, { spawnSync } from 'node:child_process'
import fs, { copyFile, cp, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { shellDomain } from '../scripts/shell-domain.mjs'
import { hostNativeFiles } from '../src/host-artifacts.mjs'
import { shellKey, windowsShellPath } from '../src/host-notification.mjs'

const repository = resolve(import.meta.dirname, '..')
const windowsX64 = process.platform === 'win32' && process.arch === 'x64'
const publicEntries = ['src/cli.mjs', 'src/launch.mjs']
const capture = 'data:text/javascript,' + encodeURIComponent(`
  import childProcess from 'node:child_process'
  import { syncBuiltinESMExports } from 'node:module'
  import { resolve } from 'node:path'
  childProcess.spawnSync = (command, args, options) => {
    const { IVORAIGE_APP_ROOT: appRoot, IVORAIGE_DESKTOP_APP_ROOT: desktopRoot,
      IVORAIGE_DESKTOP_KEY: key, IVORAIGE_DESKTOP_NODE: desktopNode } = options.env ?? {}
    console.log(JSON.stringify({ command, args, key, cwd: options.cwd, appRoot: appRoot && resolve(appRoot),
      desktopRoot: desktopRoot && resolve(desktopRoot), desktopNode }))
    return { status: 0 }
  }
  childProcess.spawn = () => { throw new Error('Unexpected asynchronous launch in the shell-domain fixture') }
  syncBuiltinESMExports()
`)

async function fixture(t) {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'ivoraige-shell-domain-'))
  assert.equal(dirname(await realpath(root)), temp)
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

function launcher(entry, cwd, args, appRoot = repository) {
  return spawnSync(process.execPath, ['--import', capture, join(appRoot, entry), ...args], {
    cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true,
    env: { ...process.env, IVORAIGE_DATA_DIR: join(cwd, 'default'), IVORAIGE_DESKTOP_KEY: 'inherited',
      IVORAIGE_APP_ROOT: join(cwd, 'inherited app'), IVORAIGE_DESKTOP_APP_ROOT: join(cwd, 'inherited desktop'),
      IVORAIGE_DESKTOP_NODE: join(cwd, 'inherited node.exe') },
  })
}

test('optional entry cancellation never exposes a caller-supplied abort reason', async () => {
  const { runCli } = await import('../src/cli.mjs')
  for (const name of ['desktop', 'tray']) {
    let text = ''
    const code = await runCli([name], { signal: AbortSignal.abort(new Error('private abort reason')),
      stderr: { write(value) { text += value } } })
    assert.equal(code, 5)
    assert.doesNotMatch(text, /private abort reason/)
  }
})

test('cancelling during directory resolution never creates an optional process',
  { skip: !windowsX64 }, async t => {
    const { runCli } = await import('../src/cli.mjs')
    const root = await fixture(t)
    const file = join(root, 'fixture.exe')
    await writeFile(file, '')
    const original = fs.realpath
    let controller, starts = 0
    const resolvePath = t.mock.method(fs, 'realpath', async name => {
      const resolved = await original(name)
      if (name === root) controller.abort()
      return resolved
    })
    const unexpected = () => { starts++; throw new Error('Unexpected process launch') }
    const run = t.mock.method(childProcess, 'spawnSync', unexpected)
    const detach = t.mock.method(childProcess, 'spawn', unexpected)
    syncBuiltinESMExports()
    try {
      for (const args of [['desktop'], ['tray', '--smoke'], ['tray']]) {
        controller = new AbortController()
        const code = await runCli([...args, '--binary', file, '--data-dir', root], {
          signal: controller.signal, stderr: { write() {} },
        })
        assert.equal(controller.signal.aborted, true)
        assert.equal(starts, 0)
        assert.equal(code, 5)
      }
    } finally {
      resolvePath.mock.restore()
      run.mock.restore()
      detach.mock.restore()
      syncBuiltinESMExports()
    }
  })

test('shell-domain resolution leaves a missing directory tree absent', async t => {
  const root = await fixture(t)
  await assert.rejects(shellDomain(''), /Select a data directory/)
  const dataDir = join(root, 'missing', 'nested')
  assert.deepEqual(await shellDomain(dataDir), { dataDir, key: shellKey(dataDir) })
  assert.deepEqual(await readdir(root), [])
})

test('shell-domain aliases share the canonical key and separate directories have different keys', async t => {
  const root = await fixture(t)
  const first = join(root, 'First')
  const second = join(root, 'Second')
  const alias = join(root, 'Alias')
  await Promise.all([mkdir(first), mkdir(second)])
  await symlink(first, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const dataDir = await realpath(first)
  assert.deepEqual(await shellDomain(alias), { dataDir, key: shellKey(dataDir) })
  assert.deepEqual(await shellDomain(join(alias, 'missing')), await shellDomain(join(dataDir, 'missing')))
  assert.notEqual((await shellDomain(second)).key, shellKey(dataDir))
  if (process.platform === 'win32') {
    const variant = join(root, 'first')
    const equivalent = await realpath(variant).catch(() => undefined)
    if (equivalent === dataDir) assert.deepEqual(await shellDomain(variant), await shellDomain(first))
  }
  assert.deepEqual(await readdir(first), [])
  assert.deepEqual(await readdir(second), [])
})

test('Windows session hints preserve case-sensitive siblings under otherwise insensitive parents', () => {
  assert.equal(windowsShellPath('C:\\Users\\First\\DATA', '010'), 'c:\\users\\First\\data')
  assert.equal(windowsShellPath('C:\\Users\\Second\\DATA', '011'), 'c:\\users\\Second\\DATA')
  assert.notEqual(windowsShellPath('C:\\Users\\Mixed', '01'), windowsShellPath('C:\\Users\\mixed', '01'))
  for (const bad of [undefined, '', '0', '001', '02', '0\n'])
    assert.throws(() => windowsShellPath('C:\\Users\\Mixed', bad), /case rules/)
})

test('a tray opened before creation keeps the owner wake-up key for the same directory',
  { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t)
  const selected = join(root, 'Data', 'Directory')
  const created = join(root, 'data', 'directory')
  const tray = await shellDomain(selected)
  assert.deepEqual(await readdir(root), [])
  await mkdir(created, { recursive: true })
  const owner = await shellDomain(created)
  if (await realpath(selected).catch(() => undefined) === owner.dataDir) {
    assert.equal(tray.key, owner.key)
    assert.equal((await shellDomain(selected, tray.key)).key, owner.key)
  } else {
    await mkdir(selected, { recursive: true })
    assert.notEqual((await shellDomain(selected)).key, owner.key)
  }
})

test('desktop launcher normalizes native arguments for a binary and Cargo', async t => {
  const root = await fixture(t)
  const binary = join(root, 'fixture-desktop.exe')
  const explicit = join(root, 'selected')
  for (const args of [
    ['--data-dir', 'selected', '--settings', '--binary', binary],
    ['--binary', binary, '--settings', '--data-dir', 'selected'],
  ]) {
    const fromBinary = launcher('scripts/desktop.mjs', root, args)
    assert.equal(fromBinary.status, 0, fromBinary.stderr)
    assert.deepEqual(JSON.parse(fromBinary.stdout),
      { command: binary, args: ['--settings', '--data-dir', explicit], key: shellKey(explicit),
        appRoot: repository, desktopRoot: repository, desktopNode: process.execPath })
  }
  const fallback = join(root, 'default')
  const fromCargo = launcher('scripts/desktop.mjs', root, ['--settings'])
  assert.equal(fromCargo.status, 0, fromCargo.stderr)
  assert.deepEqual(JSON.parse(fromCargo.stdout), {
    command: 'cargo',
    args: ['run', '--locked', '--manifest-path', join(repository, 'desktop/Cargo.toml'), '--', '--settings', '--data-dir', fallback],
    key: shellKey(fallback),
    appRoot: repository, desktopRoot: repository, desktopNode: process.execPath,
  })
  for (const args of [
    ['--unknown'], ['--settings', '--settings'], ['--data-dir'], ['--data-dir', '--settings'],
    ['--data-dir', 'first', '--data-dir', 'second'], ['--binary'], ['--binary', '--settings'],
    ['--binary', 'first', '--binary', 'second'],
  ]) {
    const result = launcher('scripts/desktop.mjs', root, args)
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, /Usage:|--binary requires the path/)
    assert.equal(result.stdout, '')
  }
  assert.deepEqual(await readdir(root), [])
})

test('tray smoke forwards the same canonical directory and prompt key', { skip: !windowsX64 }, async t => {
  const root = await fixture(t)
  const binary = join(root, 'fixture-tray.exe')
  const dataDir = join(root, 'selected')
  // A placeholder file and the imported spawn capture keep this test free of native windows.
  await writeFile(binary, '')
  const result = launcher('scripts/tray.mjs', root, ['--binary', binary, '--data-dir', 'selected', '--smoke'])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    command: await realpath(binary),
    args: [process.execPath, join(repository, 'tray/bridge.mjs'), dataDir, '', shellKey(dataDir), 'smoke'],
    cwd: repository, appRoot: repository,
  })
  assert.deepEqual(await readdir(root), ['fixture-tray.exe'])
})

test('public desktop and tray help and argument errors have no launch or data side effects', async t => {
  const root = await fixture(t)
  await writeFile(join(root, 'fixture.exe'), '')
  await writeFile(join(root, 'fixture.txt'), '')
  await mkdir(join(root, 'directory.exe'))
  for (const entry of publicEntries) {
    for (const command of ['desktop', 'tray']) {
      const help = launcher(entry, root, [command, '--help'])
      assert.equal(help.status, 0, help.stderr)
      assert.equal(help.stderr, '')
      assert.match(help.stdout.trim(), new RegExp(`^Usage: ivoraige ${command} --binary .*\\(Windows x64\\)$`))
      for (const [args, message] of [
        [[command], windowsX64 ? /--binary requires/ : /Windows x64/],
        [[command, '--binary', '--data-dir', 'selected'], /Usage:|--binary requires/],
        [[command, '--binary', 'missing.exe', '--data-dir', 'selected'], windowsX64 ? /existing \.exe file/ : /Windows x64/],
        [[command, '--binary', 'fixture.txt', '--data-dir', 'selected'], windowsX64 ? /existing \.exe file/ : /Windows x64/],
        [[command, '--binary', 'directory.exe', '--data-dir', 'selected'], windowsX64 ? /existing \.exe file/ : /Windows x64/],
        [[command, '--binary', 'fixture.exe', '--store', 'store.sqlite', '--data-dir', 'selected'], /Usage:/],
        [['--store', 'store.sqlite', command, '--data-dir', 'selected'], /Unknown option --data-dir/],
      ]) {
        const result = launcher(entry, root, args)
        assert.equal(result.status, 2, `${entry} ${args.join(' ')}: ${result.stderr}`)
        assert.equal(result.stdout, '')
        assert.match(result.stderr, message)
      }
    }
    const smoke = launcher(entry, root, ['tray', '--binary', 'fixture.exe', '--smoke'])
    assert.equal(smoke.status, 2, smoke.stderr)
    assert.equal(smoke.stdout, '')
    assert.match(smoke.stderr, /--smoke requires an explicit isolated --data-dir/)
    const desktop = launcher(entry, root, ['tray', '--binary', 'fixture.exe', '--desktop-binary', 'fixture.txt'])
    assert.equal(desktop.status, 2, desktop.stderr)
    assert.equal(desktop.stdout, '')
    assert.match(desktop.stderr, windowsX64 ? /--desktop-binary must point to an existing \.exe file/ : /Windows x64/)
  }
  assert.deepEqual((await readdir(root)).sort(), ['directory.exe', 'fixture.exe', 'fixture.txt'])
})

test('public Windows entries resolve a relocated application and forward Unicode native arguments',
  { skip: !windowsX64 }, async t => {
    const root = await fixture(t)
    const app = join(root, '安装 目录')
    const cwd = join(root, '调用 目录')
    // A relocated Windows installation ships the addon. The separate icon-only
    // launcher is exercised without it in native/tray-pairing-windows.mjs.
    const files = ['package.json', 'scripts/desktop.mjs', 'scripts/shell-domain.mjs', 'scripts/tray.mjs',
      'tray/bridge.mjs', ...hostNativeFiles()]
    const directories = new Set(['dist/web', 'node_modules', ...files.map(file => dirname(file))])
    await Promise.all([...directories].map(dir => mkdir(join(app, dir), { recursive: true })))
    await mkdir(cwd)
    await Promise.all([
      cp(join(repository, 'src'), join(app, 'src'), { recursive: true }),
      ...['semver', 'zod'].map(name => cp(join(repository, 'node_modules', name), join(app, 'node_modules', name),
        { recursive: true, dereference: true })),
      ...files.map(file => copyFile(join(repository, file), join(app, file))),
      ...['dist/web/index.html', 'dist/web/app.js', 'dist/web/app.css'].map(file => writeFile(join(app, file), 'fixture')),
    ])
    const desktopName = '桌面 程序.exe', trayName = '托盘 程序.exe', selected = '数据 目录'
    await Promise.all([desktopName, trayName].map(file => writeFile(join(cwd, file), '')))
    const dataDir = join(cwd, selected)
    const key = shellKey(dataDir)
    const fallback = join(cwd, 'default')
    const desktopBinary = await realpath(join(cwd, desktopName))
    const trayBinary = await realpath(join(cwd, trayName))
    for (const entry of publicEntries) {
      for (const [options, args, target] of [
        [['--data-dir', selected, '--settings'], ['--settings', '--data-dir', dataDir], dataDir],
        [[], ['--data-dir', fallback], fallback],
      ]) {
        const desktop = launcher(entry, cwd, ['desktop', ...options, '--binary', desktopName], app)
        assert.equal(desktop.status, 0, desktop.stderr)
        assert.deepEqual(JSON.parse(desktop.stdout), {
          command: desktopBinary, args, key: shellKey(target),
          appRoot: app, desktopRoot: app, desktopNode: process.execPath,
        })
      }
      for (const desktopArgs of [[], ['--desktop-binary', desktopName]]) {
        const tray = launcher(entry, cwd, ['tray', '--smoke', '--binary', trayName, '--data-dir', selected, ...desktopArgs], app)
        assert.equal(tray.status, 0, tray.stderr)
        assert.deepEqual(JSON.parse(tray.stdout), {
          command: trayBinary, cwd: app, appRoot: app,
          args: [process.execPath, join(app, 'tray/bridge.mjs'), dataDir,
            desktopArgs.length ? desktopBinary : '', key, 'smoke'],
        })
      }
    }
    await writeFile(join(app, 'dist/web/app.css'), '')
    const unavailable = launcher('src/cli.mjs', cwd, ['desktop', '--binary', desktopName], app)
    assert.notEqual(unavailable.status, 0)
    assert.match(unavailable.stderr, /matching Web workbench/)
    assert.equal(unavailable.stdout, '')
    const noDesktop = launcher('tray/bridge.mjs', cwd, ['workbench', dataDir, ''], app)
    assert.equal(noDesktop.status, 0, noDesktop.stderr)
    assert.equal(noDesktop.stdout.trim(), 'no-desktop')
    assert.deepEqual((await readdir(cwd)).sort(), [desktopName, trayName].sort())
  })
