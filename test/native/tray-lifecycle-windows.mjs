// Opt-in Windows acceptance. Use a disposable interactive desktop with WebView2.
// Only the fixture's tray receives menu input. The model never leaves loopback.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { loopbackModel, seedTranslation, submitTranslation } from '../fixtures/view-lifecycle.mjs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../../src/app.mjs'
import { attachHost, observeHostSummary, residentHttp } from '../../src/host-client.mjs'
import { shellKey } from '../../src/host-notification.mjs'
import { desktopPreferences } from '../../src/desktop-preferences.mjs'
import { trayAction } from '../../tray/bridge.mjs'

assert.equal(process.platform, 'win32')
const data = await mkdtemp(join(tmpdir(), 'ivoraige-tray-'))
const profile = join(data, 'webview')
const store = join(data, 'store.sqlite'), settingsDir = join(data, 'settings')
Object.assign(process.env, {
  IVORAIGE_TEST_DIR: data, IVORAIGE_HOST_REGISTRY_ROOT: join(data, 'registry'),
  WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0',
})
const options = { encoding: 'utf8', windowsHide: true, timeout: 45000 }
// Only this fresh synthetic domain may acquire test preferences. Never register a login item.
const key = shellKey(data)
const preferenceKey = 'HKCU\\Software\\ivoraige\\Tray\\' + key
assert.match(key, /^[0-9a-f]{64}$/)
assert.equal(spawnSync('reg.exe', ['query', preferenceKey], options).status, 1)
const tray = 'ivoraige-tray.exe', desktop = 'ivoraige-desktop.exe', renderer = 'msedgewebview2.exe'
const snapshot = () => {
  const json = execFileSync('powershell.exe', ['-NoProfile', '-Command', `
    $items = Get-CimInstance Win32_Process -Filter "Name='ivoraige-tray.exe' OR Name='ivoraige-desktop.exe' OR Name='msedgewebview2.exe' OR Name='node.exe'" | Where-Object {
      $_.CommandLine -and $_.CommandLine.Contains($env:IVORAIGE_TEST_DIR)
    } | Select-Object Name, ProcessId, PrivatePageCount
    ConvertTo-Json -InputObject @($items) -Compress`], options)
  return JSON.parse(json)
}
const named = (list, name) => list.filter(p => p.Name.toLowerCase() === name)
function measure(stage, list) {
  const rows = {}
  for (const name of [tray, desktop, renderer, 'node.exe']) {
    const group = named(list, name)
    rows[name] = [group.length, group.reduce((n, p) => n + Number(p.PrivatePageCount), 0)]
  }
  console.log(stage, JSON.stringify(rows))
  return list
}
let pid, host
async function eventually(read, message) {
  const until = Date.now() + 30000
  do {
    const result = await read()
    if (result) return result
    await delay(250)
  } while (Date.now() < until)
  throw new Error(message)
}
async function launch(...flags) {
  execFileSync(process.execPath, ['scripts/tray.mjs', '--desktop-binary', 'desktop/target/debug/ivoraige-desktop.exe',
    '--data-dir', data, ...flags], options)
  const found = await eventually(() => named(snapshot(), tray)[0], 'Tray did not start')
  pid = found.ProcessId
}
async function menu(id) {
  console.log('menu', id)
  const driver = action => spawnSync('dist/tray/driver.exe', [String(pid), String(action)], options)
  let result
  await eventually(() => {
    result = driver(id)
    // The driver returns 7 only before Enter if Windows dismissed the popup
    // or another window took focus. Never retry a dispatched command.
    if (result.status === 3 || result.status === 7) return false
    assert.equal(result.status, 0, 'Menu command ' + id + ': ' + result.stdout)
    return true
  }, 'Tray item unavailable: ' + id)
  await delay(350)
  return result.stdout
}
async function closed() {
  return eventually(() => {
    const list = snapshot()
    return !named(list, desktop).length && !named(list, renderer).length && list
  }, 'Desktop or WebView2 still present')
}
const location = { store, registryRoot: process.env.IVORAIGE_HOST_REGISTRY_ROOT }
const ownerState = () => observeHostSummary(location)
const attach = () => eventually(() => attachHost(location).catch(() => null), 'No resident owner')
const cleanup = []
let model
async function count(running) {
  await eventually(() => {
    const menu = spawnSync('dist/tray/driver.exe', [String(pid), '0'], options)
    return menu.status === 0 && menu.stdout.includes('运行中 ' + running + ' · 排队 0')
  }, 'Tray did not show ' + running + ' running tasks')
  assert.equal((await ownerState()).running, running)
  console.log('Native menu and owner agree on running count', running)
}
let port, ws, pending, sequence = 0
function request(method, params = {}) {
  assert.equal(pending, undefined)
  const id = ++sequence
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending = undefined; reject(new Error(`WebView2 did not answer ${method}`)) }, 5000)
    pending = data => {
      if (data.id !== id) return
      clearTimeout(timer)
      pending = undefined
      if (data.error) reject(new Error(`WebView2 refused ${method}`))
      else resolve(data.result)
    }
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const reply = await request('Runtime.evaluate', { expression, returnByValue: true })
  if (reply.exceptionDetails) throw new Error('Homepage assertion could not read the WebView2 DOM')
  return reply.result.value
}

