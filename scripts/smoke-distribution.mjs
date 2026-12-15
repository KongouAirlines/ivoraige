// Artifact-isolation acceptance for the portable Windows distribution.
// Usage: node scripts/smoke-distribution.mjs PACKAGE_DIRECTORY FRESH_WORK_DIRECTORY [COMPONENT_MANIFEST [ORIGINAL_PDF]]
// Artifact isolation evidence. Run in the target Windows environment for clean-VM acceptance.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { stopServer as terminateChild } from './smoke-package-process.mjs'

if (process.platform !== 'win32') throw new Error('Distribution smoke requires Windows')
if (process.argv.length < 4 || process.argv.length > 6) {
  throw new Error('Usage: node scripts/smoke-distribution.mjs PACKAGE_DIRECTORY FRESH_WORK_DIRECTORY [COMPONENT_MANIFEST [ORIGINAL_PDF]]')
}
const packageDirectory = resolve(process.argv[2])
const workDirectory = resolve(process.argv[3])
const workFromPackage = relative(packageDirectory, workDirectory)
if (workFromPackage === '' || (!isAbsolute(workFromPackage) &&
    workFromPackage !== '..' && !workFromPackage.startsWith(`..${sep}`))) {
  throw new Error('Work directory must be outside the package directory')
}
const componentManifest = process.argv[4] ? resolve(process.argv[4]) : undefined
const originalPDF = process.argv[5] ? resolve(process.argv[5]) : undefined
if (originalPDF && !componentManifest) throw new Error('An original PDF requires a component manifest')
if (await stat(workDirectory).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error))) {
  throw new Error(`Work directory must be fresh; refusing to overwrite ${workDirectory}`)
}
const runtime = join(packageDirectory, 'runtime', 'node.exe')
for (const path of [runtime, join(packageDirectory, 'app', 'src', 'launch.mjs'),
  join(packageDirectory, 'app', 'dist', 'web', 'index.html')]) {
  if (!(await stat(path).catch(() => null))?.isFile()) throw new Error(`Packaged file is missing: ${path}`)
}
if (componentManifest && !(await stat(componentManifest).catch(() => null))?.isFile()) {
  throw new Error(`Component manifest is missing: ${componentManifest}`)
}
if (originalPDF && !(await stat(originalPDF).catch(() => null))?.isFile()) {
  throw new Error(`Original PDF is missing: ${originalPDF}`)
}
await mkdir(dirname(workDirectory), { recursive: true })
await mkdir(workDirectory)
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const profile = join(workDirectory, 'profile')
const dataDirectory = join(workDirectory, 'data')
const registryRoot = join(workDirectory, 'owner-registry')
const temp = join(workDirectory, 'temp')
for (const path of [profile, temp, join(profile, 'AppData', 'Local'), join(profile, 'AppData', 'Roaming')]) {
  await mkdir(path, { recursive: true })
}
const env = {
  SystemRoot: systemRoot,
  WINDIR: process.env.WINDIR ?? systemRoot,
  COMSPEC: join(systemRoot, 'System32', 'cmd.exe'),
  PATH: join(systemRoot, 'System32'),
  USERPROFILE: profile,
  HOME: profile,
  LOCALAPPDATA: join(profile, 'AppData', 'Local'),
  APPDATA: join(profile, 'AppData', 'Roaming'),
  TEMP: temp,
  TMP: temp,
  IVORAIGE_HOST_REGISTRY_ROOT: registryRoot,
}
const evidence = {
  startedAt: new Date().toISOString(), passed: false, kind: 'artifact-isolation-smoke',
  cleanVmAcceptance: false, packageDirectory, workDirectory,
  runtime: 'runtime/node.exe', entry: 'app/src/launch.mjs',
  environment: { path: 'Windows System32 only', isolatedHome: true, registryRoot,
    networkUse: 'loopback HTTP; optional PDF installation uses a local manifest and assets',
    cleared: ['PYTHONPATH', 'PYTHONHOME', 'NODE_PATH', 'NODE_OPTIONS'] },
  checks: [], launches: [], documents: {}, modelCalls: null,
}
const liveChildren = new Set()
const liveOwners = new Set()
const loopbackOrigin = /^http:\/\/127\.0\.0\.1:\d+$/
const launchTimeoutMs = 45_000
const exitBudgetMs = 30_000

