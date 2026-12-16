import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { shellDomain } from '../scripts/shell-domain.mjs'
import { startHost } from '../src/app.mjs'
import { observeHostSummary } from '../src/host-client.mjs'
import { acquireStoreLock } from '../src/store-lock.mjs'

const root = resolve(import.meta.dirname, '..')
const keepStdin = 'data:text/javascript,' + encodeURIComponent('process.stdin.resume()')
const credentialPattern = /^[A-Za-z0-9_-]{43}$/

async function bounded(work, label, timeoutMs = 35_000) {
  const timer = new AbortController()
  try {
    return await Promise.race([work, delay(timeoutMs, undefined, { signal: timer.signal }).then(() => {
      throw new Error(label + ' timed out')
    })])
  } finally { timer.abort() }
}

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'iv-shell-'))
  const registryRoot = join(dir, 'registry')
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: join(dir, 'roaming'),
    LOCALAPPDATA: join(dir, 'local'), TMPDIR: dir, TEMP: dir, TMP: dir,
    XDG_CONFIG_HOME: join(dir, 'config'), XDG_DATA_HOME: join(dir, 'xdg-data'),
    XDG_STATE_HOME: join(dir, 'state'), XDG_RUNTIME_DIR: dir,
    IVORAIGE_HOST_REGISTRY_ROOT: registryRoot, IVORAIGE_DATA_DIR: join(dir, 'fallback'),
    IVORAIGE_APP_ROOT: root, NODE_DISABLE_COMPILE_CACHE: '1' }
  for (const name of ['IVORAIGE_DESKTOP_KEY', 'IVORAIGE_PDF_TOOLS_PYTHON', 'IVORAIGE_PDF_TOOLS_RUNNER', 'NODE_OPTIONS'])
    delete env[name]
  const active = new Set()
  t.after(async () => {
    const stopping = await Promise.allSettled([...active].map(async run => {
      if (alive(run)) run.child.kill('SIGKILL')
      await bounded(run.closed, 'Owned child cleanup', 5000)
    }))
    const failed = stopping.filter(result => result.status === 'rejected')
    if (failed.length) throw new AggregateError(failed.map(result => result.reason), 'Could not reap owned children')
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  function run(entry, args, { key, observe = false, linger = false, stream = false, output = 'pipe', stopResult = false } = {}) {
    const child = spawn(process.execPath,
      [...(linger ? ['--import=' + keepStdin] : []), join(root, 'scripts', entry + '.mjs'), ...args], {
        cwd: dir, env: { ...env, IVORAIGE_DESKTOP_OBSERVE: observe ? '1' : '0',
          IVORAIGE_DESKTOP_STOP_RESULT: stopResult ? '1' : '0',
          ...(key === undefined ? {} : { IVORAIGE_DESKTOP_KEY: key }) },
        windowsHide: true, stdio: [linger ? 'pipe' : 'ignore', output, 'pipe'],
      })
    let stdout = '', stderr = '', error
    child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.on('error', failure => { error = failure })
    child.stdin?.on('error', failure => { error ??= failure })
    const closed = new Promise(done => child.once('close', (code, signal) => {
      active.delete(processRun)
      done({ code, signal, error, stdout, stderr })
    }))
    const processRun = { child, closed, lines: stream ? createInterface({ input: child.stdout })[Symbol.asyncIterator]() : undefined }
    active.add(processRun)
    return processRun
  }
  const domain = name => ({ dataDir: join(dir, name), store: join(dir, name, 'store.sqlite'), registryRoot })
  const launch = (target, options) => run('desktop-owner', ['--data-dir', target.dataDir], { ...options, stream: true })
  const stop = (target, generation, options) => run('desktop-stop', [generation, '--data-dir', target.dataDir], options)
  return { dir, domain, run, launch, stop }
}

function alive(run) {
  return run.child.pid !== undefined && run.child.exitCode === null && run.child.signalCode === null
}

async function done(run, label) {
  const reply = await bounded(run.closed, label)
  assert.ifError(reply.error)
  assert.equal(reply.signal, null, label + ' ended via a signal')
  return reply
}

async function readGrant(run) {
  const line = await bounded(run.lines.next(), 'Desktop pairing response')
  if (line.done) assert.fail('Desktop owner closed its pipe without a pairing response')
  let grant
  try { grant = JSON.parse(line.value) } catch { assert.fail('Desktop pairing response was not JSON') }
  assert.deepEqual(Object.keys(grant).sort(), ['credential', 'generation', 'url'])
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(grant.url), 'Desktop pairing must return a loopback origin')
  assert.ok(typeof grant.credential === 'string' && credentialPattern.test(grant.credential),
    'Desktop pairing credential has the wrong format')
  assert.ok(typeof grant.generation === 'string' && /^[a-f0-9-]{36}$/.test(grant.generation),
    'Desktop pairing generation has the wrong format')
  return { ...grant, line: line.value }
}