async function connect(mode, origin) {
  const target = await eventually(async () => {
    for (const file of [join(profile, 'EBWebView', 'DevToolsActivePort'), join(profile, 'DevToolsActivePort')]) {
      try {
        port = Number((await readFile(file, 'utf8')).split(/\r?\n/)[0])
        if (!Number.isInteger(port) || port < 1 || port > 65535) continue
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(500) })
        return (await response.json()).find(t => t.type === 'page' && (!origin || new URL(t.url).origin === origin)
          && new URL(t.url).searchParams.get('view') === mode)
      } catch { /* Wait for the new profile endpoint, including after a full release. */ }
    }
  }, 'WebView2 did not load ' + mode)
  async function attach(target) {
    ws?.close()
    const targetSocket = new URL(target.webSocketDebuggerUrl)
    assert.equal(targetSocket.origin, `ws://127.0.0.1:${port}`)
    ws = new WebSocket(targetSocket)
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Could not connect to the owned WebView2 test window')), 4000)
      ws.addEventListener('open', () => { clearTimeout(timeout); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('WebView2 debugging connection failed')) }, { once: true })
    })
    ws.addEventListener('message', event => pending?.(JSON.parse(event.data)))
  }
  await attach(target)
  await eventually(() => evaluate('Boolean(document.querySelector(\'[data-window-action="close"]\'))'), 'No caption')
}
let desktopPid
async function expectState(expected) {
  await eventually(() => {
    const result = spawnSync('dist/tray/driver.exe', [String(desktopPid), 'window-state'], options)
    return result.status === 0 && result.stdout.trim() === expected
  }, 'Expected ' + expected + ' desktop')
}

