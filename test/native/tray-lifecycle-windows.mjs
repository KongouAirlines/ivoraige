// Opt-in Windows acceptance. Use a disposable interactive desktop with WebView2.
// Only the fixture's tray receives menu input. The model never leaves loopback.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../../src/app.mjs'
import { attachHost } from '../../src/host-bootstrap.mjs'
import { desktopPreferences, shellKey } from '../../src/desktop-preferences.mjs'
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
const summary = () => host.client.request('shellStatus')
const attach = () => eventually(() => attachHost({ store }).catch(() => null), 'No resident owner')
let requests = 0, finish
const model = createServer(async (req, res) => {
  for await (const _ of req) {}
  requests++
  finish = () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Synthetic result' }, index: 0,
      finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  }
})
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

async function connect(mode) {
  const target = await eventually(async () => {
    for (const file of [join(profile, 'EBWebView', 'DevToolsActivePort'), join(profile, 'DevToolsActivePort')]) {
      try {
        port = Number((await readFile(file, 'utf8')).split(/\r?\n/)[0])
        if (!Number.isInteger(port) || port < 1 || port > 65535) continue
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(500) })
        return (await response.json()).find(t => t.type === 'page' && new URL(t.url).searchParams.get('view') === mode)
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

async function closeWindow(cancel = false) {
  let asked = 0
  if (cancel) {
    await request('Page.enable')
    ws.addEventListener('message', event => {
      const { method, params } = JSON.parse(event.data)
      if (method === 'Page.javascriptDialogOpening' && params.type === 'confirm') {
        asked++
        ws.send(JSON.stringify({ id: ++sequence, method: 'Page.handleJavaScriptDialog', params: { accept: false } }))
      }
    })
  }
  await caption('close')
  if (cancel) {
    await eventually(() => asked, 'Unsaved edit did not prompt')
    await delay(650)
    assert.equal(asked, 1, 'Cancelled close replayed')
  }
  else ws.close()
}

try {
  await launch('--tray-only', '--no-host')
  await delay(900)
  const icon = measure('icon only', snapshot())
  assert.deepEqual(icon.map(p => p.Name), [tray])
  await menu(6)
  await eventually(() => !snapshot().length, 'Tray did not exit')
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  const seed = await createApp({ store, settingsDir, components: { directory: join(data, 'components') } })
  let doc
  try {
    await seed.operations.invoke('updateSettings', { provider: 'local-probe', model: 'mock',
      api: 'openai-completions', baseURL: `http://127.0.0.1:${model.address().port}/v1`,
      credentialRef: 'LOCAL_PROBE', contextWindow: 8192, maxTokens: 512, select: true })
    await seed.operations.invoke('setCredential', { ref: 'LOCAL_PROBE', value: 'synthetic-only' })
    doc = (await seed.records.importDocument({ format: 'txt', content: 'The room is quiet.' }, { language: 'en' })).document
  } finally { await seed.dispose() }

  await launch()
  await connect('desktop')
  console.log('Connected to desktop')
  await eventually(() => evaluate('Boolean(document.querySelector(".welcome-page"))'), 'Pairing failed')
  host = await attach()
  const generation = host.generation
  await menu(1)
  await menu(9)
  await eventually(async () => (await summary()).mcp.enabled, 'MCP did not start')
  await menu(10)
  await eventually(async () => !(await summary()).mcp.enabled, 'MCP did not stop')
  assert.equal((await summary()).generation, generation)
  console.log('HTTP MCP on/off')
  const { taskId } = JSON.parse(execFileSync(process.execPath, ['src/cli.mjs', '--store', store, '--settings-dir', settingsDir,
    '--json', '--no-wait', 'translate', doc.id, '--target-lang', 'zh'], options))
  await eventually(() => finish, 'Model never received translation')
  const hash = '#/tasks/' + taskId
  const focused = () => evaluate(`location.hash === ${JSON.stringify(hash)} && Boolean(document.querySelector(".task-detail"))`)
  await evaluate('location.hash = ' + JSON.stringify(hash))
  await eventually(focused, 'Task not visible')
  const open = measure('translating', snapshot())
  assert.equal(named(open, desktop).length, 1)
  assert.ok(named(open, renderer).length)
  assert.equal((await summary()).running, 1)
  await closeWindow()
  const released = measure('closed while running', await closed())
  assert.equal(named(released, tray).length, 1)
  assert.equal((await summary()).running, 1)
  finish()
  finish = undefined
  await eventually(async () => (await host.operations.invoke('getTask', { taskId })).task.state === 'succeeded', 'Translation failed')
  await menu(3)
  await connect('desktop')
  await eventually(focused, 'Did not restore the same task')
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
  assert.equal((await summary()).generation, generation)
  const tasks = await host.operations.invoke('listTasks', {})
  assert.deepEqual(tasks.items.map(task => task.id), [taskId])
  assert.equal(requests, 1)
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
  await closeWindow(true)
  await delay(350)
  assert.equal(await edit(previous), '12345')
  console.log('Repeated settings open and cancelled close retained draft')
  await delay(250)
  await closeWindow()
  await closed()
  await menu(6)
  await eventually(() => !named(snapshot(), tray).length, 'Tray still running')
  assert.equal((await summary()).generation, generation)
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
  await expectState('visible')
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
  console.log('Minimize and close hid the same view, tray exit revealed it, desktop-only exit kept the host')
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
  await host.dispose()
  host = undefined
  await menu(4)
  await connect('desktop-settings')
  await evaluate('location.hash = "#/settings/general"')
  await choose('desktopOnly', false)
  await closeWindow()
  await closed()
  await menu(3)
  await connect('desktop')
  await menu(1)
  await menu(11)
  await eventually(() => !snapshot().length, 'Full exit left processes')
  console.log('Full exit released tray, desktop, WebView2 and owner')
} catch (error) {
  console.error(error.message)
  throw error
} finally {
  ws?.close()
  if (finish) finish()
  await host?.dispose()
  model.closeAllConnections()
  model.close()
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
