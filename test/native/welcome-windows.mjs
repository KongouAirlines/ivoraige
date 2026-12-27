// An opt-in smoke in a disposable Windows runner, not a production debug flag.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

assert.equal(process.platform, 'win32', 'Requires a real Windows WebView2')
const data = await mkdtemp(join(tmpdir(), 'ivoraige-desktop-smoke-'))
const env = { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: join(data, 'registry') }
const profile = join(data, 'webview')
const child = spawn(process.execPath, ['scripts/desktop.mjs', '--binary', 'desktop/target/debug/ivoraige-desktop.exe', '--data-dir', data], {
  env: { ...env, IVORAIGE_DESKTOP_DIAGNOSTICS: '1', WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' },
  stdio: 'inherit', windowsHide: true,
})
let port
let ws
let pending
let sequence = 0
async function eventually(read, reason) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`Desktop exited early (${child.exitCode}): ${reason}`)
    const result = await read()
    if (result) return result
    await delay(250)
  }
  throw new Error(reason)
}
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
try {
  port = await eventually(async () => {
    for (const file of [join(profile, 'EBWebView', 'DevToolsActivePort'), join(profile, 'DevToolsActivePort')]) {
      try {
        const line = (await readFile(file, 'utf8')).split(/\r?\n/)[0]
        if (/^[1-9]\d{0,4}$/.test(line) && Number(line) < 65536) return Number(line)
      } catch { /* The isolated WebView2 profile is not ready. */ }
    }
    return null
  }, 'WebView2 did not publish its debug port in the isolated test profile')
  const findView = mode => eventually(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) })
      return (await response.json()).find(target => target.type === 'page' &&
        new URL(target.url).searchParams.get('view') === mode)
    } catch { return null }
  }, `WebView2 debug port is ready but no ${mode} page appeared`)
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
  const mainWindow = await findView('desktop')
  await attach(mainWindow)
  const fitsWorkArea = 'innerWidth <= screen.availWidth && innerHeight <= screen.availHeight'
  assert.equal(await evaluate(fitsWorkArea), true, 'The opening workbench must fit above the taskbar at the current DPI')
  await eventually(() => evaluate('Boolean(document.querySelector(".sidebar .workspace-nav") && document.querySelector(".welcome-page"))'),
    'Owner pairing did not render the shared home')
  await eventually(() => evaluate(`Boolean(document.querySelector('.setup-scene[data-step="welcome"]'))`),
    'Fresh desktop did not enter setup after pairing')
  await evaluate(`document.querySelector('[data-setup-next]').click(); true`)
  await eventually(() => evaluate(`Boolean(document.querySelector('.setup-scene[data-step="locale"] .language-globe'))`),
    'Interface language did not open')
  await evaluate(`document.querySelector('[data-setup-skip]').click(); true`)
  await eventually(() => evaluate(`!document.querySelector('.setup-scene[data-step], .sidebar[inert]')`),
    'Skipping setup did not release the home controls')
  const integratedFrame = `(() => {
    const chrome = document.querySelector('.desktop-window-controls')
    if (!chrome || document.documentElement.dataset.desktopChrome !== 'integrated') return false
    const rect = chrome.getBoundingClientRect()
    return rect.top < 10 && rect.right > innerWidth - 12 &&
      getComputedStyle(chrome).position === 'fixed' &&
      getComputedStyle(chrome).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      Array.from(chrome.querySelectorAll('button')).map(button => button.dataset.windowAction)
        .join() === 'minimize,maximize,close'
  })()`
  assert.equal(await evaluate(integratedFrame), true, 'Window controls must lie on the app canvas without a separate row')
  const windowSize = () => evaluate('`${innerWidth}x${innerHeight}`')
  async function clickMaximize() {
    const [x, y] = await evaluate(`(() => {
      const r = document.querySelector('[data-window-action="maximize"]').getBoundingClientRect()
      return [r.x + r.width / 2, r.y + r.height / 2]
    })()`)
    await request('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await request('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const originalSize = await windowSize()
  await clickMaximize()
  await eventually(async () => await windowSize() !== originalSize, 'Integrated maximize did not resize the native window')
  await clickMaximize()
  await eventually(async () => await windowSize() === originalSize, 'Integrated restore did not restore the native window')

  await request('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await eventually(() => evaluate("document.documentElement.dataset.theme === 'day'"), 'Light theme did not activate')
  assert.equal(await evaluate(`Boolean(
    document.querySelector('.language-globe [data-accent="0"]') &&
    document.querySelector('.language-globe [data-accent="1"]') &&
    getComputedStyle(document.querySelector('.welcome-work')).backgroundColor === 'rgba(0, 0, 0, 0)' &&
    !document.querySelector('.welcome-masthead, .welcome-intro')
  )`), true, 'The desktop must render the shared background and left rail')
  const screenshot = await request('Page.captureScreenshot', { format: 'png' })
  await writeFile('desktop-welcome.png', Buffer.from(screenshot.data, 'base64'))

  await evaluate(`document.querySelector('.sidebar a[href="/?view=desktop-settings"]').click(); true`)
  await attach(await findView('desktop-settings'))
  await eventually(() => evaluate('Boolean(document.querySelector(".appearance-settings"))'), 'Standalone settings did not open')
  assert.equal(await evaluate(integratedFrame), true, 'The independent settings window must also use integrated controls')
  assert.equal(await evaluate(fitsWorkArea), true, 'The opening settings window must fit the work area')
  assert.equal(await evaluate('Boolean(document.querySelector("main.standalone-settings") && !document.querySelector(".sidebar"))'), true)
  await evaluate(`(() => {
    const [theme, globe] = document.querySelectorAll('.appearance-settings select');
    theme.value = 'dark'; theme.dispatchEvent(new Event('change', { bubbles: true }));
    globe.value = 'off'; globe.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
  await attach(mainWindow)
  await eventually(() => evaluate(`document.documentElement.dataset.theme === 'night' && !document.querySelector('.language-globe')`),
    'Standalone settings did not update the workbench appearance')
  await evaluate(`document.querySelector('.welcome-page a[href="#/projects?new=1"]').click(); true`)
  await eventually(() => evaluate(`document.activeElement?.id === 'project-title'`), 'New project did not focus its name field')
  await evaluate(`(() => {
    const input = document.getElementById('project-title');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Windows sample project');
    input.dispatchEvent(new Event('input', {bubbles: true}));
    return true;
  })()`)
  await eventually(() => evaluate('!document.querySelector(".project-create button").disabled'),
    'Project create action did not enable')
  await evaluate(`document.querySelector('.project-create button').click(); true`)
  await eventually(() => evaluate(`document.querySelector('.project-detail h1')?.textContent === 'Windows sample project'`),
    'The native window did not create and open its project')
  await evaluate(`document.querySelector('.sidebar a[href="#/translate"]').click(); true`)
  await eventually(() => evaluate(`Boolean(document.querySelector('main[aria-label="文本翻译"]'))`),
    'The native window did not open shared text translation')
  await evaluate(`(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    for (const [id, value] of [['ordinary-source', 'Please close the door when you leave.'], ['ordinary-result', '离开时请关门。']]) {
      const input = document.getElementById(id);
      setter.call(input, value);
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }
    return true;
  })()`)
  await eventually(() => evaluate(`Array.from(document.querySelectorAll('main button')).some(button =>
    button.textContent === '保存文本' && !button.disabled)`), 'Saving a draft without a model did not enable')
  await evaluate(`Array.from(document.querySelectorAll('main button')).find(button => button.textContent === '保存文本').click(); true`)
  await eventually(() => evaluate(`Array.from(document.querySelectorAll('main button')).some(button =>
    button.textContent === '接受此草稿' && !button.disabled)`), 'The saved draft was not offered separately for acceptance')
  console.log('Windows WebView2: shared Home, appearance, project, and manual text draft passed')
} finally {
  ws?.close()
  spawnSync(process.execPath, ['src/launch.mjs', 'host', 'exit', '--store', join(data, 'store.sqlite'), '--budget-ms', '15000'],
    { env, stdio: 'ignore', timeout: 18000, windowsHide: true })
  if (child.pid && child.exitCode === null)
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