async function caption(action) {
  const [x, y] = await evaluate(`(() => {
    const r = document.querySelector('[data-window-action="' + ${JSON.stringify(action)} + '"]').getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  for (const type of ['mousePressed', 'mouseReleased'])
    await request('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
}

async function guard(action, type = 'confirm', accept = false) {
  await request('Page.enable')
  const socket = ws
  const dialogs = []
  const answer = event => {
    const { method, params } = JSON.parse(event.data)
    if (method !== 'Page.javascriptDialogOpening') return
    dialogs.push(params.type)
    socket.send(JSON.stringify({ id: ++sequence, method: 'Page.handleJavaScriptDialog', params: { accept } }))
  }
  socket.addEventListener('message', answer)
  try {
    await action()
    await eventually(() => dialogs.length, 'No guard dialog')
    await delay(650)
    assert.deepEqual(dialogs, [type], 'Unexpected or replayed close dialog')
  } finally { socket.removeEventListener('message', answer) }
}

async function closeWindow() {
  await caption('close')
  ws.close()
}

async function replaceOwner() {
  const before = new URL((await residentHttp(host.client)).url).origin
  const generation = host.generation
  assert.equal(await evaluate('location.origin'), before)
  await host.dispose()
  host = undefined
  assert.equal(await trayAction({ action: 'stop', dataDir: data, generation }), 'stopped')
  assert.equal((await ownerState()).status, 'absent')
  assert.match(await trayAction({ action: 'start', dataDir: data }), /^ready /)
  host = await attach()
  assert.notEqual(host.generation, generation)
  const after = new URL((await residentHttp(host.client)).url).origin
  assert.notEqual(after, before)
  await menu(1)
  return after
}

try {
  await launch('--tray-only', '--no-host')
  await delay(900)
  const icon = measure('icon only', snapshot())
  assert.deepEqual(icon.map(p => p.Name), [tray])
  await menu(6)
  await eventually(() => !snapshot().length, 'Tray did not exit')
  model = await loopbackModel(fn => cleanup.push(fn))
  const seed = await createApp({ ...location, settingsDir, components: { directory: join(data, 'components') } })
  let doc
  try { doc = await seedTranslation(seed, model) }
  finally { await seed.dispose() }

  await launch()
  await connect('desktop')
  console.log('Connected to desktop')
  await eventually(() => evaluate('Boolean(document.querySelector(".welcome-page"))'), 'Pairing failed')
  host = await attach()
  const generation = host.generation
  await menu(1)
  const { taskId, pending } = await submitTranslation(location, settingsDir, doc, model)
  await count(1)
  const hash = '#/tasks/' + taskId
  const focused = () => evaluate(`location.hash === ${JSON.stringify(hash)} && Boolean(document.querySelector(".task-detail"))`)
  await evaluate('location.hash = ' + JSON.stringify(hash))
  await eventually(focused, 'Task not visible')
  const open = measure('translating', snapshot())
  assert.equal(named(open, desktop).length, 1)
  assert.ok(named(open, renderer).length)
  assert.equal((await host.operations.invoke('getTask', { taskId })).task.state, 'running')
  await closeWindow()
  const released = measure('closed while running', await closed())
  assert.equal(named(released, tray).length, 1)
  assert.equal((await host.operations.invoke('getTask', { taskId })).task.state, 'running')
  assert.equal(pending.response.destroyed, false)
  await count(1)
  await menu(3)
  await connect('desktop')
  await eventually(focused, 'Did not restore the same task')
  await count(1)
  model.release()
  await eventually(async () => (await host.operations.invoke('getTask', { taskId })).task.state === 'succeeded', 'Translation failed')
  await count(0)
  const original = await evaluate('window.__fixtureWindow = crypto.randomUUID()')
  desktopPid = named(snapshot(), desktop)[0].ProcessId
  await caption('minimize')
  await expectState('minimized')
  await menu(3)
  await expectState('visible')
  await delay(1600)
  assert.equal(await evaluate('window.__fixtureWindow'), original)
  assert.equal(await focused(), true)
  assert.equal(named(measure('reopened', snapshot()), desktop).length, 1)
  assert.equal((await ownerState()).generation, generation)
  const tasks = await host.operations.invoke('listTasks', {})
  assert.deepEqual(tasks.items.map(task => task.id), [taskId])
  assert.equal(model.requests, 1)
  console.log('Same task restored, one model request')
  await closeWindow()
  await closed()
  await menu(4)
  await connect('desktop-settings')
  await eventually(() => evaluate('!document.querySelector(".workspace-nav") && Boolean(document.querySelector("main.standalone-settings"))'), 'Standalone settings failed')
  await evaluate('location.hash = "#/settings/general"')
  await eventually(() => evaluate('Boolean(document.querySelector(\'select option[value="desktop"]\')?.selected)'), 'Desktop preferences missing')
  const read = () => desktopPreferences(data)
  assert.equal((await read()).login, false)
  async function choose(field, value) {
    const selector = JSON.stringify('[data-preference="' + field + '"]')
    await eventually(() => evaluate("Boolean(document.querySelector(" + selector + " + ':not(:disabled)'))"), field + ' unavailable')
    const result = await evaluate(`(() => {
      const control = document.querySelector(${selector})
      if (control.tagName === 'SELECT') {
        control.value = ${JSON.stringify(value)}
        control.dispatchEvent(new Event('change', { bubbles: true }))
      } else control.click()
      return true
    })()`)
    assert.equal(result, true)
    await eventually(async () => (await read())?.[field] === value, 'Tray did not receive ' + field)
    await eventually(() => evaluate(`(() => {
      const control = document.querySelector(${selector})
      return control && !control.disabled && (control.tagName === 'SELECT'
        ? control.value : control.getAttribute('aria-checked') === 'true') === ${JSON.stringify(value)}
    })()`), 'Settings did not read back ' + field)
  }
  await choose('startMinimized', true)
  await choose('startup', 'web')
  await choose('startup', 'tray')
  await choose('autoHost', false)
  await choose('hide', true)
  await choose('minimize', true)
  await choose('desktopOnly', true)
  console.log('Settings changed live tray preferences, login remains off')
  await evaluate('location.hash = "#/settings/runtime"')
  await eventually(() => evaluate('Boolean(document.querySelector(\'.settings-preference-page input[type="number"]\'))'), 'Runtime settings did not render')
  const edit = value => evaluate(`(() => {
    const input = document.querySelector('.settings-preference-page input[type="number"]')
    const previous = input.value
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return previous
  })()`)
  const previous = await edit('12345')
  await menu(4)
  await delay(1000)
  await guard(() => caption('close'))
  await delay(350)
  assert.equal(await edit(previous), '12345')
  console.log('Repeated settings open and cancelled close retained draft')
  // Keep the real PATCH in flight while clicking the native close button.
  await edit('23456')
  let paused
  const pause = event => {
    const { method, params } = JSON.parse(event.data)
    if (method === 'Fetch.requestPaused') paused = params.requestId
  }
  ws.addEventListener('message', pause)
  await request('Fetch.enable', { patterns: [{ urlPattern: '*/settings/runtime' }] })
  try {
    await evaluate('document.querySelector(\'.settings-preference-page button[type="submit"]\').click()')
    await eventually(() => paused, 'No runtime write')
    await guard(() => caption('close'), 'alert', true)
    await request('Fetch.continueRequest', { requestId: paused })
  } finally {
    ws.removeEventListener('message', pause)
    await request('Fetch.disable')
  }
  await eventually(() => evaluate('Boolean(document.querySelector(\'.settings-preference-page [role="status"]\'))'), 'Save did not finish')
  assert.equal(await edit('12345'), '23456')
  console.log('In-flight runtime save blocked close and finished')
  await menu(1)
  await guard(() => menu(5))
  assert.equal((await ownerState()).generation, generation)
  assert.equal(await edit('23456'), '12345')
  await delay(350)
  await closeWindow()
  await closed()
  // Still inside the old 30 s stop timeout, past the observed erroneous stop.
  await delay(5000)
  const retained = await ownerState()
  assert.equal(retained.status, 'ready')
  assert.equal(retained.generation, generation)
  console.log('Cancelled stop followed by ordinary close retained the original owner')
  await menu(6)
  await eventually(() => !named(snapshot(), tray).length, 'Tray still running')
  assert.equal((await ownerState()).generation, generation)
  console.log('Tray exited, owner retained')
  await host.dispose()
  host = undefined
  await launch()
  assert.equal((await desktopPreferences(data)).startup, 'tray')
  assert.equal(named(snapshot(), desktop).length, 0)
  await menu(3)
  await connect('desktop')
  await eventually(focused, 'Task not restored after tray restart')
  const instance = await evaluate('window.__fixtureWindow = crypto.randomUUID()')
  desktopPid = named(snapshot(), desktop)[0].ProcessId
  await expectState('visible')
  for (const action of ['minimize', 'close']) {
    await caption(action)
    await expectState('hidden')
    await menu(3)
    await expectState('visible')
    assert.equal(await evaluate('window.__fixtureWindow'), instance)
  }
  await caption('close')
  await expectState('hidden')
  await menu(6)
  await expectState('minimized')
  await eventually(() => !named(snapshot(), tray).length, 'Tray still active')
  assert.equal(await desktopPreferences(data), null)
  await launch()
  await menu(11)
  await closed()
  assert.equal(named(snapshot(), tray).length, 1)
  host = await attach()
  assert.equal(host.generation, generation)
  await host.dispose()
  host = undefined
  console.log('Minimize and close hid the same view, tray exit returned it to the taskbar, desktop-only exit kept the host')
  await menu(5)
  await eventually(() => {
    const list = snapshot()
    return list.length === 1 && list[0].Name === tray
  }, 'Stop did not leave only the tray')
  console.log('Owner stopped, tray retained')
  await menu(6)
  await eventually(() => !snapshot().length, 'Tray did not exit after stopping host')
  await launch()
  await delay(1400)
  assert.deepEqual(snapshot().map(p => p.Name), [tray])
  assert.equal((await desktopPreferences(data)).autoHost, false)
  await menu(2)
  host = await attach()
  assert.notEqual(host.generation, generation)
  await menu(3)
  await connect('desktop')
  const workspace = () => evaluate('Boolean(document.querySelector(".workspace-nav"))')
  await eventually(workspace, 'Workspace not ready')
  const origin = await replaceOwner()
  await menu(3)
  await connect('desktop', origin)
  await eventually(workspace, 'New workspace not paired')
  assert.equal(await evaluate('location.origin'), origin)
  await count(0)
  // The profile still maps the close button to hide. Use explicit desktop-only exit.
  await menu(11)
  await closed()
  console.log('Clean workbench followed replacement owner on another port')
  await menu(4)
  await connect('desktop-settings', origin)
  await evaluate('location.hash = "#/settings/runtime"')
  await eventually(() => evaluate('Boolean(document.querySelector(\'.settings-preference-page input[type="number"]\'))'), 'No settings')
  assert.equal(await edit('34567'), '23456')
  const replacement = await replaceOwner()
  await guard(() => menu(3))
  assert.equal(await evaluate('location.origin'), origin)
  assert.equal(await evaluate('document.querySelector(\'.settings-preference-page input[type="number"]\').value'), '34567')
  assert.equal((await ownerState()).generation, host.generation)
  await guard(() => menu(3), 'confirm', true)
  await connect('desktop', replacement)
  await eventually(workspace, 'New workspace not paired after consent')
  assert.equal(await evaluate('location.origin'), replacement)
  assert.equal((await ownerState()).generation, host.generation)
  assert.deepEqual((await host.operations.invoke('listTasks', {})).items.map(task => task.id), [taskId])
  assert.equal(model.requests, 1)
  assert.equal(named(snapshot(), desktop).length, 1)
  console.log('Reconnect respected draft cancellation, fresh pairing, same task, one model request')
  await menu(11)
  await closed()
  const prior = host.generation
  await host.dispose()
  host = undefined
  assert.equal(await trayAction({ action: 'stop', dataDir: data, generation: prior }), 'stopped')

  // Only our isolated child exits without cleanup. Bind its replacement to
  // the exact same port using the real launcher.
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { launch } from './src/launch.mjs'
    const owner = await launch({ dataDir: process.argv[1], open: false })
    if (owner.reused) throw Error('Expected an isolated owner')
    process.stdin.once('data', () => process.exit(24))
  `, data], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true })
  const exited = once(child, 'exit')
  host = await attach()
  assert.equal(host.attached.ownerProcess.pid, child.pid)
  const old = host.generation
  const endpoint = new URL((await residentHttp(host.client)).url)
  await menu(1)
  await menu(4)
  await connect('desktop-settings', endpoint.origin)
  await evaluate('location.hash = "#/settings/runtime"')
  const field = `document.querySelector('.settings-preference-page input[type="number"]')`
  await eventually(() => evaluate('Boolean(' + field + ')'), 'Runtime settings missing')
  assert.equal(await edit('45678'), '23456')
  await host.dispose()
  host = undefined
  child.stdin.end('exit-fixture')
  assert.equal((await exited)[0], 24)
  const restarted = spawn(process.execPath, ['src/launch.mjs', '--no-open', '--data-dir', data,
    '--port', endpoint.port], { stdio: 'ignore', windowsHide: true })
  restarted.unref()
  host = await attach()
  assert.notEqual(host.generation, old)
  assert.equal(host.attached.ownerProcess.pid, restarted.pid)
  assert.equal(new URL((await residentHttp(host.client)).url).origin, endpoint.origin)
  const current = host.generation
  const writes = new Set(), statuses = []
  await request('Network.enable')
  ws.addEventListener('message', event => {
    const { method, params } = JSON.parse(event.data)
    if (method === 'Network.requestWillBeSent' && params.request.method === 'PATCH' &&
        new URL(params.request.url).pathname === '/api/settings/runtime') writes.add(params.requestId)
    if (method === 'Network.responseReceived' && writes.has(params.requestId)) statuses.push(params.response.status)
  })
  await evaluate('document.querySelector(\'.settings-preference-page button[type="submit"]\').click()')
  await eventually(() => statuses.length, 'No expired-session response')
  await eventually(() => evaluate('Boolean(document.querySelector(\'.settings-content [role="alert"]\'))'), 'No authorization notice')
  assert.equal(await evaluate(field + '.value'), '45678')
  await guard(() => caption('close'))
  await menu(1)
  await guard(() => menu(4))
  assert.equal(await evaluate(field + '.value'), '45678')
  assert.deepEqual(statuses, [401])
  assert.equal(writes.size, 1)
  const saved = async () => (await host.operations.invoke('getRuntimeSettings', {})).settings.translationTimeout.overrideMs
  assert.equal(await saved(), 23456)
  await guard(() => menu(4), 'confirm', true)
  await connect('desktop-settings', endpoint.origin)
  await evaluate('location.hash = "#/settings/runtime"')
  await eventually(() => evaluate(field + '?.value === "23456"'), 'Paired settings did not read original value')
  assert.equal((await ownerState()).generation, current)
  assert.equal(await saved(), 23456)
  assert.equal(model.requests, 1)
  console.log('Same-port restart after abnormal exit: one 401, retained draft until discard, no replay')
  await host.dispose()
  host = undefined
  await evaluate('location.hash = "#/settings/general"')
  await choose('desktopOnly', false)
  await choose('minimize', false)
  await choose('startup', 'desktop')
  await closeWindow()
  await closed()
  await menu(6)
  await eventually(() => !named(snapshot(), tray).length, 'Tray still running')
  await launch()
  await connect('desktop')
  desktopPid = named(snapshot(), desktop)[0].ProcessId
  await expectState('minimized')
  await menu(3)
  await expectState('visible')
  await menu(1)
  await menu(11)
  await eventually(() => !snapshot().length, 'Full exit left processes')
  console.log('Full exit released tray, desktop, WebView2 and owner')
} catch (error) {
  console.error(error.message)
  throw error
} finally {
  ws?.close()
  model?.release()
  await host?.dispose()
  for (const dispose of cleanup.reverse()) await dispose()
  // Release an isolated view even if a previous assertion failed while it was hidden.
  if (named(snapshot(), desktop).length) {
    const release = "[System.Threading.EventWaitHandle]::OpenExisting('Local\\ivoraige-release-" + key + "').Set()"
    spawnSync('powershell.exe', ['-NoProfile', '-Command', release], options)
    await delay(1200)
  }
  const state = await trayAction({ action: 'status', dataDir: data })
  if (state.startsWith('ready ')) await trayAction({ action: 'stop', dataDir: data, generation: state.split(' ')[1] })
  if (pid && named(snapshot(), tray).some(p => p.ProcessId === pid)) spawnSync('dist/tray/driver.exe', [String(pid), 'close'], options)
  await delay(1000)
  if (spawnSync('reg.exe', ['query', preferenceKey], options).status === 0)
    execFileSync('reg.exe', ['delete', preferenceKey, '/f'], options)
  if (!snapshot().length) await rm(data, { recursive: true, force: true, maxRetries: 5 })
  else console.error('Inspect isolated fixture before cleanup:', data)
}
