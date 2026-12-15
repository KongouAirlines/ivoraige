// Opt-in. Exercise the real menu and resident transport, without a desktop build.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launch } from '../../src/launch.mjs'
import { shellDomain } from '../../scripts/shell-domain.mjs'

assert.equal(process.platform, 'win32')
const root = await mkdtemp(join(tmpdir(), 'ivoraige-tray-status-'))
process.env.IVORAIGE_HOST_REGISTRY_ROOT = join(root, 'registry')
const { dataDir, key } = await shellDomain(join(root, 'empty'))
const binary = resolve('dist/tray/ivoraige-tray.exe')
const tray = spawn(binary, [process.execPath, resolve('tray/bridge.mjs'), dataDir, '', key,
  'run', 'none', '--tray-only', 'off'], { windowsHide: true, stdio: 'ignore' })
const exited = once(tray, 'exit')
const options = { encoding: 'utf8', windowsHide: true, timeout: 8000 }
function drive(command, ...args) {
  assert.equal(tray.exitCode, null)
  return execFileSync('dist/tray/driver.exe', [String(tray.pid), String(command), ...args], options)
}
function sample(label) {
  const result = drive('sample')
  console.log(label, result.trim())
  return result
}
async function check(label, pattern, ...args) {
  // Read the first popup after a quiet interval. Dismissing an old menu may
  // itself request reconciliation, so never retry a failed state assertion.
  await delay(4000)
  const result = drive(0, ...args)
  console.log(label, result.trim())
  assert.match(result, pattern)
  assert.doesNotMatch(result, /private-name|store\.sqlite|[a-f0-9]{8}-[a-f0-9]{4}-/)
  return result
}
let owner
try {
  await delay(1200)
  const before = sample('icon')
  await delay(5000)
  const after = sample('icon +5s')
  const children = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    '$p = Get-CimInstance Win32_Process -Filter "ParentProcessId=' + tray.pid + '"; @($p).Count'], options)
  assert.equal(Number(children.trim()), 0)
  assert.match(before, /private=/)
  assert.match(after, /private=/)
  assert.equal(await stat(dataDir).catch(() => null), null)
  drive('restore')
  drive('restore')
  await delay(800)
  const empty = drive(0)
  assert.match(empty, /2 \+ 启动后台/)
  assert.doesNotMatch(empty, /HTTP MCP|停止后台|打开工作台/)
  console.log('restored', empty.trim())
  await delay(1800)
  owner = await launch({ dataDir, open: false })
  const generation = owner.generation
  const records = owner.app.records
  const initial = await check('external launch', /9 \+ 开启 HTTP MCP/)
  assert.match(initial, /后台空闲/)
  const item = await records.createImportTask('private-name.txt')
  await check('queued', /运行中 0 · 排队 1/)
  await records.updateTask(item.id, row => ({ ...row, state: 'running' }))
  await owner.app.host.handleControl('shellMcp', { enabled: true })
  const running = await check('running', /运行中 1 · 排队 0/)
  assert.match(running, /10 \+ 关闭 HTTP MCP/)
  drive(10)
  await check('disabled by tray', /9 \+ 开启 HTTP MCP/)
  assert.equal(owner.generation, generation)
  assert.equal(owner.app.host.handleControl('shellStatus').mcp.enabled, false)
  await records.updateTask(item.id, row => ({ ...row, state: 'canceled' }))
  await check('idle', /后台空闲/)
  for (const pair of process.argv.slice(2)) {
    assert.match(pair, /^-?\d+,-?\d+$/)
    console.log('menu at', pair, drive(0, ...pair.split(','), resolve('dist/tray/menu-' + pair + '.png')))
  }
  sample('attached')
  await owner.close()
  owner = undefined
  await check('released', /2 \+ 启动后台/)
  sample('released')
} finally {
  await owner?.close()
  for (let i = 0; i < 45 && tray.exitCode === null; ++i) {
    try { drive('close') } catch { /* window may already be gone */ }
    await delay(1000)
  }
  assert.equal(tray.exitCode, 0)
  await exited
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
