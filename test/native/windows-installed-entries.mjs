// SPDX-License-Identifier: MIT
// On Windows, exercise the release GUI and console binaries without showing a
// window, contacting Windows Installer, or modifying the registry or user data.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mcpConfiguration } from '../../src/mcp-configuration.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64' || process.argv.length !== 3)
  throw new Error('Run on Windows x64 with the directory containing both release launchers.')

const binaries = resolve(process.argv[2])
const cwd = await realpath(await mkdtemp(join(tmpdir(), 'ivoraige 启动 ')))
const root = join(cwd, '自选位置', 'bin')
const data = join(cwd, '独立 数据')
const profile = join(cwd, '用户 本地')
const command = join(root, 'ivoraige-cli.exe')
const pathCommand = join(root, 'bin', 'ivoraige.exe')
const gui = join(root, 'ivoraige.exe')
const receipt = join(root, 'maintenance', 'installation.json')
const store = join(data, 'store.sqlite')
const registryRoot = join(cwd, '宿主')
const installId = randomUUID()
const args = ['中文 路径', '', 'literal"quotes', 'last slash\\', 'A&B | %PATH%']
const input = Buffer.from('one\r\n二\u0000\u001a\n')
const probe = `
  import { readFileSync } from 'node:fs'
  import { basename } from 'node:path'
  const e = process.env
  process.stdout.write(readFileSync(0))
  process.stderr.write(JSON.stringify({
    args: process.argv.slice(2), script: basename(process.argv[1]), cwd: process.cwd(),
    app: e.IVORAIGE_APP_ROOT, root: e.IVORAIGE_INSTALL_ROOT, data: e.IVORAIGE_DATA_DIR,
    revision: e.IVORAIGE_INSTALL_REVISION, state: JSON.parse(e.IVORAIGE_INSTALL_STATE),
    leaked: ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'IVORAIGE_STORE',
      'IVORAIGE_CHANNEL_ROOT', 'IVORAIGE_CHANNEL_VARIANT'].filter(key => key in e),
  }))
  process.exitCode = 23
`

async function stage(version, scope) {
  const active = { version, id: version + '-123456789abc', entries: { web: false, desktop: true, tray: false } }
  const state = { product: 'ivoraige', format: 2, scope, installId, revision: randomUUID(), active }
  const path = join(root, 'versions', active.id)
  const app = join(path, 'app')
  await mkdir(join(app, 'src'), { recursive: true })
  await mkdir(join(path, 'runtime'))
  for (const name of ['cli.mjs', 'windows-launch.mjs', 'mcp.mjs'])
    await writeFile(join(app, 'src', name), probe)
  const runtime = join(path, 'runtime', 'node.exe')
  await link(process.execPath, runtime).catch(() => copyFile(process.execPath, runtime))
  // Unrelated maintenance metadata cannot override per-user data or reach Node.
  await writeFile(receipt, JSON.stringify({ ...state, dataDir: root, command: 'unused' }))
  return { state, app, revision: state.revision }
}

function run(exe, argv, directory = data) {
  const env = { ...process.env, LOCALAPPDATA: profile,
    NODE_OPTIONS: '--not-a-node-option', NODE_PATH: root, NODE_COMPILE_CACHE: root,
    IVORAIGE_STORE: root, IVORAIGE_CHANNEL_ROOT: root, IVORAIGE_CHANNEL_VARIANT: 'core',
    IVORAIGE_APP_ROOT: cwd, IVORAIGE_INSTALL_ROOT: cwd, IVORAIGE_INSTALL_STATE: '{}',
    IVORAIGE_INSTALL_REVISION: 'stale' }
  if (directory === null) delete env.IVORAIGE_DATA_DIR
  else env.IVORAIGE_DATA_DIR = directory
  const result = spawnSync(exe, argv, { cwd, windowsHide: true, timeout: 15000, input, env })
  assert.ifError(result.error)
  return result
}

function check(exe, argv, expected, directory) {
  const { status, stdout, stderr } = run(exe, argv, directory)
  assert.equal(status, 23, stderr.toString())
  assert.deepEqual(stdout, input)
  assert.deepEqual(JSON.parse(stderr.toString()), {
    args: argv, script: exe === gui ? 'windows-launch.mjs' : 'cli.mjs', cwd, root,
    data: directory === null ? join(profile, 'ivoraige') : data, ...expected, leaked: [],
  })
}

try {
  await mkdir(join(root, 'bin'), { recursive: true })
  await mkdir(join(root, 'maintenance'))
  await copyFile(join(binaries, 'ivoraige-cli.exe'), command)
  await copyFile(command, pathCommand)
  await copyFile(join(binaries, 'ivoraige.exe'), gui)
  const first = await stage('0.1.0', 'user')
  for (const exe of [command, pathCommand, gui]) check(exe, args, first)
  const config = await mcpConfiguration(store, { folder: first.app, registryRoot })
  const client = config.mcpServers.ivoraige
  assert.equal(client.command, command)
  assert.deepEqual(client.args, ['mcp', '--stdio', '--store', store, '--registry-root', registryRoot])
  check(client.command, client.args, first)
  // JSON numbers have more than one equivalent spelling. Copying the client
  // configuration and then invoking that same executable must agree.
  for (const number of ['2.0', '2e0']) {
    await writeFile(receipt, JSON.stringify(first.state).replace('"format":2', '"format":' + number))
    assert.deepEqual(await mcpConfiguration(store, { folder: first.app, registryRoot }), config)
    check(client.command, client.args, first)
  }
  // The tray observes the maintenance directory. Seeing a pending journal
  // must block new program launches without invalidating a read-only probe.
  const journal = join(root, 'maintenance/change.json')
  await writeFile(journal, '{}')
  const probe = run(gui, ['--tray-state'])
  assert.equal(probe.status, 0, probe.stderr.toString())
  assert.deepEqual(JSON.parse(probe.stdout), first.state)
  assert.equal(run(command, args).status, 1)
  await rm(journal)
  const next = await stage('0.1.1', 'user')
  check(client.command, client.args, next)
  await assert.rejects(mcpConfiguration(store, { folder: first.app, registryRoot }), { code: 'COMPONENT_MISSING' })
  const machine = await stage('0.1.2', 'machine')
  check(gui, args, machine, null)
  check(pathCommand, args, machine)
  assert.equal(run(command, args, 'relative').status, 1)
  await writeFile(receipt, JSON.stringify({ ...machine.state, active: { ...machine.state.active, entries: [false, true, false] } }))
  assert.equal(run(command, args).status, 1)
  for (const id of ['../other', '0.1.2-aaaaaaaaaaaa']) {
    await writeFile(receipt, JSON.stringify({ ...machine.state, active: { ...machine.state.active, id } }))
    const result = run(command, args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout.length, 0)
    assert.match(result.stderr.toString(), /repair/i)
  }
  console.log('Windows launchers passed: GUI, console, PATH, streams, data scopes and stable MCP configuration.')
} finally {
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}
