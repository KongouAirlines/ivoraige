// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Only the disposable profile's debugger may authorize exit observations.
const processGroups = new WeakSet()
const browserPath = /^\/devtools\/browser\/[\da-z-]{1,80}$/i
const targetId = /^[\da-z-]{1,80}$/i

async function eventually(read, label, timeout = 10_000) {
  const deadline = performance.now() + timeout
  do {
    const result = await read()
    if (result) return result
    await delay(100)
  } while (performance.now() < deadline)
  throw new Error('Timed out waiting for ' + label)
}

async function profileEndpoint(data, name) {
  let file
  try {
    const path = await realpath(join(data, name))
    assert.ok(relative(data, path).toLowerCase() === name.toLowerCase(),
      'WebView2 debugger file must remain inside the isolated profile')
    file = await open(path, 'r')
    if (!(await file.stat()).isFile()) return
    const buffer = Buffer.alloc(512)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead === buffer.length) return
    const [portText, pathText, ...extra] = buffer.toString('utf8', 0, bytesRead).trimEnd().split(/\r?\n/)
    const port = Number(portText)
    if (!extra.length && /^[1-9]\d{0,4}$/.test(portText) && port < 65536 && browserPath.test(pathText))
      return { port, path: pathText }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  } finally { await file?.close() }
}

function socketMatches(value, port, path) {
  const url = typeof value === 'string' ? URL.parse(value) : null
  return url?.href === `ws://127.0.0.1:${port}${path}`
}

async function readDebugger(port, path) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      signal: AbortSignal.timeout(1200), redirect: 'error',
    })
    if (response.ok) return await response.json()
    await response.body?.cancel()
  } catch { /* The test profile may publish the port before it accepts requests. */ }
}

async function connect(port, path) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  const close = () => {
    if (socket.readyState < WebSocket.CLOSING) socket.close()
  }
  try { await once(socket, 'open', { signal: AbortSignal.timeout(4000) }) }
  catch {
    close()
    throw new Error('Could not connect to the isolated WebView2 debugger')
  }

  let sequence = 0, pending
  const settle = (error, result) => {
    if (!pending) return
    const request = pending
    pending = undefined
    clearTimeout(request.timer)
    if (error) request.reject(error)
    else request.resolve(result)
  }
  socket.addEventListener('close', () => settle(new Error('WebView2 debugger closed')))
  socket.addEventListener('error', () => settle(new Error('WebView2 debugger connection failed')))
  socket.addEventListener('message', ({ data }) => {
    let message
    try { message = JSON.parse(data) }
    catch { settle(new Error('Invalid WebView2 debugger response')); return }
    if (!pending || message?.id !== pending.id) return
    if (message.error) settle(new Error('WebView2 refused ' + pending.method))
    else settle(null, message.result)
  })
  function call(method, params = {}) {
    assert.ok(!pending && socket.readyState === WebSocket.OPEN, 'WebView2 debugger request unavailable')
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(new Error('WebView2 did not answer ' + method)), 4000)
      pending = { id, method, timer, resolve, reject }
      try { socket.send(JSON.stringify({ id, method, params })) }
      catch { settle(new Error('Could not send WebView2 debugger request')) }
    })
  }
  return { call, close }
}

