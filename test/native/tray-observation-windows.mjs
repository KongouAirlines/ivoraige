import assert from 'node:assert/strict'
import { execFile, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { arch, cpus, release, totalmem, version } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

const exe = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const compact = value => Number(value.toFixed(4))
const system32 = join(process.env.SystemRoot, 'System32')
assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
process.env.Path = system32

if (process.argv[2] === '--owner') {
  assert.ok(process.send)
  const [store, registryRoot, profile] = process.argv.slice(3)
  const { startHost } = await import('../../src/app.mjs')
  const { serve } = await import('../../src/http.mjs')
  await mkdir(resolve(store, '..'), { recursive: true })
  const app = await startHost({ store, registryRoot, settingsDir: join(profile, 'settings') })
  try {
    const stopped = once(process, 'message')
    const { url } = await serve(app, { port: 0, mcp: true })
    process.send({ generation: app.generation, dataDomainRef: app.dataDomainRef, pid: process.pid, url })
    const [action] = await stopped
    assert.equal(action, 'stop')
  } finally {
    await app.dispose()
    process.disconnect()
  }
} else {
  const { stdout: groups } = await exe(join(system32, 'whoami.exe'), ['/groups'], { windowsHide: true })
  const integrity = groups.match(/S-1-16-\d+/)?.[0]
  assert.equal(integrity, 'S-1-16-8192', 'Run under a standard, non-elevated Windows account')
  const { values } = parseArgs({ options: {
    count: { type: 'string', default: '30' },
    tray: { type: 'string', default: join(root, 'dist/tray/ivoraige-tray.exe') },
    probe: { type: 'string', default: join(root, 'dist/test/windows-tray-probe.exe') },
  } })
  const count = Number(values.count)
  assert.ok(Number.isInteger(count) && count >= 30 && count <= 10000)
  const base = join(root, 'evaluation', 'runs', 'tray-observation-0.1.x')
  await mkdir(base, { recursive: true })
  const run = await mkdtemp(join(base, 'sample-'))
  console.log('Evidence directory:', run)
  const tmp = join(run, 'tmp')
  const profile = join(run, 'profile')
  const noHost = join(run, 'no-host')
  const resident = join(run, 'resident')
  await Promise.all([tmp, profile, noHost, resident].map(path => mkdir(path)))
  const env = {
    SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR ?? process.env.SystemRoot,
    Path: system32, COMSPEC: join(system32, 'cmd.exe'), TEMP: tmp, TMP: tmp,
    USERPROFILE: profile, HOME: profile, APPDATA: join(profile, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(profile, 'AppData', 'Local'),
  }
  const tray = join(run, 'ivoraige-tray.exe')
  const probe = join(run, 'windows-tray-probe.exe')
  await Promise.all([copyFile(resolve(values.tray), tray), copyFile(resolve(values.probe), probe)])
  const addon = join(root, 'dist/host/win32-x64/ivoraige.node')
  const report = {
    startedAt: new Date().toISOString(),
    passed: false, count, method: {
      order: ['cold absent', 'cold resident', 'resident Node sequential'],
      coldElapsedMs: 'Win32 probe Stopwatch starts immediately before suspended tray CreateProcessW setup and stops after process exits; excludes monitor process startup and final accounting',
      peakPrivateBytes: 'Job peak process private commit; not RSS, working set or idle tray memory',
      nodeElapsedMs: 'performance.now immediately around one await observeHostSummary(); reused Node process, no API session or connection reuse assumed; cold launches already ran against resident host',
      quantiles: 'nearest rank ceil(p*N) on sorted values; first sample included; max is largest value',
    },
    machine: { os: version(), build: release(), arch: arch(), cpu: cpus()[0]?.model,
      logicalProcessors: cpus().length, memoryBytes: totalmem(), node: process.version,
      integrity, path: system32 },
    files: { tray: await sha256(tray), probe: await sha256(probe), addon: await sha256(addon), node: await sha256(process.execPath) },
    samples: { absent: [], resident: [], residentNode: [] },
  }

  async function cold(name, base, expected) {
    const data = join(base, '文档 and spaces')
    const registryRoot = join(base, 'registry')
    for (let index = 1; index <= count; ++index) {
      const { stdout, stderr } = await exe(probe, [tray, data], {
        cwd: run, env: { ...env, IVORAIGE_HOST_REGISTRY_ROOT: registryRoot },
        timeout: 15_000, windowsHide: true,
      })
      assert.equal(stderr, '')
      const sample = JSON.parse(stdout)
      report.samples[name].push({ index, ...sample })
      assert.equal(sample.output, expected)
      assert.equal(sample.processes, 1)
      assert.ok(sample.elapsedMs > 0 && sample.peakPrivateBytes > 0)
    }
  }

  let owner
  let ownerClosed
  try {
    await cold('absent', noHost, 'absent')
    assert.deepEqual(await readdir(noHost), [], 'Query must not create the absent data directory, registry or database')
    const store = join(resident, '文档 and spaces', 'store.sqlite')
    const registryRoot = join(resident, 'registry')
    owner = fork(import.meta.filename, ['--owner', store, registryRoot, profile], {
      cwd: run, env, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    ownerClosed = once(owner, 'exit')
    const [state] = await Promise.race([
      once(owner, 'message', { signal: AbortSignal.timeout(30_000) }),
      ownerClosed.then(([code, signal]) => assert.fail('Owner exited before ready: ' + [code, signal].join(' '))),
    ])
    assert.ok(state.pid > 0 && state.pid !== process.pid)
    assert.match(state.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(await fetch(new URL('/api/instance', state.url), { signal: AbortSignal.timeout(5000) })
      .then(response => response.status), 401)
    report.resident = state
    await cold('resident', resident, ['ready', state.generation, 1, 0, 0, state.pid].join(' '))
    const { observeHostSummary } = await import('../../src/host-client.mjs')
    const expected = { status: 'ready', generation: state.generation,
      mcp: { available: true, enabled: true, busy: false }, running: 0, queued: 0, ownerPid: state.pid }
    for (let index = 1; index <= count; ++index) {
      const begin = performance.now()
      const summary = await observeHostSummary({ store, registryRoot })
      const elapsedMs = performance.now() - begin
      report.samples.residentNode.push({ index, elapsedMs: compact(elapsedMs), summary })
      assert.deepEqual(summary, expected)
    }
    assert.equal(await sha256(addon), report.files.addon)
    assert.ok((await lstat(store)).isFile())
    report.passed = true
  } catch (error) {
    report.error = error.stack
    throw error
  } finally {
    try {
      if (owner?.connected) owner.send('stop', () => {})
      if (ownerClosed) {
        const deadline = AbortSignal.timeout(15_000)
        const [code, signal] = await Promise.race([ownerClosed, once(deadline, 'abort').then(() => {
          owner.kill()
          throw new Error('Fixture owner did not exit after disposal')
        })])
        assert.equal(signal, null)
        assert.equal(code, 0)
        report.ownerExit = { code, signal }
      }
    } catch (error) {
      report.passed = false
      report.cleanupError = error.stack
      throw error
    } finally {
      const stat = values => {
        const ordered = [...values].sort((left, right) => left - right)
        return { first: compact(values[0]), p50: compact(ordered[Math.ceil(ordered.length / 2) - 1]),
          p95: compact(ordered[Math.ceil(ordered.length * .95) - 1]), max: compact(ordered.at(-1)) }
      }
      report.summary = Object.fromEntries(Object.entries(report.samples).filter(([, samples]) => samples.length)
        .map(([name, samples]) => [name, { samples: samples.length, elapsedMs: stat(samples.map(sample => sample.elapsedMs)),
          ...(name === 'residentNode' ? {} : { peakPrivateMiB: stat(samples.map(sample => sample.peakPrivateBytes / 2 ** 20)) }) }]))
      report.finishedAt = new Date().toISOString()
      await writeFile(join(run, 'samples.json'), JSON.stringify(report, null, 2) + '\n')
      console.log(JSON.stringify(report.summary, null, 2))
    }
  }
}
