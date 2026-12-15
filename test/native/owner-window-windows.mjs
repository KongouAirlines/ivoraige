// Hosted Windows may suppress WebView2 debugging. The real windows, owner,
// detached translation and natural close can be exercised without a debugger.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createApp } from '../../src/app.mjs'
import { attachHost, observeHostSummary, residentHttp } from '../../src/host-client.mjs'
import { createCleanup } from '../fixtures/cleanup.mjs'
import { bounded, loopbackModel, pairView, seedTranslation, submitTranslation } from '../fixtures/view-lifecycle.mjs'

assert.equal(process.platform, 'win32')
const controlWindow = promisify(execFile)
const imageName = '测试窗口 desktop.exe'
const sourceBinary = resolve(process.argv[2] || 'desktop/target/debug/ivoraige-desktop.exe')
// Optional installed app and runtime exercise the public command in the actual
// package. The test-only window driver is always built outside that installation.
const application = resolve(process.argv[3] ?? '.')
const runtime = resolve(process.argv[4] ?? process.execPath)
const entry = join(application, 'src/launch.mjs')
execFileSync(process.execPath, ['scripts/build-windows-probe.mjs', '--desktop'], { windowsHide: true, stdio: 'inherit' })

async function open(data, env, view, cleanup) {
  const binary = join(data, imageName)
  const child = spawn(runtime, [entry, 'desktop', '--binary', binary,
    '--data-dir', data, ...(view === 'settings' ? ['--settings'] : [])], {
    env: { ...env, IVORAIGE_DESKTOP_DIAGNOSTICS: '1',
      WEBVIEW2_USER_DATA_FOLDER: join(data, 'profile') },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  })
  let log = ''
  let failure
  child.on('error', err => { failure = err })
  child.stdin.on('error', err => { failure = err })
  let windowPid
  child.stderr.on('data', bytes => {
    log = (log + bytes.toString()).slice(-16000)
    windowPid ??= /^ivoraige desktop: requesting owner pairing \(pid ([1-9]\d*)\)$/m.exec(log)?.[1]
  })
  child.stdout.resume()
  // The window can close while its resident keeps translating. A caller
  // collecting output must still see both EOFs and child_process 'close'.
  const exited = new Promise(done => child.once('exit', (code, signal) => done({ code, signal })))
  const closed = new Promise(done => child.once('close', done))
  let closing
  const close = () => closing ??= (async () => {
    assert.ok(windowPid, 'Missing PID from the fixture desktop')
    child.stdin.end()
    await controlWindow(resolve('dist/test/windows-desktop-probe.exe'), [windowPid, binary],
      { timeout: 22_000, windowsHide: true })
    assert.deepEqual(await bounded(exited, 'Desktop exit', 22_000), { code: 0, signal: null })
    assert.equal(await bounded(closed, 'Desktop launcher stream closure', 5000), 0)
    assert.ok(child.stdout.readableEnded && child.stderr.readableEnded, 'Desktop output pipes must reach EOF')
    assert.ifError(failure)
  })()
  cleanup(() => closing || child.exitCode !== null ? undefined : close())
  for (let i = 0; i < 120; i++) {
    if (failure) throw failure
    if (log.includes(`ivoraige desktop: ${view} page finished loading`) &&
        log.includes(`ivoraige desktop: ${view} integrated window controls ready`)) return close
    if (child.exitCode !== null) break
    await delay(250)
  }
  const milestones = log.split(/\r?\n/).filter(line => line.startsWith('ivoraige desktop:'))
  throw new Error(`Windows ${view} did not activate the integrated frame. Milestones: ${milestones.join('; ')}`)
}

test('Windows closes and reopens the native workbench during one detached translation', { timeout: 150_000 }, async t => {
  const cleanup = createCleanup(t)
  const data = await mkdtemp(join(await realpath(tmpdir()), 'ivoraige-owner-window-'))
  cleanup(() => rm(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }))
  await copyFile(sourceBinary, join(data, imageName))
  const location = { store: join(data, 'store.sqlite'), registryRoot: join(data, 'registry') }
  const env = { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: location.registryRoot,
    IVORAIGE_APP_ROOT: application, PATH: join(process.env.SystemRoot, 'System32') }
  const settingsDir = join(data, 'settings')
  const model = await loopbackModel(cleanup)
  const seed = await createApp({ ...location, settingsDir, components: { directory: join(data, 'components') } })
  let document
  try { document = await seedTranslation(seed, model) }
  finally { await seed.dispose() }

  let generation
  let stopping = false
  async function stop() {
    if (stopping) return
    generation ??= (await observeHostSummary(location)).generation
    if (!generation) return
    stopping = true
    const result = spawnSync(runtime, [entry, 'host', 'exit', '--wait', '--expected-generation',
      generation, '--store', location.store, '--json'], { env, windowsHide: true, encoding: 'utf8', timeout: 30_000 })
    assert.equal(result.status, 0, 'Fixture host could not confirm exit')
    const receipt = JSON.parse(result.stdout)
    const proof = receipt.exitObservation
    assert.equal(receipt.accepted, true)
    assert.equal(receipt.generation, generation)
    assert.equal(proof.generation, generation)
    assert.equal(proof.operationId, receipt.operationId)
    assert.equal(proof.observation, 'stopped')
    assert.equal(proof.processExited, true)
    assert.equal(proof.ownerReleased, true)
    assert.equal(proof.cleanupOutcome, 'confirmed')
  }
  cleanup(stop)
  cleanup(model.release)
  const closeFirst = await open(data, env, 'workbench', cleanup)
  const first = await observeHostSummary(location)
  assert.equal(first.status, 'ready')
  generation = first.generation
  const owner = await attachHost(location)
  let origin, dataDomainRef
  try {
    origin = (await residentHttp(owner.client)).url
    dataDomainRef = owner.dataDomainRef
  } finally { await owner.dispose() }
  const closeSettings = await open(data, env, 'settings', cleanup)
  assert.deepEqual(await observeHostSummary(location), first)
  await closeSettings()
  const { taskId, pending } = await submitTranslation(location, settingsDir, document, model, { runtime, application, env })
  await closeFirst()
  assert.deepEqual(await observeHostSummary(location), { ...first, running: 1 })
  assert.equal(pending.response.destroyed, false, 'Closing the window lost the model connection')
  const closeReopened = await open(data, env, 'workbench', cleanup)
  const view = await pairView(origin, location)
  assert.deepEqual([view.generation, view.dataDomainRef], [generation, dataDomainRef])
  const read = async () => {
    const reply = await view.read('/api/tasks/' + encodeURIComponent(taskId))
    assert.equal(reply.status, 200)
    const { task } = await reply.json()
    assert.deepEqual([task.id, task.docId], [taskId, document.id])
    return task
  }
  assert.equal((await read()).state, 'running')
  model.release()
  let task
  for (let i = 0; i < 100; i++) {
    task = await read()
    if (task.state !== 'running') break
    await delay(100)
  }
  assert.equal(task.state, 'succeeded')
  assert.equal(task.stats.llmCalls, 1)
  assert.equal(model.requests, 1)
  await closeReopened()
  assert.deepEqual(await observeHostSummary(location), first)
  await stop()
  assert.deepEqual(await observeHostSummary(location), { status: 'absent' })
})
