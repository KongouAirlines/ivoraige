// Opt-in. Exercise the real menu and resident transport, without a desktop build.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { observeHostSummary } from '../../src/host-client.mjs'
import { setHostMcp } from '../../src/host-shell.mjs'
import { createApp } from '../../src/app.mjs'
import { launch } from '../../src/launch.mjs'
import { shellDomain } from '../../scripts/shell-domain.mjs'

assert.equal(process.platform, 'win32')
const root = await mkdtemp(join(tmpdir(), 'ivoraige-tray-status-'))
process.env.IVORAIGE_HOST_REGISTRY_ROOT = join(root, 'registry')
const { dataDir, key } = await shellDomain(join(root, 'empty'))
const store = join(dataDir, 'store.sqlite')
const binary = resolve('dist/tray/ivoraige-tray.exe')
const driver = resolve('dist/tray/driver.exe')
const options = { encoding: 'utf8', windowsHide: true, timeout: 8000 }

// No dist/web, desktop or host. A Job Object counts even short-lived children
// during menu display and a real click on Refresh.
async function standalone() {
  const bare = await shellDomain(join(root, 'bare'))
  const bridge = join(root, 'tray', 'bridge.mjs')
  await mkdir(bare.dataDir)
  await mkdir(join(root, 'tray'))
  await copyFile(resolve('tray/bridge.mjs'), bridge)
  const monitor = spawn(resolve('dist/test/windows-tray-probe.exe'),
    ['--resident', binary, process.execPath, bridge, bare.dataDir, bare.key],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const done = once(monitor, 'exit')
  const lines = createInterface({ input: monitor.stdout })[Symbol.asyncIterator]()
  try {
    const { ready, pid } = JSON.parse((await lines.next()).value)
    assert.ok(ready && pid > 0)
    const command = id => execFileSync(driver, [String(pid), String(id)], options)
    await delay(1000)
    command(1)
    await delay(750)
    const menu = command(0)
    assert.match(menu, /2 \+ 启动后台/)
    assert.doesNotMatch(menu, /工作台|打开设置|停止后台|HTTP MCP/)
    await assert.rejects(stat(join(bare.dataDir, 'store.sqlite')), { code: 'ENOENT' })
  } finally {
    monitor.stdin.end('close\n')
    const [code] = await done
    assert.equal(code, 0)
  }
  const result = JSON.parse((await lines.next()).value)
  assert.equal(result.processes, 1)
  console.log('standalone', result)
}

const tray = spawn(binary, [process.execPath, resolve('tray/bridge.mjs'), dataDir, '', key,
  'run'], { windowsHide: true, stdio: 'ignore' })
const exited = once(tray, 'exit')
function drive(command, ...args) {
  assert.equal(tray.exitCode, null)
  return execFileSync(driver, [String(tray.pid), String(command), ...args], options)
}
function sample(label) {
  const result = drive('sample')
  console.log(label, result.trim())
  return result
}
async function check(label, pattern) {
  // Opening the menu must not be the cause of the first observation.
  await delay(2500)
  const result = drive(0)
  console.log(label, result.trim())
  assert.match(result, pattern)
  assert.doesNotMatch(result, /private-name|store\.sqlite|[a-f0-9]{8}-[a-f0-9]{4}-/)
  return result
}
let owner
try {
  await standalone()
  await delay(1200)
  const before = sample('icon')
  await delay(5000)
  const after = sample('icon +5s')
  assert.match(before, /private=/)
  assert.match(after, /private=/)
  await assert.rejects(stat(dataDir), { code: 'ENOENT' })
  // The resident probe separately verifies the cumulative Job process count.
  drive(1)
  await delay(500)
  drive('remove-icon')
  drive('restore')
  drive('restore')
  await delay(800)
  const empty = drive(0)
  assert.match(empty, /2 \+ 启动后台/)
  assert.match(empty, /icon dpi=/)
  assert.doesNotMatch(empty, /HTTP MCP|停止后台/)
  console.log('restored', empty.trim())
  await delay(1800)
  owner = await launch({ dataDir, open: false })
  const generation = owner.generation
  const records = owner.app.records
  const initial = await check('external launch', /7 \+ 开启 HTTP MCP/)
  assert.match(initial, /后台空闲/)
  assert.doesNotMatch(initial, /启动后台/)
  const item = await records.createImportTask('private-name.txt')
  await check('queued', /运行中 0 · 排队 1/)
  await records.updateTask(item.id, row => ({ ...row, state: 'running' }))
  assert.equal((await setHostMcp({ store, expectedGeneration: generation, enabled: true })).status, 'ready')
  const running = await check('running', /运行中 1 · 排队 0/)
  assert.match(running, /8 \+ 关闭 HTTP MCP/)
  drive(8)
  await check('disabled by tray', /7 \+ 开启 HTTP MCP/)
  assert.equal(owner.generation, generation)
  assert.equal((await observeHostSummary({ store })).mcp.enabled, false)
  await records.updateTask(item.id, row => ({ ...row, state: 'canceled' }))
  await check('idle', /后台空闲/)
  for (const pair of process.argv.slice(2)) {
    assert.match(pair, /^-?\d+,-?\d+$/)
    const result = drive(0, ...pair.split(','), resolve('dist/tray/menu-' + pair + '.png'))
    console.log('menu at', pair, result)
    assert.match(result, /popup dpi=/)
  }
  sample('attached')
  await owner.close()
  owner = undefined
  await check('released', /2 \+ 启动后台/)
  sample('released')
  const temporary = await createApp({ store, settingsDir: join(dataDir, 'settings'),
    components: { directory: join(dataDir, 'components') } })
  try {
    const busy = await check('temporary', /临时命令登记/)
    assert.doesNotMatch(busy, /HTTP MCP|停止后台|运行中|后台空闲/)
    assert.match(busy, /2 \+ 启动后台/)
    assert.match(busy, /11 - 退出 ivoraige/)
  } finally { await temporary.dispose() }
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
