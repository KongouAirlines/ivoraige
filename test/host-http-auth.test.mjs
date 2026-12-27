import test from 'node:test'
import assert from 'node:assert/strict'
import { serve } from '../src/http.mjs'
import { createHostSession } from '../src/host-session.mjs'
import { bootstrapOwnerSession, clearOwnerSession } from '../web/host-session.mjs'

function ownerApp() {
  let session
  const state = { dataDomainRef: 'domain-a', generation: 'generation-a', lifetime: 'resident',
    state: 'ready', storeOwnership: 'held', acceptingBusiness: true }
  const host = { lifetime: 'resident', generation: 'generation-a', dataDomainRef: 'domain-a',
    get session() { return session },
    bindHttp(origin) { session = createHostSession({ dataDomainRef: 'domain-a', generation: 'generation-a',
      lifetime: 'resident', origin, isOwnerHeld: () => state.storeOwnership === 'held' }) },
    browserBootstrap() { return session.issueBootstrap() },
    handleControl(action, params) { return action === 'state' ? state : { accepted: true,
      generation: 'generation-a', operationId: 'op-a', action, params } } }
  return { host, operations: { invoke: async () => ({ ok: true }) }, state }
}

test('HTTP refuses ephemeral and anonymous caller-owned facades before listen', async () => {
  await assert.rejects(serve({ operations: {} }, { port: 0 }), { code: 'UNAUTHORIZED' })
  await assert.rejects(serve({ host: { lifetime: 'ephemeral' } }, { port: 0 }), { code: 'CONFLICT' })
})

test('browser removes owner fragment before exchange and keeps CSRF in memory', async () => {
  const token = 'a'.repeat(43)
  const location = { hash: `#owner=${token}`, pathname: '/', search: '?view=1' }
  const history = { state: { screen: 1 }, replaceState(state, title, url) {
    assert.deepEqual(state, { screen: 1 })
    assert.equal(url, '/?view=1')
    location.hash = ''
  } }
  const calls = []
  const result = await bootstrapOwnerSession({ location, history,
    fetchImpl: async (path, options) => {
      assert.equal(location.hash, '')
      calls.push({ path, options })
      return { ok: true, json: async () => ({ csrfToken: 'b'.repeat(43),
        dataDomainRef: 'domain-a', generation: 'generation-a' }) }
    } })
  assert.equal(result.authorized, true)
  assert.equal(calls[0].path, '/api/host/session')
  assert.equal(JSON.parse(calls[0].options.body).credential, token)
  assert.equal(calls[0].options.credentials, 'same-origin')
  clearOwnerSession()
})

