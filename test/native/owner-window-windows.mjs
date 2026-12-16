// Hosted Windows may suppress WebView2 debugging. The real windows, owner,
// detached translation and natural close can be exercised without a debugger.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { publicLauncherCommand } from '../../scripts/smoke-package-process.mjs'
import { assertViewsReleased, ownWorkbench } from '../fixtures/windows-workbench-view.mjs'
import { createCleanup } from '../fixtures/cleanup.mjs'
import { bounded, loopbackModel, pairView, seedTranslation, submitTranslation } from '../fixtures/view-lifecycle.mjs'

assert.equal(process.platform, 'win32')
const controlWindow = promisify(execFile)
const imageName = '测试窗口 desktop.exe'
const { positionals, values } = parseArgs({
  allowPositionals: true, options: {
    launcher: { type: 'string' }, controller: { type: 'string' }, tray: { type: 'string' }, rendered: { type: 'boolean' },
  },
})
assert.ok(positionals.length <= 3, 'Expected optional desktop executable, application root and Node executable')
const sourceBinary = resolve(positionals[0] ?? 'desktop/target/debug/ivoraige-desktop.exe')
const application = resolve(positionals[1] ?? '.')
const runtime = resolve(positionals[2] ?? process.execPath)
const controller = resolve(values.controller ?? 'dist/test/windows-desktop-probe.exe')
if (!values.controller) execFileSync(process.execPath, ['scripts/build-windows-probe.mjs', '--desktop'],
  { windowsHide: true, stdio: 'inherit' })
assert.ok(existsSync(controller), 'Missing test window controller')
const { createApp } = await import(pathToFileURL(join(application, 'src/app.mjs')))
const { attachHost, observeHostSummary, residentHttp } = await import(pathToFileURL(join(application, 'src/host-client.mjs')))

async function open(data, command, view, cleanup, primary) {
  const binary = join(data, imageName)
  const child = spawn(...command(['desktop', '--binary', binary,
    '--data-dir', data, ...(view === 'settings' ? ['--settings'] : [])], {
    env: { IVORAIGE_DESKTOP_DIAGNOSTICS: '1', WEBVIEW2_USER_DATA_FOLDER: join(data, 'profile'),
      ...(values.rendered ? { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' } : {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  }))
  let log = ''
  const initial = primary?.log().length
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
    await controlWindow(controller, [windowPid, binary],
      { timeout: 22_000, windowsHide: true })
    assert.deepEqual(await bounded(exited, 'Desktop exit', 22_000), { code: 0, signal: null })
    assert.equal(await bounded(closed, 'Desktop launcher stream closure', 5000), 0)
    assert.ok(child.stdout.readableEnded && child.stderr.readableEnded, 'Desktop output pipes must reach EOF')
    assert.ifError(failure)
  })()
  close.log = () => log
  close.pid = () => windowPid
  if (primary) {
    child.stdin.end()
    assert.deepEqual(await bounded(exited, 'Forwarded entry', 15_000), { code: 0, signal: null })
    assert.equal(await bounded(closed, 'Forwarded stream closure', 5000), 0)
    assert.match(log, /forwarded window request/)
    assert.equal(windowPid, undefined)
    assert.ifError(failure)
  }
  cleanup(() => closing || child.exitCode !== null ? undefined : close())
  for (let i = 0; i < 120; i++) {
    if (failure) throw failure
    const events = primary ? primary.log().slice(initial) : log
    if (events.includes(`ivoraige desktop: ${view} page finished loading`) &&
        events.includes(`ivoraige desktop: ${view} integrated window controls ready`)) {
      if (!primary) return close
      return () => controlWindow(controller, [primary.pid(), binary, 'settings'],
        { timeout: 22_000, windowsHide: true })
    }
    if (!primary && child.exitCode !== null) break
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
  const systemRoot = process.env.SystemRoot
  const system = join(systemRoot, 'System32')
  function command(args, { env, ...options } = {}) {
    const config = { cwd: data, windowsHide: true, ...options, env: {
      SystemRoot: systemRoot, WINDIR: systemRoot, PATHEXT: '.COM;.EXE;.BAT;.CMD',
      // A synthetic USERPROFILE can suppress WebView2's debugging endpoint.
      // The WebView profile, registry, data, settings and temp stay isolated.
      HOME: data, USERPROFILE: values.rendered ? process.env.USERPROFILE : data,
      LOCALAPPDATA: data, APPDATA: data, TEMP: data, TMP: data,
      IVORAIGE_DATA_DIR: join(data, 'unused-default'),
      IVORAIGE_HOST_REGISTRY_ROOT: location.registryRoot,
      PATH: values.launcher ? [dirname(runtime), system].join(delimiter) : system, ...env,
    } }
    return values.launcher
      ? publicLauncherCommand(resolve(values.launcher), args, { ...config, systemRoot })
      : [runtime, [join(application, 'src/launch.mjs'), ...args], config]
  }
  if (values.tray) {
    const empty = join(data, '仅托盘 & data')
    const result = spawnSync(...command(['tray', '--smoke', '--binary', resolve(values.tray),
      '--data-dir', empty, '--desktop-binary', join(data, imageName)], { encoding: 'utf8', timeout: 30_000 }))
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(existsSync(empty), false)
    assert.equal(existsSync(location.registryRoot), false)
  }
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
    const result = spawnSync(...command(['host', 'exit', '--wait', '--expected-generation',
      generation, '--store', location.store, '--json'], { encoding: 'utf8', timeout: 30_000 }))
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
  const closeFirst = await open(data, command, 'workbench', cleanup)
  const first = await observeHostSummary(location)
  assert.equal(first.status, 'ready')
  generation = first.generation
  const owner = await attachHost(location)
  let origin, dataDomainRef
  try {
    origin = (await residentHttp(owner.client)).url
    dataDomainRef = owner.dataDomainRef
  } finally { await owner.dispose() }
  const closeSettings = await open(data, command, 'settings', cleanup, closeFirst)
  assert.deepEqual(await observeHostSummary(location), first)
  await closeSettings()
  const { taskId, pending } = await submitTranslation(location, settingsDir, document, model, { command })
  async function closeView(close, view) {
    const processes = await view?.beforeClose()
    await close()
    if (processes) {
      await assertViewsReleased(processes)
      t.diagnostic(`All ${processes.length} reported WebView2 processes exited`)
    }
  }
  const initial = values.rendered ? await ownWorkbench({ data, origin, cleanup }) : undefined
  if (initial) {
    await initial.select(taskId)
    await initial.check(taskId, 'running')
    t.diagnostic('Selected the running task through the visible task list')
  }
  await closeView(closeFirst, initial)
  assert.deepEqual(await observeHostSummary(location), { ...first, running: 1 })
  assert.equal(pending.response.destroyed, false, 'Closing the window lost the model connection')
  const closeReopened = await open(data, command, 'workbench', cleanup)
  const reopened = values.rendered ? await ownWorkbench({ data, origin, cleanup }) : undefined
  // Read the visible selection before pairing any additional HTTP client.
  if (reopened) await reopened.check(taskId, 'running')
  const view = await pairView(origin, location, application)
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
  if (reopened) {
    await reopened.check(taskId, 'succeeded')
    t.diagnostic('WebView2 restored the same running task and displayed completion with one model call')
  }
  await closeView(closeReopened, reopened)
  assert.deepEqual(await observeHostSummary(location), first)
  await stop()
  assert.deepEqual(await observeHostSummary(location), { status: 'absent' })
  assert.equal(existsSync(join(data, 'unused-default')), false)
})