async function makePdfFixture(path) {
  const stream = 'BT /F1 18 Tf 72 720 Td (The sample remained stable.) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`
  }
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  await writeFile(path, pdf)
}

function check(name, details = {}) {
  evidence.checks.push({ name, ...details })
  console.log(JSON.stringify({ event: 'check', name, ...details }))
}
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex') }

async function smokeShellLaunchers(installation) {
  const app = join(installation, 'app')
  const { shellLauncherFiles, isShellBuildArtifact } = await import(pathToFileURL(join(app, 'src/host-artifacts.mjs')).href)
  const launchers = shellLauncherFiles()
  const shipped = []
  for (const directory of ['scripts', 'tray']) {
    for (const entry of await readdir(join(app, directory), { withFileTypes: true })) {
      assert.ok(entry.isFile(), `Unexpected packaged launcher directory: ${directory}/${entry.name}`)
      shipped.push(`${directory}/${entry.name}`)
    }
  }
  assert.deepEqual(shipped.sort(), [...launchers].sort())
  const dist = (await readdir(join(app, 'dist'), { recursive: true })).map(path => 'dist/' + path.replaceAll('\\', '/'))
  const src = (await readdir(join(app, 'src'), { recursive: true })).map(path => 'src/' + path.replaceAll('\\', '/'))
  for (const path of [...await readdir(app), ...dist, ...src]) {
    assert.equal(isShellBuildArtifact(path), false, `Unexpected portable shell build artifact: ${path}`)
  }

  const cwd = join(workDirectory, 'shell launcher 目录')
  await mkdir(cwd)
  const profile = join(cwd, 'profile')
  const shellEnv = { ...env, PATH: cwd, HOME: profile, USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile,
    TEMP: cwd, TMP: cwd, IVORAIGE_APP_ROOT: app, IVORAIGE_DATA_DIR: join(cwd, 'default data 数据'),
    IVORAIGE_HOST_REGISTRY_ROOT: join(cwd, 'owner registry') }
  const data = join(cwd, 'selected data 数据')
  const missing = join(cwd, 'missing native 程序.exe')
  for (const entry of ['desktop', 'tray']) {
    for (const args of [['--help'], [], ['--data-dir', data, '--binary', missing]]) {
      const label = [entry, ...args].join(' ')
      const result = spawnSync(join(installation, 'runtime', 'node.exe'), [join(app, 'src/launch.mjs'), entry, ...args], {
        cwd, env: shellEnv, encoding: 'utf8', windowsHide: true, timeout: 10_000,
      })
      assert.ifError(result.error)
      assert.equal(result.signal, null, label)
      if (args[0] === '--help') {
        assert.equal(result.status, 0, label + ': ' + result.stderr)
        assert.match(result.stdout, new RegExp(`\\b${entry}\\b`, 'i'), label)
        assert.match(result.stdout, /--binary/, label)
      } else {
        assert.ok(Number.isInteger(result.status) && result.status !== 0, label + ' must fail')
        assert.match(result.stderr, /--binary/, label)
        assert.doesNotMatch(result.stderr, /unknown (?:command|option)|ERR_MODULE_NOT_FOUND|Cargo on PATH/i, label)
        assert.equal(result.stdout, '', label)
      }
      assert.deepEqual(await readdir(cwd), [], label + ' must leave the data and owner registry absent')
    }
  }
  check('public-shell-launchers', { commands: ['desktop', 'tray'], nativeExecutableRequired: true,
    missingAndInvalidBinaryRejected: true, dataAndRegistryUntouched: true })
}

