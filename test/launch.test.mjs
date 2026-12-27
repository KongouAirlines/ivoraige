import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { launch } from '../src/launch.mjs'
import { runCli } from '../src/cli.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

async function launchInTest(t, options) {
  try { return await launch(options) }
  catch (error) {
    if (!process.env.CI && ['EPERM', 'EACCES'].includes(error.code) && error.syscall === 'listen') {
      t.skip('Local sandbox does not permit owner socket listening')
      return null
    }
    throw error
  }
}

test('a second launch reuses the resident owner and rejects a different composition', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-launch-race-'))
  const first = await launchInTest(t, { dataDir, open: false })
  if (!first) { await rm(dataDir, { recursive: true, force: true }); return }
  t.after(async () => { await first.close(); await rm(dataDir, { recursive: true, force: true }) })
  const second = await launch({ dataDir, open: false })
  assert.equal(second.reused, true)
  assert.equal(second.url, first.url)
  await second.close()
  await assert.rejects(launch({ dataDir, open: false, components: { repository: 'different/repository' } }), error => {
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.details?.reason, 'owner-config-mismatch')
    return true
  })
})

test('a native view pairs with the selected owner using its existing composition', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-launch-view-'))
  const defer = createCleanup(t)
  defer(() => rm(dataDir, { recursive: true, force: true }))
  const first = await launchInTest(t, { dataDir, open: false, components: { repository: 'local/fixtures' } })
  if (!first) return
  defer(() => first.close())
  let paired, pairedGeneration
  const view = await launch({ dataDir, pairWindow: (value, generation) => {
    paired = value
    pairedGeneration = generation
  } })
  defer(() => view.close())
  assert.equal(view.reused, true)
  assert.equal(view.generation, first.generation)
  assert.equal(pairedGeneration, first.generation)
  assert.deepEqual(Object.keys(paired).sort(), ['credential', 'url'])
  assert.equal(paired.url, first.url)
  assert.match(paired.credential, /^[A-Za-z0-9_-]{43}$/)
  const invalid = launch({ dataDir, pairWindow() {}, components: { repository: 'different/fixtures' } })
  await assert.rejects(invalid, error => error.details?.reason === 'owner-config-mismatch')
})

test('Web settings reuses the configured owner without exposing its credential to the opener', async t => {
  const defer = createCleanup(t)
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-web-settings-'))
  defer(() => rm(dataDir, { recursive: true, force: true }))
  const first = await launchInTest(t, { dataDir, open: false, components: { repository: 'local/fixtures' } })
  if (!first) return
  defer(() => first.close())
  let page
  const view = await launch({ dataDir, shell: true, settingsOnly: true, opener: async url => {
    assert.equal(new URL(url).protocol, 'file:')
    assert.equal(new URL(url).hash, '')
    page = await readFile(fileURLToPath(url), 'utf8')
  } })
  defer(() => view.close())
  assert.equal(view.reused, true)
  assert.equal(view.generation, first.generation)
  const target = new URL(JSON.parse(page.match(/location\.replace\((".+?")\)/)[1]))
  const credential = new URLSearchParams(target.hash.slice(1)).get('owner')
  const session = await fetch(first.url + '/api/host/session', { method: 'POST',
    headers: { Origin: first.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) })
  assert.equal(session.status, 200)
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const entries = await fetch(first.url + '/api/entries', { headers: { Cookie: cookie } })
  assert.equal((await entries.json()).mcp.enabled, false)
  assert.ok(page.includes(first.url + '/?view=settings#owner='))
})

test('a retired environment release source is ignored; explicit fixture composition remains independent', async t => {
  const defer = createCleanup(t)
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-repository-'))
  defer(() => rm(dataDir, { recursive: true, force: true }))
  const previous = process.env.IVORAIGE_COMPONENTS_REPOSITORY
  defer(() => {
    if (previous === undefined) delete process.env.IVORAIGE_COMPONENTS_REPOSITORY
    else process.env.IVORAIGE_COMPONENTS_REPOSITORY = previous
  })
  process.env.IVORAIGE_COMPONENTS_REPOSITORY = 'example/components'
  const first = await launchInTest(t, { dataDir, open: false })
  if (!first) return
  defer(() => first.close())
  assert.equal((await first.app.operations.invoke('componentStatus')).repository, 'KongouAirlines/ivoraige')
  const domain = first.dataDomainRef
  await first.close()
  // Capture every successful launch before any assertions: an obsolete
  // assert.rejects here leaked a resident owner and hung all three CI jobs.
  const next = await launch({ dataDir, open: false, components: { repository: 'explicit/components' } })
  defer(() => next.close())
  assert.equal(next.reused, false)
  assert.equal(next.dataDomainRef, domain)
  assert.notEqual(next.generation, first.generation)
  assert.equal((await next.app.operations.invoke('componentStatus')).repository, 'explicit/components')
})