function assertNoSecrets(output, secrets) {
  for (const secret of secrets) assert.ok(!output.includes(secret), 'Process output exposed a private value')
  assert.ok(!/"credential"\s*:/.test(output), 'Failure output must not contain a pairing response')
}

async function refuse(run, codes, secrets = []) {
  const reply = await done(run, 'Rejected shell command')
  assert.ok(codes.includes(reply.code), 'Unexpected exit code ' + reply.code)
  assert.ok(reply.stdout.trim() === '', 'Rejected shell command emitted stdout')
  assertNoSecrets(reply.stdout + reply.stderr, secrets)
}

async function exchange(grant, status) {
  const response = await fetch(grant.url + '/api/host/session', {
    method: 'POST', headers: { Origin: grant.url, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: grant.credential }), redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(response.status, status, 'Unexpected owner session exchange result')
  const body = await response.json()
  if (status !== 200) {
    assertNoSecrets(JSON.stringify(body), [grant.credential])
    assert.equal(response.headers.has('set-cookie'), false)
    return
  }
  assert.equal(body.generation, grant.generation)
  assert.equal(body.apiVersion, '2.0')
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie, 'Pairing did not issue an owner-session cookie')
  const documents = await fetch(grant.url + '/api/documents', {
    headers: { Cookie: cookie }, redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  assert.equal(documents.status, 200)
  assert.deepEqual((await documents.json()).items, [])
  return body.dataDomainRef
}

async function assertReady(target, owner, grant) {
  assert.ok(alive(owner), 'Original owner process is no longer running')
  const summary = await observeHostSummary(target)
  assert.equal(summary.status, 'ready')
  assert.equal(summary.generation, grant.generation)
  assert.equal(summary.ownerPid, owner.child.pid)
}

async function assertReleased(target) {
  assert.deepEqual(await observeHostSummary(target), { status: 'absent' })
  const lease = await acquireStoreLock(target.store)
  lease.release()
}

async function stopAndVerify(f, target, owner, grant, key) {
  const stopped = await done(f.stop(target, grant.generation, { key, stopResult: true }), 'Observed shell stop')
  assert.equal(stopped.code, 0)
  assert.ok(stopped.stdout === '' && stopped.stderr === '', 'Successful shell stop must remain silent')
  const exited = await done(owner, 'Original desktop owner exit')
  assert.equal(exited.code, 0)
  assert.ok(exited.stdout.trimEnd() === grant.line, 'Owner output must contain only one pairing response')
  assertNoSecrets(exited.stderr, [grant.credential])
  await assertReleased(target)
}

test('desktop pairing reuses the resident and shell stop is bound to its generation and data directory',
  { timeout: 90_000 }, async t => {
    const f = await fixture(t)
    const firstTarget = f.domain('first')
    const otherTarget = f.domain('other')
    const { key } = await shellDomain(firstTarget.dataDir)
    const { key: otherKey } = await shellDomain(otherTarget.dataDir)

    async function expectGeneration(expected) {
      const probe = f.run('desktop-owner', ['--data-dir', firstTarget.dataDir], { key, observe: true })
      const answer = await done(probe, 'Desktop generation check')
      assert.equal(answer.code, 0)
      assert.equal(answer.stderr, '')
      assert.ok(answer.stdout.trim() === JSON.stringify(expected), 'Check must reveal only a generation or absence')
    }
    await expectGeneration(null)
    assert.deepEqual(await observeHostSummary(firstTarget), { status: 'absent' })
    const initialOwner = f.launch(firstTarget, { key })
    const initial = await readGrant(initialOwner)
    await expectGeneration(initial.generation)
    const domainRef = await exchange(initial, 200)
    assert.equal(typeof domainRef, 'string')
    await assertReady(firstTarget, initialOwner, initial)

    const contender = f.launch(firstTarget)
    const reused = await readGrant(contender)
    assert.equal(reused.generation, initial.generation)
    assert.equal(reused.url, initial.url)
    assert.ok(reused.credential !== initial.credential, 'The attached launcher reused a pairing credential')
    const joined = await done(contender, 'Attached desktop launcher exit')
    assert.equal(joined.code, 0)
    assert.ok(joined.stdout.trimEnd() === reused.line, 'The attached launcher must return one pairing response')
    assertNoSecrets(joined.stderr, [initial.credential, reused.credential])
    assert.equal(await exchange(reused, 200), domainRef)
    await exchange(initial, 401)
    await exchange(reused, 401)
    await assertReady(firstTarget, initialOwner, initial)

    await refuse(f.launch(firstTarget, { key: otherKey }), [1, 2, 3],
      [initial.credential, reused.credential, otherKey])
    await refuse(f.stop(firstTarget, initial.generation, { key: otherKey }), [3],
      [initial.credential, reused.credential, otherKey])
    await assertReady(firstTarget, initialOwner, initial)
    await stopAndVerify(f, firstTarget, initialOwner, initial, key)

    await expectGeneration(null)
    const replacement = f.launch(firstTarget)
    const next = await readGrant(replacement)
    assert.notEqual(next.generation, initial.generation)
    await expectGeneration(next.generation)
    assert.equal(await exchange(next, 200), domainRef)
    await exchange({ ...initial, url: next.url }, 401)
    await refuse(f.stop(firstTarget, initial.generation, { stopResult: true }), [5], [initial.credential, next.credential])
    await assertReady(firstTarget, replacement, next)

    const independent = f.launch(otherTarget)
    const other = await readGrant(independent)
    assert.notEqual(other.generation, next.generation)
    assert.notEqual(await exchange(other, 200), domainRef)
    await refuse(f.stop(otherTarget, initial.generation), [3], [initial.credential, other.credential])
    await refuse(f.stop(otherTarget, next.generation, { key: otherKey }), [3], [next.credential, other.credential])
    await assertReady(otherTarget, independent, other)
    await assertReady(firstTarget, replacement, next)
    await stopAndVerify(f, otherTarget, independent, other)
    await stopAndVerify(f, firstTarget, replacement, next)
  })

test('invalid shell arguments and a wrong key leave an unstarted data directory untouched', { timeout: 45_000 }, async t => {
  const f = await fixture(t)
  const target = f.domain('unstarted')
  const { key: wrongKey } = await shellDomain(f.domain('different').dataDir)
  const invalidArguments = [
    [f.run('desktop-owner', ['--data-dir']), [1, 2, 3]],
    [f.run('desktop-owner', ['--data-dir', '--settings']), [1]],
    [f.run('desktop-owner', ['--unknown', target.dataDir]), [1, 2, 3]],
    [f.run('desktop-stop', [randomUUID(), '--data-dir', '--settings']), [2]],
    [f.run('desktop-stop', ['--data-dir', target.dataDir]), [2]],
    [f.run('desktop-stop', [randomUUID(), '--data-dir']), [2]],
    [f.run('desktop-stop', ['!', '--data-dir', target.dataDir]), [2, 3]],
  ]
  for (const [run, codes] of invalidArguments) await refuse(run, codes)
  await refuse(f.launch(target, { key: wrongKey }), [1, 2, 3], [wrongKey])
  await refuse(f.stop(target, randomUUID(), { key: wrongKey }), [3], [wrongKey])
  assert.deepEqual(await readdir(f.dir), [])
  const file = await open(join(f.dir, 'redirect.txt'), 'wx')
  try {
    await refuse(f.run('desktop-owner', ['--data-dir', target.dataDir], { output: file.fd }), [1])
    assert.equal((await file.stat()).size, 0, 'A redirected output must not receive a pairing credential')
    assert.deepEqual(await readdir(f.dir), ['redirect.txt'])
  } finally { await file.close() }
})

test('shell stop does not report success while a released owner process remains alive', { timeout: 60_000 }, async t => {
  const f = await fixture(t)
  const target = f.domain('lingering')
  const owner = f.launch(target, { linger: true })
  const grant = await readGrant(owner)
  await assertReady(target, owner, grant)
  // A controlled stdin keeps the real launcher process alive after it finishes
  // releasing its store and control endpoint. No native window is involved.
  await refuse(f.stop(target, grant.generation, { stopResult: true }), [6], [grant.credential])
  assert.ok(alive(owner), 'The fixture must still keep the original process alive')
  await assertReleased(target)
  owner.child.stdin.end()
  const exited = await done(owner, 'Released process after stdin EOF')
  assert.equal(exited.code, 0)
  assertNoSecrets(exited.stderr, [grant.credential])
})

test('native desktop stop reports a blocked shutdown and leaves the same real owner holding its lock',
  { timeout: 45_000 }, async t => {
    const f = await fixture(t)
    const target = f.domain('blocked')
    await mkdir(target.dataDir)
    const app = await startHost({ store: target.store, registryRoot: target.registryRoot })
    const close = t.mock.method(app.tasks, 'close', async () => {
      throw new Error('test shutdown blocker')
    })
    try {
      await refuse(f.stop(target, app.generation, { stopResult: true }), [4])
      assert.equal((await observeHostSummary(target)).generation, app.generation)
      await assert.rejects(acquireStoreLock(target.store), { code: 'CONFLICT' })
      assert.equal(close.mock.callCount(), 1)
    } finally {
      close.mock.restore()
      await app.dispose()
    }
    await assertReleased(target)
  })