function command(installation, dataDir, args) {
  const child = spawn(join(installation, 'runtime', 'node.exe'), args, {
    cwd: workDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, IVORAIGE_DATA_DIR: dataDir, IVORAIGE_APP_ROOT: join(installation, 'app') },
  })
  liveChildren.add(child)
  let stdout = '', stderr = ''
  let spawnError
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.on('error', error => { spawnError = error })
  const closed = new Promise(done => child.once('close', (code, signal) => {
    liveChildren.delete(child)
    done({ code, signal, spawnError })
  }))
  return { child, closed, get stdout() { return stdout }, get stderr() { return stderr } }
}

function launch(installation, dataDir) {
  return command(installation, dataDir, [join(installation, 'app', 'src', 'launch.mjs'),
    '--no-open', '--data-dir', dataDir, '--port', '0'])
}

async function bounded(promise, timeoutMs, label) {
  const deadline = new AbortController()
  try {
    return await Promise.race([promise, delay(timeoutMs, undefined, { signal: deadline.signal }).then(() => {
      throw new Error(label + ' timed out')
    })])
  } finally { deadline.abort() }
}

function assertNormalExit(run, result, label) {
  if (result.spawnError) throw new Error(label + ' could not start', { cause: result.spawnError })
  assert.equal(result.code, 0, label + ' exited ' + (result.signal ?? result.code) + ': ' + run.stderr)
  assert.equal(result.signal, null)
}

// Run local discovery under the packaged runtime and its isolated environment.
// The controller only attaches. Exit targets the process created by launch().
const ownerControl = String.raw`
  import { join } from 'node:path'
  import { pathToFileURL } from 'node:url'

  const [modulePath, dataDir, pid, action, generation, dataDomainRef, budget] = process.argv.slice(1)
  try {
    const { attachHost, hostConfigBinding, exitAndObserve } = await import(pathToFileURL(modulePath).href)
    const store = join(dataDir, 'store.sqlite')
    if (action === 'exit') {
      const result = await exitAndObserve({ store, budgetMs: Number(budget),
        expectedGeneration: generation, expectedDomain: dataDomainRef, expectedPid: Number(pid) })
      process.stdout.write(JSON.stringify(result))
    } else {
      const binding = await hostConfigBinding({ store, settingsDir: join(dataDir, 'settings'),
        components: { directory: join(dataDir, 'components') } })
      const attached = await attachHost({ store, binding })
      try {
        const state = attached.attached.state
        if (attached.attached.ownerProcess?.pid !== Number(pid) ||
            state.lifetime !== 'resident' || state.storeOwnership !== 'held')
          throw new Error('Discovery did not identify the owned launcher')
        if (action === 'bootstrap') {
          if (state.state !== 'ready') throw new Error('Owner is not ready')
          const grant = await attached.client.request('ownerBootstrap')
          if (grant.generation !== attached.generation || grant.dataDomainRef !== attached.dataDomainRef)
            throw new Error('Incorrect bootstrap identity')
          process.stdout.write(JSON.stringify(grant))
        } else throw new Error('Unknown smoke control action')
      } finally { await attached.dispose() }
    }
  } catch (error) {
    process.stderr.write((error.details?.reason ?? error.message) + '\n')
    process.exitCode = 1
  }
`

async function control(owner, action, ...args) {
  const modulePath = join(owner.installation, 'app', 'src', 'host-client.mjs')
  const run = command(owner.installation, owner.dataDir, ['--input-type=module', '--eval', ownerControl,
    '--', modulePath, owner.dataDir, String(owner.launcher.child.pid), action, ...args])
  const result = await bounded(run.closed, launchTimeoutMs, 'Packaged control ' + action)
  assertNormalExit(run, result, 'Packaged control ' + action)
  try { return JSON.parse(run.stdout) }
  catch { throw new Error('Invalid packaged control response for ' + action) }
}

function request(origin, path, options = {}, timeoutMs = 10_000) {
  return fetch(new URL(path, origin), {
    ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  })
}

