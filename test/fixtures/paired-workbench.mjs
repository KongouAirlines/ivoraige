// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { startHost } from '../../src/app.mjs'
import { serve } from '../../src/http.mjs'
import { setBrowserLanguages } from './browser-owner.mjs'

const html = await readFile(new URL('../../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../../dist/web/app.js', import.meta.url), 'utf8')
export async function until(read, message = 'Expected workbench state was not reached') {
  for (let i = 0; i < 300; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail(message)
}

export async function fixture(t, { settings = false, mcp = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-project-web-'))
  let app, server
  let cookie = ''
  let csrfToken
  const imports = []
  const joins = []
  const writes = []
  const windows = new Set()
  const streams = new Set()
  t.after(async () => {
    for (const stream of streams) stream.close()
    for (const window of windows) window.close()
    await server?.close()
    await app?.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const target = { store: join(root, 'records.sqlite'), registryRoot: join(root, 'registry') }
  app = await startHost({ ...target,
    ...(settings ? { settingsDir: join(root, 'settings') } : {}) })
  server = await serve(app, { port: 0, mcp })
  function mount(hash, { bootstrap = false, savedTask, savedLocation, liveEvents = false, beforeFetch, beforeMount } = {}) {
    const fragment = bootstrap ? '#owner=' + app.host.browserBootstrap().credential : hash
    const dom = new JSDOM(html, { url: server.url + '/' + fragment,
      runScripts: 'outside-only', pretendToBeVisual: true })
    const { window } = dom
    setBrowserLanguages(window, ['zh-CN'])
    windows.add(window)
    window.structuredClone = structuredClone
    window.Headers = globalThis.Headers
    // The browser fixture forwards fetch to Node; use Node's matching signal classes.
    window.AbortController = globalThis.AbortController
    window.AbortSignal = globalThis.AbortSignal
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    const ownedStreams = new Set()
    const reads = []
    // JSDOM has no EventSource. Exercise the real HTTP stream with a bounded SSE reader.
    window.EventSource = class {
      constructor(path) {
        this.listeners = new Map()
        this.controller = new AbortController()
        streams.add(this); ownedStreams.add(this)
        if (liveEvents) void this.read(path)
      }
      addEventListener(type, listener) { this.listeners.set(type, listener) }
      async read(path) {
        try {
          const response = await fetch(new URL(path, server.url), {
            headers: { Cookie: cookie }, signal: this.controller.signal,
          })
          assert.equal(response.status, 200)
          const decoder = new TextDecoder()
          let pending = ''
          for await (const chunk of response.body) {
            pending += decoder.decode(chunk, { stream: true }).replaceAll('\r\n', '\n')
            let end
            while ((end = pending.indexOf('\n\n')) !== -1) {
              const frame = pending.slice(0, end).split('\n')
              pending = pending.slice(end + 2)
              const type = frame.find(line => line.startsWith('event:'))?.slice(6).trim()
              const data = frame.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
              if (type && data) this.listeners.get(type)?.({ data })
            }
          }
        } catch (error) { if (!this.controller.signal.aborted) this.onerror?.(error) }
      }
      close() { this.controller.abort(); streams.delete(this); ownedStreams.delete(this) }
    }
    const key = 'ivoraige.focused-task.' + app.dataDomainRef
    if (savedTask) window.localStorage.setItem(key, savedTask)
    if (savedLocation) window.localStorage.setItem(key + '.location', savedLocation)
    window.fetch = async (path, options = {}) => {
      if (!options.method || options.method === 'GET') reads.push(String(path))
      const headers = new Headers(options.headers)
      if (cookie) headers.set('Cookie', cookie)
      if (options.method && options.method !== 'GET') headers.set('Origin', server.url)
      if (String(path) === '/api/documents/import') imports.push(JSON.parse(options.body))
      if (options.method && options.method !== 'GET') writes.push(String(path))
      if (beforeFetch) await beforeFetch(String(path), options)
      const response = await fetch(new URL(path, server.url), { ...options, headers })
      // A second paired window can rotate CSRF; count admitted writes, not rejected retries.
      if (response.ok && /^\/api\/projects\/[^/]+\/documents$/.test(String(path)) && options.method === 'POST')
        joins.push(JSON.parse(options.body))
      if (response.headers.has('set-cookie')) {
        cookie = response.headers.get('set-cookie').split(';')[0]
        if (mcp) ({ csrfToken } = await response.clone().json())
      }
      return response
    }
    beforeMount?.(window)
    window.eval(bundle)
    return { window, doc: window.document, reads, close() {
      for (const stream of ownedStreams) stream.close()
      windows.delete(window); window.close()
    } }
  }
  return { app, imports, joins, writes, mount, target, url: server.url,
    ownerHeaders: () => ({ Cookie: cookie, Origin: server.url, 'X-Ivoraige-CSRF': csrfToken }) }
}
