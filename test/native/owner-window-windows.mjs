// Hosted Windows may suppress the WebView2 debugging endpoint even after a real
// window and its owner page load. Verify native launch independently.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

assert.equal(process.platform, 'win32')
const data = await mkdtemp(join(tmpdir(), 'ivoraige-owner-window-'))
const env = { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: join(data, 'registry') }
function host(action, extra = []) {
  const result = spawnSync(process.execPath, ['src/launch.mjs', 'host', action,
    '--store', join(data, 'store.sqlite'), ...extra], { env, windowsHide: true, encoding: 'utf8', timeout: 20000 })
  assert.equal(result.status, 0, 'Fixture host could not respond to ' + action)
  return JSON.parse(result.stdout)
}
const owned = []
let log = ''
async function open(args, view) {
  const child = spawn(process.execPath, ['scripts/desktop.mjs', '--binary', 'desktop/target/debug/ivoraige-desktop.exe',
    ...args, '--data-dir', data], {
    env: { ...env, IVORAIGE_DESKTOP_DIAGNOSTICS: '1', WEBVIEW2_USER_DATA_FOLDER: join(data, 'profile') },
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  })
  owned.push(child)
  let failure
  child.on('error', err => { failure = err })
  child.stderr.on('data', bytes => {
    log += bytes.toString()
    if (log.length > 16000) log = log.slice(-16000)
  })
  for (let i = 0; i < 120; i++) {
    if (failure) throw failure
    if (log.includes(`ivoraige desktop: ${view} page finished loading`) &&
        log.includes(`ivoraige desktop: ${view} integrated window controls ready`)) return
    if (child.exitCode !== null && (child.exitCode !== 0 || !log.includes('forwarded window request'))) break
    await delay(250)
  }
  const milestones = log.split(/\r?\n/).filter(line => line.startsWith('ivoraige desktop:'))
  throw new Error(`Windows ${view} did not load its owner page and activate the integrated frame. Milestones: ${milestones.join('; ')}`)
}
try {
  await open([], 'workbench')
  const first = host('state').state
  assert.ok(first.generation && first.dataDomainRef)
  await open(['--settings'], 'settings')
  assert.match(log, /forwarded window request/)
  assert.equal(owned[0].exitCode, null)
  const second = host('state').state
  assert.equal(second.generation, first.generation)
  assert.equal(second.dataDomainRef, first.dataDomainRef)
  console.log('Windows loaded both undecorated WebView2 windows and their integrated controls against one resident owner')
} finally {
  try { host('exit', ['--budget-ms', '15000']) } catch { /* The owner might not have started. */ }
  for (const child of owned)
    if (child.pid && child.exitCode === null)
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