async function pairOwner(owner, grant) {
  assert.equal(grant.origin, owner.origin, 'Owner bootstrap origin must match launcher output')
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(grant.credential), 'Invalid owner bootstrap credential')
  const response = await request(owner.origin, '/api/host/session', {
    method: 'POST', headers: { Origin: owner.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: grant.credential }),
  })
  assert.equal(response.status, 200, 'Packaged owner pairing failed')
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  const { apiVersion, generation, dataDomainRef, csrfToken } = await response.json()
  assert.equal(apiVersion, '2.0')
  assert.equal(generation, owner.generation)
  assert.equal(dataDomainRef, owner.dataDomainRef)
  assert.ok(/^ivoraige_owner_[a-f0-9]{32}=[A-Za-z0-9_-]{43}$/.test(cookie), 'Invalid owner session cookie')
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(csrfToken), 'Invalid owner CSRF token')
  Object.assign(owner, { cookie, csrfToken })
}

async function startServer(installation, dataDir) {
  const started = performance.now()
  const launcher = launch(installation, dataDir)
  let onData
  const printed = new Promise(done => {
    onData = () => {
      const lines = launcher.stdout.split(/\r?\n/)
      lines.pop() // The trailing fragment may still grow.
      const origin = lines.find(line => loopbackOrigin.test(line))
      if (origin) done(origin)
    }
    launcher.child.stdout.on('data', onData)
    onData()
  })
  const earlyClose = launcher.closed.then(result => {
    assertNormalExit(launcher, result, 'Packaged launcher')
    throw new Error('Packaged launcher exited before reporting its origin')
  })
  let origin
  try { origin = await bounded(Promise.race([printed, earlyClose]), launchTimeoutMs, 'Packaged launcher') }
  finally { launcher.child.stdout.off('data', onData) }
  const owner = { launcher, installation, dataDir, origin }
  const grant = await control(owner, 'bootstrap')
  Object.assign(owner, { generation: grant.generation, dataDomainRef: grant.dataDomainRef })
  liveOwners.add(owner)
  await pairOwner(owner, grant)
  const startupMs = Math.round(performance.now() - started)
  const ready = { packageDirectory: installation, dataDirectory: dataDir, startupMs,
    pid: launcher.child.pid, origin, generation: owner.generation, dataDomainRef: owner.dataDomainRef }
  evidence.launches.push(ready)
  evidence.startupMs ??= startupMs
  console.log(JSON.stringify({ event: 'launcher-ready', ...ready }))
  return owner
}

async function stopOwner(owner) {
  owner.stop ??= (async () => {
    const accepted = await control(owner, 'exit', owner.generation, owner.dataDomainRef, String(exitBudgetMs))
    assert.equal(accepted.accepted, true, 'Packaged owner did not accept exit')
    assert.equal(accepted.generation, owner.generation)
    assert.match(accepted.operationId, /^[a-f0-9-]{36}$/)
    assert.deepEqual(accepted.exitObservation, { dataDomainRef: owner.dataDomainRef, generation: owner.generation,
      operationId: accepted.operationId, processExited: true, ownerReleased: true,
      observation: 'stopped', cleanupOutcome: 'confirmed' })
    const exit = await bounded(owner.launcher.closed, exitBudgetMs + 5_000, 'Packaged launcher exit')
    assertNormalExit(owner.launcher, exit, 'Packaged launcher')
    liveOwners.delete(owner)
    check('owner-exited', { dataDomainRef: owner.dataDomainRef, generation: owner.generation,
      operationId: accepted.operationId, cleanup: accepted.exitObservation.cleanupOutcome, pid: owner.launcher.child.pid, exitCode: exit.code })
  })()
  await owner.stop
}