test('first launch keeps text usable without PDF and reuses the same running workbench', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-launch-'))
  const opened = []
  const first = await launchInTest(t, { dataDir, opener: url => opened.push(url) })
  if (!first) { await rm(dataDir, { recursive: true, force: true }); return }
  t.after(async () => { await first.close(); await rm(dataDir, { recursive: true, force: true }) })
  const capabilities = await first.app.operations.invoke('capabilities')
  assert.ok(capabilities.features.includes('component-installation'))
  assert.ok(capabilities.inputFormats.includes('txt'))
  assert.ok(!capabilities.inputFormats.includes('pdf'))
  const optional = capabilities.plugins.filter(row => row.category === 'PDF')
  assert.deepEqual(optional.map(row => row.id), ['babeldoc', 'mineru'])
  assert.ok(optional.every(row => !row.enabled && row.readiness === 'unavailable'))
  const second = await launch({ dataDir, opener: url => opened.push(url) })
  assert.equal(second.reused, true)
  assert.equal(second.url, first.url)
  assert.equal(opened.length, 2)
  assert.ok(opened.every(url => url.startsWith('file://') && !url.includes('owner=') && !url.includes(first.url)))
  assert.notEqual(opened[0], opened[1])
  for (const page of opened) {
    const file = fileURLToPath(page)
    const html = await readFile(file, 'utf8')
    assert.match(html, /location\.replace\("http:\/\/127\.0\.0\.1:[0-9]+\/#owner=/)
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  }
  await second.close()
  await assert.rejects(readFile(fileURLToPath(opened[1])))
  assert.equal((await fetch(`${first.url}/api/capabilities`)).status, 401)
  const status = await first.app.operations.invoke('componentStatus')
  assert.equal(Object.hasOwn(status, 'credentialConfigured'), false)
  assert.equal(status.installed, null)
})

test('program restart preserves accepted text and frozen output in the user directory', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-launch-restart-'))
  let running
  try {
    running = await launchInTest(t, { dataDir, open: false })
    if (!running) return
    const { document } = await running.app.records.importDocument({ format: 'txt', content: 'Original text.' },
      { language: 'en', sourceId: 'installation-test' })
    const [unit] = running.app.records.listUnits(document.id, { targetLang: 'zh' })
    const revision = await running.app.records.writeRevision(unit.id, { targetLang: 'zh', text: '人工译文。', baseRevisionId: null })
    await running.app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
    const result = await running.app.exporter.exportDocument(document.id, { targetLang: 'zh', outputs: [{ format: 'md' }] })
    const original = await readFile(result.artifacts[0].path, 'utf8')
    await running.close()
    running = await launch({ dataDir, open: false })
    const repeated = await running.app.exporter.exportDocument(document.id, {
      targetLang: 'zh', snapshotId: result.snapshotId, outputs: [{ format: 'md' }] })
    assert.equal(await readFile(repeated.artifacts[0].path, 'utf8'), original)
    assert.match(original, /人工译文/)
    await running.close()
    const previous = process.env.IVORAIGE_DATA_DIR
    const previousStore = process.env.IVORAIGE_STORE
    try {
      process.env.IVORAIGE_DATA_DIR = dataDir
      delete process.env.IVORAIGE_STORE
      let output = ''
      assert.equal(await runCli(['documents', '--json'], {
        stdout: { write: text => { output += text } }, stderr: { write: text => { throw new Error(text) } },
      }), 0)
      assert.match(output, new RegExp(document.id))
    } finally {
      if (previous === undefined) delete process.env.IVORAIGE_DATA_DIR
      else process.env.IVORAIGE_DATA_DIR = previous
      if (previousStore === undefined) delete process.env.IVORAIGE_STORE
      else process.env.IVORAIGE_STORE = previousStore
    }
  } finally { await running?.close(); await rm(dataDir, { recursive: true, force: true }) }
})

test('browser opener failure leaves the owner usable and removes the pairing page', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-launch-opener-'))
  let page, warning = ''
  const running = await launchInTest(t, { dataDir,
    opener: url => { page = url; throw new Error('no desktop opener') },
    stderr: { write: text => { warning += text } } })
  if (!running) { await rm(dataDir, { recursive: true, force: true }); return }
  t.after(async () => { await running.close(); await rm(dataDir, { recursive: true, force: true }) })
  assert.equal(running.reused, false)
  assert.match(warning, /owner remains available/)
  await assert.rejects(readFile(fileURLToPath(page)), { code: 'ENOENT' })
  assert.ok(await running.app.cli.invoke('capabilities', {}))
  const second = await launch({ dataDir, open: false })
  assert.equal(second.reused, true)
  await second.close()
})

