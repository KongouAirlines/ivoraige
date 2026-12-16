import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { attachHost, observeHost } from '../src/host-client.mjs'
import { prepareHostMaintenance, withHostMaintenance } from '../src/host-maintenance.mjs'
import { trayAction } from '../tray/bridge.mjs'
import { acquireStoreLock } from '../src/store-lock.mjs'

const root = resolve(import.meta.dirname, '..')
const timeout = 45_000
const exitTimeout = 10_000

async function bounded(work, label, ms = timeout) {
  const timer = new AbortController()
  try {
    return await Promise.race([work, delay(ms, undefined, { signal: timer.signal }).then(() => {
      throw new Error(label + ' timed out')
    })])
  } finally { timer.abort() }
}

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'iv-r-'))
  const registryRoot = join(dir, 'registry')
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, TMPDIR: dir,
    LOCALAPPDATA: join(dir, 'local'), APPDATA: join(dir, 'roaming'),
    TEMP: dir, TMP: dir, XDG_CONFIG_HOME: join(dir, 'config'), XDG_RUNTIME_DIR: dir,
    XDG_DATA_HOME: join(dir, 'xdg-data'), XDG_STATE_HOME: join(dir, 'state'),
    IVORAIGE_HOST_REGISTRY_ROOT: registryRoot, IVORAIGE_DATA_DIR: join(dir, 'fallback'),
    IVORAIGE_APP_ROOT: root }
  delete env.IVORAIGE_PDF_TOOLS_PYTHON
  delete env.IVORAIGE_PDF_TOOLS_RUNNER
  const children = new Set()
  t.after(async () => {
    const stopping = [...children].map(async run => {
      if (run.child.pid !== undefined && run.child.exitCode === null && run.child.signalCode === null)
        run.child.kill('SIGKILL')
      await bounded(run.closed, 'Owned fixture process cleanup', exitTimeout)
    })
    await Promise.all(stopping)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  function entry(module, args, { gate = false, interactive = false } = {}) {
    const child = spawn(process.execPath, [
      ...(gate ? ['--import', './test/fixtures/host-entry-race.mjs'] : []), module, ...args,
    ], { cwd: root, env, windowsHide: true,
      stdio: [interactive ? 'pipe' : 'ignore', 'pipe', 'pipe', ...(gate ? ['ipc'] : [])] })
    let stdout = '', stderr = '', spawnError
    child.stdout.setEncoding('utf8').on('data', value => { stdout += value })
    child.stderr.setEncoding('utf8').on('data', value => { stderr += value })
    child.stdin?.on('error', () => {}) // A pre-registration MCP failure may close stdin early.
    child.on('error', error => { spawnError = error })
    const closed = new Promise(done => child.once('close', (code, signal) => {
      children.delete(run)
      done({ code, signal, spawnError, stdout, stderr })
    }))
    const run = { child, closed, get stderr() { return stderr },
      ...(gate || interactive || module === 'src/launch.mjs'
        ? { lines: createInterface({ input: child.stdout })[Symbol.asyncIterator]() } : {}) }
    children.add(run)
    return run
  }
  const domain = name => ({ dir: join(dir, name), store: join(dir, name, 'store.sqlite'), registryRoot })
  const launch = (target, options) => entry('src/launch.mjs',
    ['--no-open', '--data-dir', target.dir, '--port', '0'], options)
  const serve = (target, options) => entry('src/cli.mjs',
    ['serve', '--store', target.store, '--port', '0'], options)
  const cli = (target, ...args) => entry('src/cli.mjs', [...args, '--store', target.store, '--json'])
  const mcp = target => entry('src/cli.mjs', ['mcp', '--stdio', '--store', target.store], { interactive: true })
  return { dir, domain, launch, serve, cli, mcp, entry }
}

async function done(run, label) {
  const result = await bounded(run.closed, label)
  assert.ifError(result.spawnError)
  assert.equal(result.signal, null, label + ' was killed')
  return result
}

async function cliJson(run, label, expectedCode = 0) {
  const reply = await done(run, label)
  assert.equal(reply.code, expectedCode, label + ': ' + reply.stderr)
  const body = JSON.parse(reply.stdout)
  assert.equal(body.apiVersion, '2.0')
  return body
}

async function firstOrigin(run, label) {
  const line = await bounded(run.lines.next(), label)
  if (line.done) {
    const result = await done(run, label)
    assert.fail(label + ' exited before reporting an origin (' + result.code + '): ' + result.stderr)
  }
  assert.match(line.value, /^http:\/\/127\.0\.0\.1:\d+$/, label)
  return line.value
}

async function gate(run) {
  const [message] = await bounded(Promise.race([
    once(run.child, 'message'),
    run.closed.then(result => { throw new Error('Entry exited before startup gate: ' + result.stderr) }),
  ]), 'Entry startup gate')
  assert.equal(message, 'ready')
}

function send(run, frame) {
  run.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
}

async function mcpReply(run, id) {
  while (true) {
    const line = await run.lines.next()
    if (line.done) return undefined
    const frame = JSON.parse(line.value)
    if (frame.id === id) {
      assert.equal(frame.jsonrpc, '2.0')
      assert.equal(frame.error, undefined, JSON.stringify(frame.error))
      return frame.result
    }
  }
}

async function openMcp(run, { racing = false } = {}) {
  send(run, { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26',
    capabilities: {}, clientInfo: { name: 'ivoraige-entry-race', version: '1' } } })
  const result = await bounded(mcpReply(run, 1), 'MCP initialize')
  if (racing && result === undefined) {
    const exit = await done(run, 'MCP startup race')
    assert.equal(exit.code, 3, exit.stderr)
    assert.equal(exit.stdout, '')
    assert.match(exit.stderr, /owner-absent|owner-unreachable|registry-intent-pending/)
    return false
  }
  assert.ok(result?.serverInfo, 'MCP did not attach: ' + run.stderr)
  send(run, { method: 'notifications/initialized' })
  return true
}