function ownerFetch(owner, method, path, body, timeoutMs = 60_000) {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  return request(owner.origin, path, {
    method,
    headers: { Cookie: owner.cookie,
      ...(write ? { Origin: owner.origin, 'X-Ivoraige-CSRF': owner.csrfToken } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, timeoutMs)
}

async function invoke(owner, method, path, body) {
  const response = await ownerFetch(owner, method, path, body)
  const value = await response.json()
  assert.equal(value.apiVersion, '2.0', `${method} ${path} API version`)
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${JSON.stringify(value)}`)
  return value
}
async function waitTask(base, taskId, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const { task } = await invoke(base, 'GET', `/api/tasks/${encodeURIComponent(taskId)}?waitSeconds=2`)
    if (task.state === 'succeeded') return task
    if (['failed', 'canceled', 'paused', 'abandoned'].includes(task.state)) {
      throw new Error(`Task ${taskId} ended ${task.state}: ${JSON.stringify(task.error)}`)
    }
  }
  throw new Error(`Task ${taskId} timed out`)
}
async function waitComponent(base, taskId) {
  const until = Date.now() + 10 * 60_000
  while (Date.now() < until) {
    const { task } = await invoke(base, 'GET', `/api/components/tasks/${encodeURIComponent(taskId)}`)
    if (task.state === 'completed') return task
    if (['failed', 'killed'].includes(task.state)) {
      throw new Error(`Component installation ${taskId} ended ${task.state}: ${JSON.stringify(task.error)}`)
    }
    await delay(500)
  }
  throw new Error(`Component installation ${taskId} timed out`)
}
async function page(base, path) {
  const items = []
  let cursor
  do {
    const result = await invoke(base, 'GET', path + (cursor ? `${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : ''))
    items.push(...result.items)
    cursor = result.nextCursor
  } while (cursor)
  return items
}
let downloadIndex = 0
async function download(owner, artifact) {
  const response = await ownerFetch(owner, 'GET', `/api/artifacts/${encodeURIComponent(artifact.id)}/download`,
    undefined, 120_000)
  assert.equal(response.status, 200, `Download ${artifact.id}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes.length > 0, `Artifact ${artifact.id} is empty`)
  const file = `${++downloadIndex}.${artifact.format}`
  await mkdir(join(workDirectory, 'downloads'), { recursive: true })
  await writeFile(join(workDirectory, 'downloads', file), bytes)
  return { id: artifact.id, format: artifact.format, bytes: bytes.length, sha256: digest(bytes),
    file,
    pdfHeader: artifact.format === 'pdf' ? bytes.subarray(0, 5).toString('ascii') : undefined,
    content: artifact.format === 'pdf' ? undefined : bytes.toString('utf8') }
}
async function exportFormats(base, docId, formats, snapshotId) {
  const submitted = await invoke(base, 'POST', `/api/documents/${encodeURIComponent(docId)}/export`, {
    targetLang: 'zh-CN', outputs: formats.map(format => ({ format })),
    ...(snapshotId ? { snapshotId } : {}),
  })
  const task = await waitTask(base, submitted.taskId, 10 * 60_000)
  assert.equal(task.artifacts.length, formats.length)
  assert.ok(task.artifacts.every(item => item.snapshotId === submitted.snapshotId))
  const artifacts = []
  for (const artifact of task.artifacts) artifacts.push(await download(base, artifact))
  return { taskId: submitted.taskId, snapshotId: submitted.snapshotId, artifacts }
}
function evidenceExport(result) {
  return { ...result, artifacts: result.artifacts.map(({ content, ...summary }) => summary) }
}
function compareFrozen(first, replay, formats = first.artifacts.map(item => item.format)) {
  assert.equal(replay.snapshotId, first.snapshotId)
  for (const original of first.artifacts.filter(item => formats.includes(item.format))) {
    const repeated = replay.artifacts.find(item => item.format === original.format)
    assert.ok(repeated, `Replayed ${original.format} missing`)
    assert.equal(repeated.sha256, original.sha256, `Frozen ${original.format} changed`)
  }
}
async function humanAcceptAll(base, docId) {
  const units = await page(base, `/api/documents/${encodeURIComponent(docId)}/units?targetLang=zh-CN&limit=500`)
  const translatable = units.filter(unit => unit.translatable)
  assert.ok(translatable.length > 0, 'Document has no translatable units')
  const accepted = []
  for (const unit of translatable) {
    // Keep the complete source string so every PDF placeholder remains intact.
    const text = `译文：${unit.sourceText}`
    const { revision } = await invoke(base, 'PATCH', `/api/units/${encodeURIComponent(unit.id)}`, {
      targetLang: 'zh-CN', baseRevisionId: null, text,
    })
    await invoke(base, 'POST', `/api/revisions/${encodeURIComponent(revision.id)}/accept`,
      { expectedAcceptedRevisionId: null })
    accepted.push({ unitId: unit.id, revisionId: revision.id, sourceText: unit.sourceText })
  }
  return accepted
}
async function editAccepted(base, accepted) {
  const first = accepted[0]
  const { revision } = await invoke(base, 'PATCH', `/api/units/${encodeURIComponent(first.unitId)}`, {
    targetLang: 'zh-CN', baseRevisionId: first.revisionId, text: `修订：${first.sourceText}`,
  })
  await invoke(base, 'POST', `/api/revisions/${encodeURIComponent(revision.id)}/accept`,
    { expectedAcceptedRevisionId: first.revisionId })
  return revision.id
}
async function assertNoModelCalls(base) {
  const settings = await invoke(base, 'GET', '/api/settings/modelconfig')
  assert.equal(settings.settings.selected, null, 'Smoke must run without a model')
  const tasks = await page(base, '/api/tasks?limit=500')
  assert.ok(tasks.length > 0, 'Expected recorded import and export tasks')
  const calls = tasks.reduce((sum, task) => sum + task.stats.llmCalls, 0)
  assert.equal(calls, 0, 'Model calls must remain zero')
  evidence.modelCalls = calls
  check('no-model-calls', { taskCount: tasks.length, modelCalls: calls })
}

async function expectStatus(origin, path, status, options) {
  const response = await request(origin, path, options)
  await response.arrayBuffer()
  assert.equal(response.status, status, path)
}

async function verifyReopened(previous, next) {
  assert.equal(next.dataDomainRef, previous.dataDomainRef, 'A restart must preserve the data domain')
  assert.notEqual(next.generation, previous.generation, 'A restart must use a new owner generation')
  await expectStatus(next.origin, '/api/capabilities', 401, { headers: { Cookie: previous.cookie } })
  check('owner-reopened', { dataDomainRef: next.dataDomainRef,
    previousGeneration: previous.generation, generation: next.generation })
}

async function restartOwner(owner) {
  await stopOwner(owner)
  const next = await startServer(owner.installation, owner.dataDir)
  await verifyReopened(owner, next)
  return next
}

let failure
try {
  const runtimeProbe = spawnSync(runtime, ['-p', 'process.versions.node'], {
    cwd: workDirectory, env, encoding: 'utf8', windowsHide: true, timeout: 10_000,
  })
  assert.ifError(runtimeProbe.error)
  assert.equal(runtimeProbe.status, 0, `Packaged runtime probe failed: ${runtimeProbe.stderr}`)
  evidence.nodeVersion = runtimeProbe.stdout.trim()
  assert.equal(evidence.nodeVersion, '26.13.0', 'Portable smoke must use the validated bundled Node release')
  evidence.nodeSha256 = digest(await readFile(runtime))
  assert.equal(evidence.nodeSha256, '14319838b3f355e0398c13569a90270bce4fc68f25189f58c59b03dadae0e6d5',
    'Portable runtime must match the official Windows x64 Node.js executable')

  const first = await startServer(packageDirectory, dataDirectory)
  await expectStatus(first.origin, '/api/capabilities', 401)
  await expectStatus(first.origin, '/api/host-control', 403, {
    method: 'POST', headers: { Origin: first.origin, Cookie: first.cookie },
  })
  check('owner-authentication-required')
  const initial = await invoke(first, 'GET', '/api/capabilities')
  assert.ok(initial.inputFormats.includes('txt') && initial.inputFormats.includes('md'))
  assert.ok(initial.outputFormats.includes('md') && initial.outputFormats.includes('json'))
  assert.ok(!initial.inputFormats.includes('pdf') && !initial.outputFormats.includes('pdf'))
  const componentStatus = await invoke(first, 'GET', '/api/components')
  assert.equal(componentStatus.installed, null)
  check('initial-text-only-capabilities', { inputFormats: initial.inputFormats, outputFormats: initial.outputFormats })
  const index = await request(first.origin, '/')
  assert.equal(index.status, 200)
  assert.match(index.headers.get('content-type'), /text\/html/)
  assert.match(await index.text(), /<html/i)
  check('packaged-static-ui')

  const reuse = launch(packageDirectory, dataDirectory)
  assertNormalExit(reuse, await bounded(reuse.closed, launchTimeoutMs, 'Same-domain launch'), 'Same-domain launch')
  assert.equal(reuse.stdout.trim(), first.origin)
  check('instance-reuse', { url: first.origin, generation: first.generation })

  const imported = await invoke(first, 'POST', '/api/documents/import', {
    contentBase64: Buffer.from('The sample remained stable.\n\nA second paragraph records the result.').toString('base64'),
    format: 'txt', language: 'en', sourceId: 'distribution:txt', title: 'Distribution smoke text',
  })
  await waitTask(first, imported.taskId)
  const textDocId = imported.document.id
  const acceptedText = await humanAcceptAll(first, textDocId)
  const firstText = await exportFormats(first, textDocId, ['md', 'json'])
  assert.match(firstText.artifacts.find(item => item.format === 'md').content, /译文/)
  evidence.documents.text = { docId: textDocId, unitCount: acceptedText.length, initial: evidenceExport(firstText) }
  check('text-import-human-accept-and-export', { docId: textDocId, snapshotId: firstText.snapshotId })

  const secondary = await startServer(packageDirectory, join(workDirectory, 'other-data'))
  assert.notEqual(secondary.dataDomainRef, first.dataDomainRef)
  assert.notEqual(secondary.generation, first.generation)
  assert.notEqual(secondary.origin, first.origin)
  await expectStatus(secondary.origin, '/api/documents', 401, { headers: { Cookie: first.cookie } })
  assert.deepEqual(await page(secondary, '/api/documents'), [])
  await stopOwner(secondary)
  assert.equal((await invoke(first, 'GET', `/api/documents/${encodeURIComponent(textDocId)}`)).document.id, textDocId)
  check('data-domains-isolated', { primary: first.dataDomainRef, secondary: secondary.dataDomainRef })

  await stopOwner(first)
  const replacement = join(workDirectory, 'replacement app 目录')
  await cp(packageDirectory, replacement, { recursive: true, force: false, errorOnExist: true })
  await smokeShellLaunchers(replacement)
  let server = await startServer(replacement, dataDirectory)
  await verifyReopened(first, server)
  check('same-version-program-directory-replacement', { replacement,
    preservedDataDirectory: dataDirectory, sameVersionOnly: true })
  const textDoc = await invoke(server, 'GET', `/api/documents/${encodeURIComponent(textDocId)}`)
  assert.equal(textDoc.document.sourceId, 'distribution:txt')
  assert.equal((await invoke(server, 'GET', '/api/settings/modelconfig')).settings.selected, null)
  await editAccepted(server, acceptedText)
  const textReplay = await exportFormats(server, textDocId, ['md', 'json'], firstText.snapshotId)
  compareFrozen(firstText, textReplay)
  evidence.documents.text.replayed = evidenceExport(textReplay)
  check('text-restart-and-frozen-replay', { snapshotId: firstText.snapshotId })

  if (componentManifest) {
    const requested = await invoke(server, 'POST', '/api/components/local', { path: componentManifest })
    console.log(JSON.stringify({ event: 'component-install-started', taskId: requested.taskId }))
    const installation = await waitComponent(server, requested.taskId)
    check('local-pdf-install', { taskId: requested.taskId, state: installation.state,
      manifest: basename(componentManifest) })
    server = await restartOwner(server)
    const enabled = await invoke(server, 'GET', '/api/capabilities')
    assert.ok(enabled.inputFormats.includes('pdf') && enabled.outputFormats.includes('pdf'))
    const installed = await invoke(server, 'GET', '/api/components')
    assert.ok(installed.installed, 'PDF component was not retained after restart')
    check('pdf-capabilities-after-restart', { installed: installed.installed.version })

    {
      const pdfPath = originalPDF ?? join(workDirectory, 'fixture.pdf')
      if (!originalPDF) await makePdfFixture(pdfPath)
      const pdfImport = await invoke(server, 'POST', '/api/documents/import', {
        path: pdfPath, format: 'pdf', language: 'en', sourceId: 'distribution:pdf',
        title: 'Distribution smoke PDF',
      })
      console.log(JSON.stringify({ event: 'pdf-import-started', taskId: pdfImport.taskId }))
      const pdfTask = await waitTask(server, pdfImport.taskId, 10 * 60_000)
      const pdfDocId = pdfTask.result.document.id
      const acceptedPdf = await humanAcceptAll(server, pdfDocId)
      const firstPdf = await exportFormats(server, pdfDocId, ['pdf', 'md', 'json'])
      const pdfBytes = firstPdf.artifacts.find(item => item.format === 'pdf')
      assert.ok(pdfBytes.bytes > 100 && pdfBytes.sha256)
      assert.equal(pdfBytes.pdfHeader, '%PDF-')
      server = await restartOwner(server)
      const retained = await invoke(server, 'GET', `/api/documents/${encodeURIComponent(pdfDocId)}/snapshots/${encodeURIComponent(firstPdf.snapshotId)}`)
      assert.equal(retained.snapshot.id, firstPdf.snapshotId)
      const stillInstalled = await invoke(server, 'GET', '/api/components')
      assert.ok(stillInstalled.installed)
      check('pdf-snapshot-and-component-survive-restart', { snapshotId: firstPdf.snapshotId })
      await editAccepted(server, acceptedPdf)
      const pdfReplay = await exportFormats(server, pdfDocId, ['pdf', 'md', 'json'], firstPdf.snapshotId)
      assert.equal(pdfReplay.artifacts.find(item => item.format === 'pdf').pdfHeader, '%PDF-')
      compareFrozen(firstPdf, pdfReplay, ['md', 'json'])
      evidence.documents.pdf = { docId: pdfDocId, unitCount: acceptedPdf.length,
        fixture: originalPDF ? basename(originalPDF) : 'generated one-page PDF',
        initial: evidenceExport(firstPdf), replayed: evidenceExport(pdfReplay) }
      check('pdf-human-accept-and-frozen-replay', { docId: pdfDocId, snapshotId: firstPdf.snapshotId,
        byteIdenticalFormats: ['md', 'json'], pdfBytesValidated: true })
    }
  }
  await assertNoModelCalls(server)
  await stopOwner(server)
  evidence.passed = true
} catch (error) {
  failure = error
  evidence.error = { name: error.name, message: error.message, stack: error.stack }
} finally {
  const cleanupErrors = []
  for (const owner of liveOwners) {
    try { await stopOwner(owner) }
    catch (error) { cleanupErrors.push(error.message) }
  }
  for (const child of liveChildren) {
    try { await terminateChild(child) }
    catch (error) { cleanupErrors.push(error.message) }
  }
  if (cleanupErrors.length) {
    evidence.cleanupErrors = cleanupErrors
    evidence.passed = false
    failure ??= new Error('Could not stop every owned child process')
  }
  evidence.finishedAt = new Date().toISOString()
  await writeFile(join(workDirectory, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify({ passed: evidence.passed, evidence: join(workDirectory, 'evidence.json'),
    checks: evidence.checks.map(item => item.name), modelCalls: evidence.modelCalls }))
}
if (failure) throw failure
