import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { runPublicLauncher, smokePublicShellLaunchers, startServer, stopLiveServers } from '../scripts/smoke-package-process.mjs'

async function fixture(source, run) {
  const dir = await mkdtemp(join(tmpdir(), 'package-server-test-'))
  const cli = join(dir, 'server.mjs')
  const pidFile = join(dir, 'pid')
  await writeFile(cli, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n${source}`)
  try { await run({ dir, cli, pidFile }) }
  finally {
    await stopLiveServers()
    await rm(dir, { recursive: true, force: true })
  }
}

function assertStopped(pid) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
}

test('public package launcher receives Unicode paths and literal shell punctuation', async () => {
  const windows = process.platform === 'win32'
  const dir = await mkdtemp(join(tmpdir(), 'package launcher 中文 & ! '))
  try {
    const bin = join(dir, 'node_modules', '.bin')
    await mkdir(bin, { recursive: true })
    const target = join(dir, 'argv.mjs')
    await writeFile(target, '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))', { mode: 0o700 })
    const launcher = join(bin, windows ? 'ivoraige.cmd' : 'ivoraige')
    if (windows) {
      await writeFile(launcher, '@echo off\r\nnode "%~dp0..\\..\\argv.mjs" %*\r\nexit /b %errorlevel%\r\n')
    } else await symlink(target, launcher)
    const args = ['tray', '--data-dir', join(dir, 'selected 中文 & !'), '--binary', join(dir, 'missing 二进制.exe')]
    const options = { cwd: dir, env: { ...process.env, PATH: dirname(process.execPath) },
      systemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
    const result = runPublicLauncher(launcher, args, options)
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), args)
    if (windows) assert.throws(() => runPublicLauncher(launcher, ['%PATH%'], options), /Unsupported cmd smoke argument/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('portable shell smoke detects dropped arguments before running the entry', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'portable launcher 中文 '))
  try {
    const cwd = join(dir, 'work')
    await mkdir(cwd)
    const target = join(dir, 'launch.mjs')
    await writeFile(target, 'console.error("entry should not run")\n')
    const launcher = join(dir, 'ivoraige.cmd')
    await writeFile(launcher, '@echo off\r\nnode "%~dp0launch.mjs"\r\nexit /b %errorlevel%\r\n')
    await assert.rejects(smokePublicShellLaunchers({ executable: launcher, nodeEntry: target,
      cwd, nodeDirectory: dirname(process.execPath) }), error => {
      assert.match(error.message, /must deliver the exact command and arguments/)
      assert.doesNotMatch(error.message, /entry should not run/)
      return true
    })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('public launcher smoke validates help and binary rejection without opening a data domain', async () => {
  const windows = process.platform === 'win32'
  const dir = await mkdtemp(join(tmpdir(), 'shell smoke 中文 '))
  try {
    const cwd = join(dir, 'work')
    await mkdir(cwd)
    const sourceCli = join(import.meta.dirname, '..', 'src', 'cli.mjs')
    const launcher = join(dir, windows ? 'ivoraige.cmd' : 'ivoraige')
    let nodeEntry = sourceCli
    if (windows) {
      await writeFile(launcher, '@echo off\r\nnode "%IVORAIGE_SMOKE_EXPECTED_ENTRY%" %*\r\nexit /b %errorlevel%\r\n')
    } else {
      nodeEntry = join(dir, 'entry.mjs')
      await writeFile(nodeEntry, `#!/usr/bin/env node\nimport { runCli } from ${JSON.stringify(pathToFileURL(sourceCli).href)}\n` +
        'process.exitCode = await runCli()\n', { mode: 0o700 })
      await symlink(nodeEntry, launcher)
    }
    await smokePublicShellLaunchers({ executable: launcher, nodeEntry, cwd,
      nodeDirectory: dirname(process.execPath) })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('normal close waits for packaged server exit', async () => {
  await fixture("console.log('http://127.0.0.1:12345'); setInterval(() => {}, 1000)", async ({ dir, cli, pidFile }) => {
    const server = await startServer(cli, dir, 'store', 'settings')
    assert.equal(server.url, 'http://127.0.0.1:12345')
    const pid = Number(await readFile(pidFile, 'utf8'))
    await server.close()
    assertStopped(pid)
  })
})

test('startup timeout reaps an unresponsive packaged server', async () => {
  await fixture('setInterval(() => {}, 1000)', async ({ dir, cli, pidFile }) => {
    await assert.rejects(startServer(cli, dir, 'store', 'settings', 2_000), /timed out/)
    // Under heavy load the timeout may fire before the child executes JS.
    const pid = await readFile(pidFile, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (pid !== null) assertStopped(Number(pid))
  })
})

test('startup exit reports failure without leaving a child', async () => {
  await fixture("console.error('startup failed'); process.exit(7)", async ({ dir, cli, pidFile }) => {
    await assert.rejects(startServer(cli, dir, 'store', 'settings'), /exited 7: startup failed/)
    assertStopped(Number(await readFile(pidFile, 'utf8')))
  })
})

test('close escalates to SIGKILL if SIGTERM is ignored', async () => {
  await fixture("process.on('SIGTERM', () => {}); console.log('http://127.0.0.1:12345'); setInterval(() => {}, 1000)", async ({ dir, cli, pidFile }) => {
    const server = await startServer(cli, dir, 'store', 'settings')
    const pid = Number(await readFile(pidFile, 'utf8'))
    await server.close(100)
    assertStopped(pid)
  })
})