test('web opens a paired page on the selected serve host, while help and serve do not invoke an opener', async t => {
  const defer = createCleanup(t)
  const root = await mkdtemp(join(tmpdir(), 'ivoraige 浏览器 '))
  const store = join(root, 'store.sqlite')
  defer(() => rm(root, { recursive: true, force: true }))
  const out = [], err = [], pages = []
  const io = { stdout: { write: value => out.push(value) }, stderr: { write: value => err.push(value) },
    opener: async url => { pages.push(fileURLToPath(url)) } }
  for (const args of [[], ['web', '--help']]) assert.equal(await runCli(args, io), 0)
  assert.equal(pages.length, 0)
  assert.equal(await runCli(['web', '--data-dir', root, '--store', store], io), 2)
  assert.equal(await runCli(['web', '--no-wait'], io), 2)
  assert.equal(pages.length, 0)
  const ac = new AbortController()
  const { promise, resolve } = Promise.withResolvers()
  const host = runCli(['serve', '--store', store, '--port', '0'], { ...io, signal: ac.signal,
    stdout: { write: value => resolve(value.trim()) } })
  defer(async () => { ac.abort(); await host })
  const url = await Promise.race([promise, host.then(code => assert.fail('serve exited ' + code))])
  assert.equal(pages.length, 0)
  assert.match(err.join(''), /ivoraige web/)
  assert.equal((await fetch(url + '/api/capabilities')).status, 401)
  const args = ['web', '--data-dir', root]
  assert.equal(await runCli(args, { ...io, opener: () => { throw new Error('opener failed') } }), 4)
  assert.match(err.join(''), /owner remains available/)
  assert.equal(await runCli(args, io), 0)
  assert.equal(await runCli(['web', '--store', store], io), 0)
  assert.equal(pages.length, 2)
  assert.notEqual(pages[0], pages[1])
  assert.deepEqual(out.slice(-2).map(value => value.trim()), [url, url])
  for (const path of pages) {
    const html = await readFile(path, 'utf8')
    const target = new URL(JSON.parse(html.match(/location\.replace\((".+?")\)/)[1]))
    const credential = new URLSearchParams(target.hash.slice(1)).get('owner')
    assert.equal(target.origin, url)
    assert.ok(credential)
    assert.ok(![...out, ...err, path].join('').includes(credential))
    const pair = () => fetch(url + '/api/host/session', { method: 'POST',
      headers: { Origin: url, 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) })
    assert.equal((await pair()).status, 200)
    assert.equal((await pair()).ok, false)
  }
})

test('web starts a resident host until interrupted and reports absent resources without opening a browser', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-web-'))
  const ac = new AbortController()
  t.after(() => rm(root, { recursive: true, force: true }))
  let opened = 0
  const opener = () => { opened++ }
  await assert.rejects(launch({ appRoot: root, dataDir: root, opener }), { code: 'COMPONENT_MISSING' })
  assert.equal(opened, 0)
  const code = await runCli(['web', '--data-dir', root], { opener,
    stdout: { write: () => ac.abort() }, signal: ac.signal })
  assert.equal(code, 0)
  assert.equal(opened, 1)
})

test('a running host with incomplete Web assets never directs a user into a blank workbench', async t => {
  const defer = createCleanup(t)
  const dataDir = await mkdtemp(join(tmpdir(), 'ivoraige-incomplete-web-'))
  defer(() => rm(dataDir, { recursive: true, force: true }))
  const store = join(dataDir, 'store.sqlite')
  const folder = await mkdtemp(join(dataDir, 'web-'))
  await writeFile(join(folder, 'index.html'), '<script src="/app.js"></script>')
  const ac = new AbortController()
  const started = Promise.withResolvers()
  const host = runCli(['serve', '--store', store, '--port', '0', '--static-dir', folder], {
    signal: ac.signal, stdout: { write: () => started.resolve() }, stderr: { write() {} },
  })
  defer(async () => { ac.abort(); await host })
  await Promise.race([started.promise, host.then(code => assert.fail('serve exited ' + code))])
  let opened = 0
  const open = () => launch({ dataDir, opener: () => { opened++ } })
  await assert.rejects(open, { code: 'COMPONENT_MISSING' })
  await writeFile(join(folder, 'app.js'), 'void 0')
  await assert.rejects(open, { code: 'COMPONENT_MISSING' })
  const desktop = () => launch({ dataDir, pairWindow: () => { opened++ } })
  await assert.rejects(desktop, { code: 'COMPONENT_MISSING' })
  await writeFile(join(folder, 'app.css'), '')
  await assert.rejects(desktop, { code: 'COMPONENT_MISSING' })
  await assert.rejects(open, { code: 'COMPONENT_MISSING' })
  assert.equal(opened, 0)
  await writeFile(join(folder, 'app.css'), 'body {}')
  const paired = await open()
  try { assert.ok(paired.reused && opened === 1) }
  finally { await paired.close() }
})