async function assertMcpDocuments(run, expected) {
  send(run, { id: 2, method: 'tools/call',
    params: { name: 'ivoraige_documents_list', arguments: {} } })
  const result = await bounded(mcpReply(run, 2), 'MCP document list')
  assert.equal(result?.isError, undefined)
  assert.deepEqual(result?.structuredContent?.items.map(item => item.id), expected)
  run.child.stdin.end()
  const exit = await done(run, 'MCP disconnect')
  assert.equal(exit.code, 0, exit.stderr)
}

async function stop(f, target, owner, state) {
  const receipt = await cliJson(f.cli(target, 'host', 'exit', '--wait', '--expected-generation',
    state.generation), 'Host stop')
  assert.equal(receipt.accepted, true)
  assert.equal(receipt.generation, state.generation)
  assert.equal(receipt.exitObservation.operationId, receipt.operationId)
  assert.equal(receipt.exitObservation.observation, 'stopped')
  assert.equal(receipt.exitObservation.ownerReleased, true)
  assert.equal(receipt.exitObservation.processExited, true)
  const exit = await done(owner, 'Owned entry exit')
  assert.equal(exit.code, 0, exit.stderr)
}

test('cold CLI observe and stdio MCP leave the data directory and owner registry absent', { timeout }, async t => {
  const f = await fixture(t)
  const target = f.domain('unstarted')
  const before = (await readdir(f.dir)).sort()
  const [observed, opened] = await Promise.all([
    cliJson(f.cli(target, 'host', 'observe'), 'Cold observation'),
    openMcp(f.mcp(target), { racing: true }),
  ])
  assert.deepEqual(observed.observation, { status: 'absent' })
  assert.equal(opened, false)
  assert.deepEqual((await readdir(f.dir)).sort(), before)
})

for (const second of ['launch', 'serve']) {
  test(`launch and ${second} converge on one resident generation amid CLI and MCP discovery`,
    { timeout: 120_000 }, async t => {
      const f = await fixture(t)
      const target = f.domain('shared')
      const other = f.domain('other')
      await mkdir(target.dir)
      const starters = [f.launch(target, { gate: true }), f[second](target, { gate: true })]
      await Promise.all(starters.map(gate))
      const observation = f.cli(target, 'host', 'observe')
      const earlyMcp = f.mcp(target)
      for (const starter of starters) starter.child.send('run')
      const [urls, initialMcp, observed] = await Promise.all([
        Promise.all(starters.map((run, index) => firstOrigin(run, 'Starter ' + (index + 1)))),
        openMcp(earlyMcp, { racing: true }),
        done(observation, 'Concurrent observation'),
      ])
      assert.equal(urls[0], urls[1], 'Both starters must report the single resident HTTP origin')

      const attachment = await attachHost(target)
      const { state, ownerProcess } = attachment.attached
      await attachment.dispose()
      const owner = starters.find(run => run.child.pid === ownerProcess.pid)
      const joined = starters.find(run => run !== owner)
      assert.ok(owner, 'The authenticated owner must be one of the two real entry processes')
      assert.equal(state.state, 'ready')
      assert.equal(state.storeOwnership, 'held')
      assert.equal(state.lifetime, 'resident')
      await assert.rejects(async () => {
        const lease = await acquireStoreLock(target.store)
        lease.release()
      }, { code: 'CONFLICT' })
      const joinedExit = await done(joined, 'Non-owner starter exit')
      assert.equal(joinedExit.code, 0, joinedExit.stderr)

      const early = JSON.parse(observed.stdout).observation
      if (early.status === 'absent' || early.status === 'unknown') {
        assert.deepEqual(early, { status: early.status })
        assert.equal(observed.code, early.status === 'absent' ? 0 : 3)
      } else {
        assert.ok(['starting', 'ready'].includes(early.status))
        assert.equal(observed.code, 0)
        assert.equal(early.generation, state.generation)
      }

      const file = join(f.dir, 'fixture.txt')
      await writeFile(file, 'The same host records this offline test document.\n')
      const imported = await cliJson(f.cli(target, 'import', '--path', file, '--source-lang', 'en'),
        'CLI import via resident')
      const connected = initialMcp ? earlyMcp : f.mcp(target)
      if (!initialMcp) await openMcp(connected)
      await assertMcpDocuments(connected, [imported.document.id])

      const otherOwner = f.launch(other)
      assert.notEqual(await firstOrigin(otherOwner, 'Independent data directory'), urls[0])
      const { state: otherState } = await cliJson(f.cli(other, 'host', 'state'), 'Independent host state')
      assert.notEqual(otherState.dataDomainRef, state.dataDomainRef)
      assert.notEqual(otherState.generation, state.generation)
      const otherMcp = f.mcp(other)
      await openMcp(otherMcp)
      await assertMcpDocuments(otherMcp, [])
      await stop(f, other, otherOwner, otherState)

      const current = await cliJson(f.cli(target, 'host', 'observe'), 'Owner after non-owner exits')
      assert.deepEqual(current.observation, { status: 'ready', generation: state.generation })
      await stop(f, target, owner, state)
    })
}