export async function ownWorkbench({ data, origin, cleanup }) {
  assert.equal(process.platform, 'win32', 'Requires a real Windows WebView2')
  assert.ok(isAbsolute(data) && typeof cleanup === 'function', 'Expected isolated test data and cleanup')
  const owner = URL.parse(origin)
  assert.ok(owner?.protocol === 'http:' && owner.hostname === '127.0.0.1' &&
    owner.port && owner.origin === origin, 'Expected the confirmed loopback owner origin')
  data = await realpath(data)
  const { port, path } = await eventually(async () => {
    for (const name of [join('profile', 'EBWebView', 'DevToolsActivePort'), join('profile', 'DevToolsActivePort')]) {
      const endpoint = await profileEndpoint(data, name)
      if (!endpoint) continue
      const version = await readDebugger(endpoint.port, '/json/version')
      if (socketMatches(version?.webSocketDebuggerUrl, endpoint.port, endpoint.path)) return endpoint
    }
  }, 'the isolated WebView2 browser endpoint')

  let browser, page
  const close = () => { page?.close(); browser?.close() }
  try {
    browser = await connect(port, path)
    const tab = await eventually(async () => {
      const targets = await readDebugger(port, '/json/list')
      return Array.isArray(targets) && targets.find(item => {
        if (item?.type !== 'page' || typeof item.id !== 'string' || !targetId.test(item.id) ||
            typeof item.url !== 'string') return false
        const url = URL.parse(item.url)
        return url?.origin === origin && !url.username && !url.password &&
          url.searchParams.get('view') === 'desktop' &&
          socketMatches(item.webSocketDebuggerUrl, port, '/devtools/page/' + item.id)
      })
    }, 'the paired WebView2 workbench')
    await browser.call('Browser.getVersion')
    page = await connect(port, '/devtools/page/' + tab.id)
    cleanup(close)
  } catch (error) { close(); throw error }

  async function evaluate(expression) {
    const reply = await page.call('Runtime.evaluate', {
      expression: `location.origin === ${JSON.stringify(origin)} &&
        new URLSearchParams(location.search).get('view') === 'desktop' ?
          { value: (${expression}) } : null`,
      returnByValue: true,
    })
    assert.ok(!reply.exceptionDetails && reply.result?.value, 'Could not evaluate the paired WebView2 workbench')
    return reply.result.value.value
  }

  async function select(id) {
    const list = '.welcome-page a[href="#/tasks"]'
    await eventually(() => evaluate(`!!document.querySelector(${JSON.stringify(list)})`), 'the task list link')
    await evaluate(`(document.querySelector(${JSON.stringify(list)}).click(), true)`)
    const target = JSON.stringify('#/tasks/' + encodeURIComponent(id))
    const link = `Array.from(document.querySelectorAll('.task-card h3 a')).find(link => link.hash === ${target})`
    await eventually(() => evaluate(`!!(${link})`), 'the task in the workbench list')
    await evaluate(`((${link}).click(), true)`)
  }

  async function check(id, state) {
    assert.ok(typeof state === 'string' && /^[a-z][a-z0-9-]*$/.test(state), 'Invalid expected task state')
    const target = JSON.stringify('#/tasks/' + encodeURIComponent(id))
    const badge = JSON.stringify('.task-detail .task-card .status-' + state)
    await eventually(() => evaluate(`location.hash === ${target} &&
      document.querySelector('.task-detail .task-reference code')?.textContent === ${JSON.stringify(id)} &&
      !!document.querySelector(${badge})`), 'the expected workbench task state')
  }

  async function beforeClose() {
    try {
      const { processInfo } = await browser.call('SystemInfo.getProcessInfo')
      assert.ok(Array.isArray(processInfo), 'Missing process list from the owned WebView2 debugger')
      const reported = processInfo.filter(item => Number.isInteger(item?.id) && item.id > 0)
      assert.ok(reported.some(item => item.type === 'browser') && reported.some(item => item.type === 'renderer') &&
        reported.every(({ id }) => id <= 0x7fffffff && id !== process.pid),
      'Expected browser and renderer PIDs from the owned WebView2 debugger')
      const pids = Object.freeze([...new Set(reported.map(item => item.id))])
      processGroups.add(pids)
      return pids
    } finally { close() }
  }
  return { select, check, beforeClose }
}

export async function assertViewsReleased(pids) {
  assert.ok(processGroups.has(pids), 'Expected PIDs collected by the owned WebView2 debugger')
  await eventually(() => pids.every(pid => {
    try { process.kill(pid, 0); return false }
    catch (error) {
      if (error.code === 'ESRCH') return true
      throw error
    }
  }), 'the owned WebView2 browser and its reported processes to exit', 13_000)
}