test('HTTP private routes require paired owner cookie and CSRF', async t => {
  const app = ownerApp()
  const commands = []
  app.host.desktopPreferences = async command => {
    commands.push(command)
    return { startup: command?.[0] ?? 'desktop' }
  }
  const handleControl = t.mock.method(app.host, 'handleControl')
  let server
  try {
    const updateCalls = []
    const updates = { commands: ['install', 'check', 'download-on'],
      run: async action => { updateCalls.push(action); return { available: true } } }
    try { server = await serve(app, { port: 0, updates }) }
    catch (error) {
      if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code)) {
        t.skip('Local sandbox does not permit loopback listening'); return
      }
      throw error
    }
    const origin = server.url
    const request = (path, options = {}) => fetch(`${origin}${path}`, { cache: 'no-store', ...options })
    for (const path of ['/api/instance', '/api/host/state?expectedGeneration=generation-a',
      '/api/events', '/api/events/state', '/api/state', '/api/operations',
      '/api/artifacts/one/download', '/api/desktop-updates', '/api/plugins', '/mcp']) {
      assert.equal((await request(path)).status, 401, path)
    }
    for (const path of ['/api/components/install', '/api/components/local', '/api/desktop-updates',
      '/api/operations/componentInstall', '/api/plugins/change', '/api/operations/pluginChange', '/api/host-control']) {
      assert.equal((await request(path, { method: 'POST', headers: { Origin: origin,
        'Content-Type': 'application/json' }, body: '{}' })).status, 401, path)
    }
    const credential = app.host.browserBootstrap().credential
    assert.equal((await request('/api/host/session', { method: 'POST', headers: { Origin: 'http://localhost:55',
      'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) })).status, 403)
    const exchanged = await request('/api/host/session', { method: 'POST', headers: { Origin: origin,
      'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) })
    assert.equal(exchanged.status, 200)
    const cookie = exchanged.headers.get('set-cookie').split(';')[0]
    const { csrfToken } = await exchanged.json()
    assert.equal((await request('/api/host/session', { method: 'POST', headers: { Origin: origin,
      'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) })).status, 401)
    assert.equal((await request('/api/plugins/change', { method: 'POST', headers: { Cookie: cookie, Origin: origin,
      'Content-Type': 'application/octet-stream', 'X-Ivoraige-Import': '{"id":"babeldoc","action":"install"}' },
      body: 'untrusted' })).status, 403)
    const preferences = '/api/desktop-preferences'
    // Even a valid shared cookie must not let an old page consume replacement
    // data, rotate another window's CSRF token or dispatch to its tray.
    const stale = { Cookie: cookie, Origin: origin, 'X-Ivoraige-Generation': 'previous',
      'X-Ivoraige-CSRF': csrfToken, 'Content-Type': 'application/json' }
    for (const [path, method] of [[preferences, 'GET'], [preferences, 'POST'], ['/api/host/session/refresh', 'POST']]) {
      const response = await request(path, { method, headers: stale,
        ...(method === 'POST' ? { body: JSON.stringify({ autoHost: true }) } : {}) })
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('X-Ivoraige-CSRF-Refresh'), null)
    }
    assert.deepEqual(commands, [])
    assert.equal((await request(preferences)).status, 401)
    const save = (body, token = csrfToken) => request(preferences, { method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Ivoraige-CSRF': token },
      body: JSON.stringify(body) })
    assert.equal((await save({ login: true }, 'bad')).status, 403)
    for (const body of [{ startup: 'other' }, { login: 'yes' }, { hide: true, login: false }, { binary: 'x' }])
      assert.equal((await save(body)).status, 400)
    assert.deepEqual(commands, [])
    assert.equal((await (await request(preferences, { headers: { Cookie: cookie } })).json()).preferences.startup, 'desktop')
    assert.equal((await (await save({ startup: 'tray' })).json()).preferences.startup, 'tray')
    assert.equal((await save({ autoHost: false })).status, 200)
    assert.deepEqual(commands, [undefined, ['tray', '1'], ['autoHost', '0']])
    const control = (action, params = {}, token = csrfToken, generation = 'generation-a', fields = {}) =>
      request('/api/host-control', { method: 'POST', headers: { Cookie: cookie, Origin: origin,
        ...(token ? { 'X-Ivoraige-CSRF': token } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify({ interfaceVersion: 'HostControl@1', minor: 0, requestId: 'test-request',
          action, expectedGeneration: generation, params, ...fields }) })
    const update = (body, token = csrfToken) => request('/api/desktop-updates', {
      method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json',
        ...(token ? { 'X-Ivoraige-CSRF': token } : {}) }, body: JSON.stringify(body),
    })
    assert.equal((await update({ action: 'install' }, null)).status, 403)
    assert.equal((await update({ action: 'check', manifest: 'https://example.invalid/' })).status, 400)
    assert.equal((await update({ action: 'boot' })).status, 400)
    assert.equal((await update({ action: 'rollback' })).status, 400)
    assert.equal((await update({ action: 'core' })).status, 400)
    assert.equal((await update({ action: 'web' })).status, 400)
    assert.equal((await update({ action: 'desktop' })).status, 400)
    assert.equal((await update({ action: 'install', silent: true })).status, 400)
    assert.deepEqual(updateCalls, [])
    assert.equal((await update({ action: 'download-on' })).status, 200)
    assert.deepEqual(updateCalls, ['download-on'])
    const missingCsrf = await control('state', {}, null)
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.headers.get('X-Ivoraige-CSRF-Refresh'), 'required')
    const foreign = await request('/api/host-control', { method: 'POST',
      headers: { Cookie: cookie, Origin: 'http://localhost:55' }, body: '{}' })
    assert.equal(foreign.status, 403)
    assert.equal(foreign.headers.get('X-Ivoraige-CSRF-Refresh'), null)
    const state = await control('state')
    assert.equal(state.status, 200)
    assert.equal((await state.json()).requestId, 'test-request')
    assert.equal((await control('drain', { budgetMs: 100 })).status, 200)
    assert.equal((await control('state', {}, csrfToken, 'wrong')).status, 409)
    const previousCalls = handleControl.mock.callCount()
    for (const [action, params] of [['exit', { budgetMs: 100 }], ['state', {}]]) {
      const response = await control(action, params, csrfToken, 'generation-a', { expectedProcess: 'process-a' })
      assert.equal(response.status, 400)
      const { error } = await response.json()
      assert.equal(error.code, 'INVALID_ARGUMENT')
      assert.equal(error.details.reason, 'invalid-request')
    }
    assert.equal(handleControl.mock.callCount(), previousCalls)
    const exit = await control('exit', { budgetMs: 100 })
    assert.equal(exit.status, 200)
    assert.equal((await exit.json()).accepted, true)
    assert.deepEqual(handleControl.mock.calls.at(-1).arguments,
      ['exit', { budgetMs: 100, expectedGeneration: 'generation-a' }])
    assert.equal((await request('/api/host/state', { headers: { Cookie: cookie } })).status, 404)
    assert.equal((await request('/api/instance', { headers: { Cookie: cookie } })).status, 404)
    assert.equal((await request('/api/host/session/refresh', { method: 'POST',
      headers: { Cookie: cookie } })).status, 403)
    assert.equal((await request('/api/host/session/refresh', { method: 'POST',
      headers: { Cookie: cookie, Origin: 'http://localhost:55' } })).status, 403)
    const refreshed = await request('/api/host/session/refresh', { method: 'POST',
      headers: { Cookie: cookie, Origin: origin } })
    assert.equal(refreshed.status, 200)
    const nextToken = (await refreshed.json()).csrfToken
    assert.notEqual(nextToken, csrfToken)
    assert.equal((await control('drain', { budgetMs: 100 })).status, 403)
    app.state.storeOwnership = 'released'
    assert.equal((await request('/api/instance', { headers: { Cookie: cookie } })).status, 401)
  } finally { await server?.close() }
})

test('browser reload refreshes CSRF using same-origin POST rather than cookie-only GET', async () => {
  let calls = 0
  const result = await bootstrapOwnerSession({ location: { hash: '', pathname: '/', search: '' },
    history: {}, fetchImpl: async (path, options) => {
      calls++
      assert.equal(path, '/api/host/session/refresh')
      assert.equal(options.method, 'POST')
      assert.equal(options.credentials, 'same-origin')
      return { ok: true, json: async () => ({ csrfToken: 'c'.repeat(43), dataDomainRef: 'd', generation: 'g' }) }
    } })
  assert.equal(calls, 1)
  assert.equal(result.authorized, true)
  clearOwnerSession()
})

test('independent browser pages recover rotating CSRF and re-pairing without replaying business failures', async t => {
  const app = ownerApp()
  let invocations = 0
  app.operations.invoke = async () => {
    invocations++
    return { ok: true }
  }
  let server
  try { server = await serve(app, { port: 0 }) }
  catch (error) {
    if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code)) {
      t.skip('Local sandbox does not permit loopback listening'); return
    }
    throw error
  }
  const original = { fetch: globalThis.fetch, location: globalThis.location, window: globalThis.window }
  let cookie = '', lost = 0
  const origin = server.url
  const browserFetch = async (path, options = {}) => {
    const headers = new Headers(options.headers)
    headers.set('Origin', origin)
    if (cookie) headers.set('Cookie', cookie)
    const response = await original.fetch(new URL(path, origin), { ...options, headers })
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    return response
  }
  globalThis.fetch = browserFetch
  globalThis.location = { origin }
  globalThis.window = { dispatchEvent() { lost++ } }
  try {
    // Distinct module instances model two independent page-memory contexts.
    const pageA = await import('../web/host-session.mjs?page=A')
    const pageB = await import('../web/host-session.mjs?page=B')
    const start = async (page, credential = null) => {
      const location = { hash: credential ? `#owner=${credential}` : '', pathname: '/', search: '' }
      return page.bootstrapOwnerSession({ location, history: { replaceState() { location.hash = '' } },
        fetchImpl: browserFetch })
    }
    assert.equal((await start(pageA, app.host.browserBootstrap().credential)).authorized, true)
    assert.equal((await start(pageB)).authorized, true)
    const write = page => page.ownerFetch('/api/components/catalog', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' })
    for (const page of [pageA, pageB, pageA, pageB]) assert.equal((await write(page)).status, 200)
    assert.equal(invocations, 4)
    // Launching a newly paired page changes the shared cookie as well.
    assert.equal((await start(pageB, app.host.browserBootstrap().credential)).authorized, true)
    assert.equal((await write(pageA)).status, 200)
    assert.equal((await write(pageB)).status, 200)
    assert.equal(invocations, 6)
    // Deliberately use the same public error reason from inside an operation:
    // only the HTTP authentication boundary adds the replay permission header.
    const { KernelError } = await import('../src/errors.mjs')
    app.operations.invoke = async () => { invocations++; throw new KernelError('FORBIDDEN_HOST',
      'Business denied', { reason: 'owner-csrf-stale' }) }
    assert.equal((await write(pageB)).status, 403)
    assert.equal(invocations, 7)
    assert.equal(lost, 0)
    app.state.storeOwnership = 'released'
    assert.equal((await write(pageB)).status, 401)
    assert.equal(lost, 1)
  } finally {
    Object.assign(globalThis, original)
    await server.close()
  }
})

test('browser retries pre-dispatch CSRF failure at most once and preserves editor on a second race', async () => {
  const page = await import('../web/host-session.mjs?page=race')
  await page.bootstrapOwnerSession({ location: { hash: '', pathname: '/', search: '' }, history: {},
    fetchImpl: async () => new Response(JSON.stringify({ csrfToken: 'a'.repeat(43), dataDomainRef: 'd', generation: 'g' })) })
  const original = { fetch: globalThis.fetch, location: globalThis.location, window: globalThis.window }
  let writes = 0, refreshes = 0, lost = 0
  globalThis.location = { origin: 'http://127.0.0.1:1234' }
  globalThis.window = { dispatchEvent() { lost++ } }
  globalThis.fetch = async path => {
    if (path.endsWith('/refresh')) {
      refreshes++
      return new Response(JSON.stringify({ csrfToken: 'b'.repeat(43), dataDomainRef: 'd', generation: 'g' }))
    }
    writes++
    return new Response('{}', { status: 403, headers: { 'X-Ivoraige-CSRF-Refresh': 'required' } })
  }
  try {
    assert.equal((await page.ownerFetch('/api/example', { method: 'POST', body: '{}' })).status, 403)
    assert.equal(writes, 2)
    assert.equal(refreshes, 1)
    assert.equal(lost, 0)
  } finally { Object.assign(globalThis, original) }
})

for (const scenario of ['generation', 'dataDomainRef', 'late refresh', 'lost response']) {
  test('old page cannot replay a write after ' + scenario, async t => {
    const page = await import('../web/host-session.mjs?expired=' + encodeURIComponent(scenario))
    const first = { generation: 'first', dataDomainRef: 'here', csrfToken: 'a'.repeat(43) }
    const original = { fetch: globalThis.fetch, location: globalThis.location, window: globalThis.window }
    t.after(() => Object.assign(globalThis, original))
    globalThis.location = { origin: 'http://127.0.0.1:1234', hash: '' }
    let requests = 0, lost = 0
    globalThis.window = { dispatchEvent() { lost++ } }
    const started = Promise.withResolvers()
    const refresh = Promise.withResolvers()
    globalThis.fetch = async (path, options) => {
      assert.equal(new Headers(options.headers).get('X-Ivoraige-Generation'), 'first')
      if (path.endsWith('/refresh')) {
        started.resolve()
        return refresh.promise
      }
      if (options.method === 'GET') return new Response('{}', { status: 401 })
      requests++
      if (scenario === 'lost response') throw new Error('Connection closed after dispatch')
      return new Response('{}', { status: 403, headers: { 'X-Ivoraige-CSRF-Refresh': 'required' } })
    }
    await page.bootstrapOwnerSession({ fetchImpl: async () => Response.json(first) })
    const write = () => page.ownerFetch('/api/example', { method: 'PATCH', body: '{}' })
    if (scenario === 'lost response') {
      await assert.rejects(write(), /after dispatch/)
      assert.equal(requests, 1)
      assert.equal(lost, 0)
      return
    }
    const pending = write()
    await Promise.race([started.promise, pending.then(() => assert.fail('Expected a refresh'))])
    const next = { ...first, csrfToken: 'b'.repeat(43) }
    if (scenario === 'late refresh') assert.equal((await page.ownerFetch('/api/tasks')).status, 401)
    else next[scenario] = 'other'
    refresh.resolve(Response.json(next))
    await assert.rejects(pending, /authorization required/)
    await assert.rejects(write(), /authorization required/)
    assert.equal(requests, 1)
    assert.equal(lost, 1)
  })
}

test('binary upload stays on authenticated document import and preserves exact bytes and Unicode metadata', async t => {
  const calls = []
  const app = { operations: { invoke: async (operation, body) => {
    calls.push({ operation, body })
    return { taskId: 'import.large' }
  } } }
  const server = await serve(app, { port: 0, authorizeOwner: req => req.headers['x-test-owner'] === 'granted' })
  t.after(() => server.close())
  const metadata = { format: 'pdf', language: 'en', title: '扫描表 · 01.pdf', adapterId: 'mineru',
    projectId: 'work', background: true }
  const file = Buffer.alloc(8 * 1024 * 1024, 0x89)
  file.write('%PDF-1.7')
  const request = (fields, { path = '/documents/import', body = file.subarray(0, 12), auth = true } = {}) =>
    fetch(server.url + '/api' + path, { method: 'POST', body, headers: {
      'content-type': 'application/octet-stream',
      ...(auth ? { 'x-test-owner': 'granted' } : {}),
      'x-ivoraige-import': typeof fields === 'string' ? fields : encodeURIComponent(JSON.stringify(fields)),
    } })
  assert.equal((await request(metadata, { auth: false })).status, 401)
  for (const fields of ['%', [], null, { ...metadata, path: '/another/file' }, { ...metadata, contentBase64: 'AA==' }])
    assert.equal((await request(fields)).status, 400)
  assert.equal((await request(metadata, { path: '/documents/import?path=elsewhere' })).status, 400)
  assert.equal((await request(metadata, { path: '/projects' })).status, 400)
  assert.equal((await request(metadata, { body: Buffer.alloc(0) })).status, 400)
  assert.equal(calls.length, 0)
  const response = await request(metadata, { body: file })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).taskId, 'import.large')
  assert.equal(calls.length, 1)
  const [{ operation, body: { contentBase64, ...received } }] = calls
  assert.equal(operation, 'importDocument')
  assert.deepEqual(received, metadata)
  assert.deepEqual(Buffer.from(contentBase64, 'base64'), file)
})