test('a staged update yields to one owner across desktop, tray, web, CLI and MCP starts',
  { timeout: 120_000 }, async t => {
    const f = await fixture(t)
    const target = f.domain('shared')
    await mkdir(target.dir)
    const attempted = await prepareHostMaintenance(target)

    // Keep the production arguments, discovery and handshakes. Only the
    // detached spawn is replaced so the test can account for every process.
    const trayStarted = Promise.withResolvers()
    const tray = trayAction({ action: 'start', dataDir: target.dir }, {
      observe: options => observeHost({ ...options, registryRoot: target.registryRoot }),
      async start(file, [module, ...args]) {
        assert.equal(file, process.execPath)
        const run = f.entry(module, args, { gate: true })
        await gate(run)
        trayStarted.resolve(run)
        return () => run.child.exitCode !== null && run.child.exitCode !== 0
      },
    })
    const web = f.launch(target, { gate: true })
    const server = f.serve(target, { gate: true })
    const desktop = f.entry('scripts/desktop-owner.mjs', ['--data-dir', target.dir], { gate: true })
    const [trayRun] = await Promise.all([
      Promise.race([trayStarted.promise, tray.then(() => null)]),
      gate(web), gate(server), gate(desktop),
    ])
    assert.ok(trayRun, 'Tray did not request a launch')
    const starters = [web, server, desktop, trayRun]
    const mcp = f.mcp(target)
    for (const starter of starters) starter.child.send('run')
    const [origin, serverOrigin, trayOrigin, pairing, status, connected] = await Promise.all([
      firstOrigin(web, 'Web'), firstOrigin(server, 'CLI serve'), firstOrigin(trayRun, 'Tray'),
      bounded(desktop.lines.next(), 'Desktop pairing'), tray, openMcp(mcp, { racing: true }),
    ])
    assert.equal(serverOrigin, origin)
    assert.equal(trayOrigin, origin)
    assert.equal(pairing.done, false, desktop.stderr)
    const { url, credential, generation } = JSON.parse(pairing.value)
    assert.equal(url, origin)
    const session = await fetch(origin + '/api/host/session', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }), signal: AbortSignal.timeout(5000),
    })
    assert.equal(session.status, 200)
    await session.body.cancel()

    const app = await attachHost(target)
    const { state, ownerProcess } = app.attached
    await app.dispose()
    assert.equal(state.storeOwnership, 'held')
    assert.equal(generation, state.generation)
    assert.equal(status, 'ready ' + state.generation)
    const owner = starters.find(run => run.child.pid === ownerProcess.pid)
    assert.ok(owner)
    for (const run of starters.filter(item => item !== owner))
      assert.equal((await done(run, 'Reused entry')).code, 0)
    const reader = connected ? mcp : f.mcp(target)
    if (!connected) await openMcp(reader)
    await assertMcpDocuments(reader, [])

    const deny = () => assert.fail('An active generation must block the update')
    await assert.rejects(attempted(deny), { code: 'CONFLICT' })
    await assert.rejects(withHostMaintenance(target, deny), { details: { reason: 'maintenance-owner-published' } })
    assert.deepEqual(await observeHost(target), { status: 'ready', generation: state.generation })
    await stop(f, target, owner, state)
    assert.equal(await withHostMaintenance(target, () => 'released'), 'released')
  })
