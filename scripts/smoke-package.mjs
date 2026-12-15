import { cp, mkdir, mkdtemp, readdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { x as extractTar } from 'tar'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { startServer, stopLiveServers } from './smoke-package-process.mjs'
import assert from 'node:assert/strict'
import { validatePackagedLinks } from './release-docs.mjs'
import { stageNpmPackage } from './pack-npm.mjs'
import { hostNativeFiles, isShellBuildArtifact, shellLauncherFiles } from '../src/host-artifacts.mjs'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = resolve(tmpdir())
const npmCli = process.env.npm_execpath
if (!npmCli) throw new Error('Run this check with npm run smoke:package')
const work = await mkdtemp(join(tempRoot, 'ivoraige-package-smoke- 中文 '))
// Keep domain registration and owner discovery inside this isolated smoke.
process.env.IVORAIGE_HOST_REGISTRY_ROOT = join(work, 'owner-registry')
const HTTP_TIMEOUT_MS = 10_000
const PROCESS_TIMEOUT_MS = 180_000

function request(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
}

function run(command, args, cwd) {
  const env = { ...process.env, npm_config_cache: join(work, 'npm-cache') }
  // npm run forwards npm 12's allow-scripts flag; a nested project install
  // rejects that flag. This smoke explicitly disables all lifecycle scripts.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'npm_config_allow_scripts') delete env[key]
  const label = args[0] === npmCli ? `npm ${args[1]}` : args[0]
  const started = performance.now()
  console.log(`[package smoke] start ${label} in ${cwd}`)
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: PROCESS_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  })
  const elapsed = Math.round(performance.now() - started)
  console.log(`[package smoke] finish ${label} after ${elapsed}ms (${result.error?.code ?? result.status})`)
  if (result.error) {
    throw new Error(`${label} failed after ${elapsed}ms: ${result.error.code}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`, { cause: result.error })
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status})\n${result.stdout}\n${result.stderr}`)
  }
  return result.stdout
}

async function smokeShellLaunchers(cli) {
  const cwd = join(work, 'shell launcher 目录')
  await mkdir(cwd)
  const profile = join(cwd, 'profile')
  const data = join(cwd, 'selected data 数据')
  const missing = join(cwd, 'missing native 程序.exe')
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const env = {
    ...(process.platform === 'win32' ? { SystemRoot: systemRoot, WINDIR: systemRoot } : {}),
    PATH: cwd, HOME: profile, USERPROFILE: profile, LOCALAPPDATA: profile, XDG_DATA_HOME: profile,
    TMPDIR: cwd, TEMP: cwd, TMP: cwd,
    IVORAIGE_DATA_DIR: join(cwd, 'default data 数据'),
    IVORAIGE_HOST_REGISTRY_ROOT: join(cwd, 'owner registry'),
  }
  for (const entry of ['desktop', 'tray']) {
    for (const args of [['--help'], [], ['--data-dir', data, '--binary', missing]]) {
      const label = [entry, ...args].join(' ')
      const result = spawnSync(process.execPath, [cli, entry, ...args], {
        cwd, env, encoding: 'utf8', windowsHide: true, timeout: 10_000,
      })
      assert.ifError(result.error)
      assert.equal(result.signal, null, label)
      if (args[0] === '--help') {
        assert.equal(result.status, 0, label + ': ' + result.stderr)
        assert.match(result.stdout, new RegExp(`\\b${entry}\\b`, 'i'), label)
        assert.match(result.stdout, /--binary/, label)
      } else {
        assert.ok(Number.isInteger(result.status) && result.status !== 0, label + ' must fail')
        assert.match(result.stderr, process.platform === 'win32' ? /--binary/ : /--binary|Windows/i, label)
        assert.doesNotMatch(result.stderr, /unknown (?:command|option)|ERR_MODULE_NOT_FOUND|Cargo on PATH/i, label)
        assert.equal(result.stdout, '', label)
      }
      assert.deepEqual(await readdir(cwd), [], label + ' must leave the data and owner registry absent')
    }
  }
  console.log('[package smoke] public desktop and tray launchers passed with no native executable or toolchain')
}

async function pairOwner(cli, store, settingsDir, origin) {
  const result = spawnSync(process.execPath,
    [join(root, 'scripts/smoke-package-client.mjs'), cli, store, settingsDir, origin],
    { windowsHide: true, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0)
    throw new Error(`Package client bootstrap failed (${result.error?.code ?? result.status}): ${result.stderr}`)
  const { generation, dataDomainRef, credential } = JSON.parse(result.stdout)
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(credential))
  const response = await request(new URL('/api/host/session', origin), {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }), redirect: 'error',
  })
  if (!response.ok) throw new Error(`Packaged owner pairing failed (${response.status})`)
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  const { csrfToken } = await response.json()
  assert.match(cookie, /^ivoraige_owner_[a-f0-9]{32}=[A-Za-z0-9_-]{43}$/)
  assert.match(csrfToken, /^[A-Za-z0-9_-]{43}$/)
  const refreshed = await request(new URL('/api/host/session/refresh', origin), {
    method: 'POST', headers: { Origin: origin, Cookie: cookie }, redirect: 'error',
  })
  assert.equal(refreshed.status, 200)
  const nextCsrfToken = (await refreshed.json()).csrfToken
  assert.match(nextCsrfToken, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(nextCsrfToken, csrfToken)
  return { origin, cookie, csrfToken: nextCsrfToken, generation, dataDomainRef }
}

async function stopPackagedOwner(cli, store, owner) {
  // Keep this parent asynchronous so POSIX can reap the owned server.
  const { stdout } = await promisify(execFile)(process.execPath,
    [cli, 'host', 'exit', '--wait', '--json', '--store', store, '--expected-generation', owner.generation],
    { windowsHide: true, timeout: 30_000 })
  const stopped = JSON.parse(stdout)
  assert.equal(stopped.accepted, true)
  assert.deepEqual(stopped.exitObservation, { generation: owner.generation, dataDomainRef: owner.dataDomainRef,
    operationId: stopped.operationId, processExited: true, ownerReleased: true,
    observation: 'stopped', cleanupOutcome: 'confirmed' })
}

function ownerFetch(owner, method, path, body) {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  return request(new URL(path, owner.origin), { method, redirect: 'error',
    headers: { Cookie: owner.cookie, ...(write ? { Origin: owner.origin,
      'X-Ivoraige-CSRF': owner.csrfToken } : {}),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) })
}

async function api(owner, method, path, body) {
  const response = await ownerFetch(owner, method, path, body)
  const result = await response.json()
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${JSON.stringify(result)}`)
  assert.equal(result.apiVersion, '2.0')
  return result
}

async function waitTask(owner, taskId) {
  for (let i = 0; i < 100; i++) {
    const { task } = await api(owner, 'GET', `/api/tasks/${taskId}`)
    if (task.state === 'succeeded') return task
    if (['failed', 'canceled', 'paused'].includes(task.state))
      throw new Error(`Packaged task ${taskId} ended ${task.state}: ${JSON.stringify(task.error)}`)
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  throw new Error(`Packaged task ${taskId} did not finish`)
}

try {
  const stage = join(work, 'staged-source')
  await stageNpmPackage(root, stage)
  const packResult = JSON.parse(run(process.execPath, [npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', work], stage))
  const packed = Array.isArray(packResult) ? packResult : Object.values(packResult)
  if (packed.length !== 1) throw new Error(`Expected one package tarball; got ${packed.length}`)
  const files = new Set(packed[0].files.map(file => file.path.replaceAll('\\', '/')))
  const launchers = shellLauncherFiles()
  const required = ['src/mcp.mjs', 'src/mcp-registry.mjs', 'docs/plan/0.1.0/mcp-guide.md',
    'docs/plan/0.1.x/host-control-guide.md', 'src/host-bootstrap.mjs', 'src/app.mjs', 'src/cli.mjs', 'src/http.mjs', 'dist/dsh.mjs',
    'dist/web/index.html', 'dist/web/app.js', 'dist/web/app.css', 'dist/web/assets/tokens.css',
    'dist/web/assets/controls.css', 'dist/web/assets/symbols.svg', 'dist/web/assets/ivoraige-lockup-night.svg',
    'dist/web/pdf-guide.html', 'dist/web/release-info.json', 'README.md', 'README.zh-CN.md',
    'CONTRIBUTING.md', 'SECURITY.md', 'docs/plan/0.1.0/capabilities.md',
    'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt', ...hostNativeFiles(), ...launchers]
  for (const path of required) {
    if (!files.has(path)) throw new Error(`Package is missing required file: ${path}`)
  }
  assert.deepEqual([...files].filter(path => /^(?:scripts|tray)\//.test(path)).sort(), [...launchers].sort())
  for (const path of files) {
    assert.doesNotMatch(path, /^(?:dist\/test|test|native)\/|\.(?:ps1|cs)$/i)
    assert.equal(isShellBuildArtifact(path), false, `Unexpected shell build artifact: ${path}`)
    if (/^(?:experiments|vendor|evaluation\/private|evaluation\/runs)(?:\/|$)/.test(path)) {
      throw new Error(`Package unexpectedly includes excluded path: ${path}`)
    }
    if (/(?:^|\/)\.env(?:\..*)?$/.test(path)) {
      throw new Error(`Package unexpectedly includes an environment file: ${path}`)
    }
  }

  assert.ok(![...files].some(path => path.startsWith('plugins/mineru/')), 'Core must not embed MinerU source package')
  const pluginPack = JSON.parse(run(process.execPath, [npmCli, 'pack', '--json', '--ignore-scripts',
    '--pack-destination', work], join(root, 'plugins/mineru')))[0]
  assert.deepEqual(pluginPack.files.map(file => file.path).sort(),
    ['LICENSE', 'cordis.patch.yml', 'index.mjs', 'package.json', 'pdf_content.py', 'pdf_pages.py', 'pdf_recovery.py', 'pdf_render.py', 'pdf_tagged.py', 'runner.py'])
  const pluginSource = join(work, 'independent-plugin')
  await mkdir(pluginSource)
  await extractTar({ file: join(work, pluginPack.filename), cwd: pluginSource, strip: 1 })
  const tarball = join(work, packed[0].filename)
  await writeFile(join(work, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  run(process.execPath, [npmCli, 'install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=http', tarball], work)
  const cli = join(work, 'node_modules', packed[0].name, 'src', 'cli.mjs')
  await smokeShellLaunchers(cli)
  await validatePackagedLinks(join(work, 'node_modules', 'ivoraige'),
    JSON.parse(await readFile(join(work, 'node_modules', 'ivoraige', 'dist/web/release-info.json'), 'utf8')))
  const probe = join(work, 'installed-package-smoke.mjs')
  await writeFile(probe, `
    import assert from 'node:assert/strict'
    import { readFile } from 'node:fs/promises'
    import { createApp } from ${JSON.stringify(packed[0].name)}
    const app = await createApp()
    try {
      if (!app.parse || !app.outputs || typeof app.dispose !== 'function') {
        throw new Error('Installed package createApp() did not expose the expected parse/output services')
      }
      const parsed = await app.parse.parse({ format: 'txt', content: 'First paragraph.\\n\\nSecond paragraph.' })
      if (parsed.units.length !== 2) throw new Error('Installed TXT parser failed')
    } finally {
      await app.dispose()
    }
    const persistent = await createApp({ store: './smoke.sqlite', exportDir: './outputs' })
    let docId
    try {
      const { document } = await persistent.records.importDocument({ format: 'txt', content: 'Package test.' },
        { sourceId: 'package:smoke', language: 'en' })
      docId = document.id
      const [unit] = persistent.records.listUnits(docId, { targetLang: 'zh' })
      const revision = await persistent.records.writeRevision(unit.id,
        { targetLang: 'zh', text: '安装包测试。', origin: 'imported', baseRevisionId: null })
      await persistent.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
      const { artifacts } = await persistent.exporter.exportDocument(docId,
        { targetLang: 'zh', outputs: [{ format: 'json' }] })
      assert.equal(JSON.parse(await readFile(artifacts[0].path, 'utf8')).units[0].text, '安装包测试。')
    } finally { await persistent.dispose() }
    const reopened = await createApp({ store: './smoke.sqlite' })
    try { assert.equal(reopened.records.getDocument(docId).sourceId, 'package:smoke') }
    finally { await reopened.dispose() }
  `)
  run(process.execPath, [probe], work)
  const pluginCli = join(work, 'node_modules', packed[0].name, 'src', 'plugin-install.mjs')
  const pluginProfile = join(work, 'independent-profile')
  const pluginOptions = JSON.stringify({ storePath: join(work, 'independent.sqlite'),
    config: { directory: join(work, 'mineru-data') } })
  assert.equal(JSON.parse(run(process.execPath, [pluginCli, 'install', pluginProfile, pluginSource, pluginOptions], work)).application,
    'restart-required')
  assert.equal(JSON.parse(run(process.execPath, [pluginCli, 'list', pluginProfile], work)).plugins[0].enabled, true)
  run(process.execPath, [pluginCli, 'disable', pluginProfile, '@ivoraige/mineru-source'], work)
  run(process.execPath, [pluginCli, 'remove', pluginProfile, '@ivoraige/mineru-source'], work)
  assert.match(run(process.execPath, [cli, 'help'], work), /Commands: import, documents/)
  const dataDir = join(work, 'user-data')
  await mkdir(dataDir)
  const store = join(dataDir, 'store.sqlite')
  const settingsDir = join(dataDir, 'settings')
  let server = await startServer(cli, work, store, settingsDir)
  let docId, snapshotId, originalArtifacts
  try {
    const owner = await pairOwner(cli, store, settingsDir, server.url)
    assert.equal((await request(new URL('/api/settings/modelconfig', server.url))).status, 401)
    const mcp = new Client({ name: 'package-smoke', version: '0.1.0' })
    try {
      await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', server.url), {
        requestInit: { redirect: 'error', headers: { Cookie: owner.cookie, Origin: owner.origin,
          'X-Ivoraige-CSRF': owner.csrfToken } },
      }))
      assert.ok((await mcp.listTools()).tools.some(tool => tool.name === 'ivoraige_import'))
      const result = await mcp.callTool({ name: 'ivoraige_capabilities', arguments: {} })
      assert.equal(result.isError, undefined)
      assert.ok(result.structuredContent.inputFormats.includes('txt'))
    } finally { await mcp.close() }
    let guide, release
    for (const [path, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css'],
      ['/assets/tokens.css', 'text/css'], ['/assets/controls.css', 'text/css'], ['/assets/symbols.svg', 'image/svg'],
      ['/assets/watercolor-brush.webp', 'image/webp'], ['/assets/watercolor-sweep.webp', 'image/webp'],
      ['/assets/watercolor-grain.webp', 'image/webp'],
      ['/pdf-guide.html', 'text/html'], ['/release-info.json', 'application/json']]) {
      const response = await request(new URL(path, server.url))
      assert.equal(response.status, 200, `Packaged UI ${path}`)
      assert.match(response.headers.get('content-type'), new RegExp(type))
      if (type === 'image/webp') {
        const image = Buffer.from(await response.arrayBuffer())
        assert.equal(image.toString('ascii', 0, 4), 'RIFF')
        assert.equal(image.toString('ascii', 8, 12), 'WEBP')
        continue
      }
      const body = await response.text()
      assert.ok(body.length > 20)
      if (path === '/pdf-guide.html') guide = body
      if (path === '/release-info.json') release = JSON.parse(body)
    }
    assert.match(guide, /PDF 使用指南/)
    assert.match(guide, /安装指南/)
    assert.equal(release.version, packed[0].version)
    assert.match(release.sourceCommit, /^[a-f0-9]{40}$/)
    const before = await api(owner, 'GET', '/api/settings/modelconfig')
    assert.equal(before.settings.selected, null)
    const configured = await api(owner, 'PATCH', '/api/settings/modelconfig', {
      provider: 'smoke', model: 'scientific', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:9999/v1', credentialRef: 'IVORAIGE_SMOKE_KEY',
      contextWindow: 8192, maxTokens: 512,
    })
    assert.equal(configured.settings.selected.provider, 'smoke')
    const credential = await api(owner, 'PUT', '/api/settings/credentials',
      { ref: 'IVORAIGE_SMOKE_KEY', value: 'smoke-fake-token' })
    assert.doesNotMatch(JSON.stringify(credential), /smoke-fake-token/)
    assert.equal((await api(owner, 'GET', '/api/settings/modelconfig')).settings.credentials.smoke.configured, true)
    const imported = await api(owner, 'POST', '/api/documents/import', {
      contentBase64: Buffer.from('# Findings\n\nThe sample is stable.').toString('base64'),
      format: 'md', language: 'en', sourceId: 'package:markdown', origin: 'cli',
    })
    docId = imported.document.id
    await waitTask(owner, imported.taskId)
    const { items: units } = await api(owner, 'GET',
      `/api/documents/${docId}/units?targetLang=zh-CN`)
    assert.ok(units.length >= 2)
    for (const unit of units.filter(item => item.translatable)) {
      const { revision } = await api(owner, 'PATCH', `/api/units/${unit.id}`, {
        targetLang: 'zh-CN', baseRevisionId: null, text: `译文 ${unit.sourceText}`,
      })
      await api(owner, 'POST', `/api/revisions/${revision.id}/accept`,
        { expectedAcceptedRevisionId: null })
    }
    const exported = await api(owner, 'POST', `/api/documents/${docId}/export`, {
      targetLang: 'zh-CN', outputs: [{ format: 'md' }, { format: 'json' }],
    })
    const task = await waitTask(owner, exported.taskId)
    assert.equal(task.artifacts.length, 2)
    assert.ok(task.artifacts.every(item => item.snapshotId === exported.snapshotId))
    snapshotId = exported.snapshotId
    originalArtifacts = new Map()
    for (const artifact of task.artifacts) {
      const response = await ownerFetch(owner, 'GET', `/api/artifacts/${artifact.id}/download`)
      assert.equal(response.status, 200)
      originalArtifacts.set(artifact.id, Buffer.from(await response.arrayBuffer()))
    }
    const markdown = task.artifacts.find(item => item.format === 'md')
    assert.match(originalArtifacts.get(markdown.id).toString('utf8'), /译文/)
    await stopPackagedOwner(cli, store, owner)
  } finally { await server.close() }
  // Preserve the complete isolated user directory after the server releases SQLite.
  const backup = join(work, 'user-data-backup')
  await cp(dataDir, backup, { recursive: true })
  assert.deepEqual(await readFile(join(backup, 'store.sqlite')), await readFile(store))
  assert.ok((await readdir(join(backup, 'settings'))).length > 0)
  assert.ok((await readdir(join(backup, 'exports'))).length > 0)
  const replacement = join(work, 'replacement-install')
  await mkdir(replacement)
  // Reinstall the same resolved dependency graph, not another network resolution.
  // Copy only manifests and the original tarball: node_modules is rebuilt independently.
  for (const name of ['package.json', 'package-lock.json', packed[0].filename])
    await cp(join(work, name), join(replacement, name))
  run(process.execPath, [npmCli, 'ci', '--offline', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=http'], replacement)
  const replacementCli = join(replacement, 'node_modules', packed[0].name, 'src', 'cli.mjs')
  assert.notEqual(replacementCli, cli)
  assert.equal(JSON.parse(await readFile(join(replacement, 'node_modules', packed[0].name, 'package.json'), 'utf8')).version,
    packed[0].version)
  server = await startServer(replacementCli, replacement, store, settingsDir)
  try {
    const owner = await pairOwner(replacementCli, store, settingsDir, server.url)
    const settings = await api(owner, 'GET', '/api/settings/modelconfig')
    assert.equal(settings.settings.selected.provider, 'smoke')
    assert.equal(settings.settings.credentials.smoke.configured, true)
    const { document } = await api(owner, 'GET', `/api/documents/${docId}`)
    assert.equal(document.sourceId, 'package:markdown')
    const { items: artifacts } = await api(owner, 'GET', `/api/documents/${docId}/artifacts`)
    assert.equal(artifacts.length, 2)
    assert.ok(artifacts.every(item => item.snapshotId === snapshotId))
    const { snapshot } = await api(owner, 'GET', `/api/documents/${docId}/snapshots/${snapshotId}`)
    assert.equal(snapshot.id, snapshotId)
    for (const artifact of artifacts) {
      const response = await ownerFetch(owner, 'GET', `/api/artifacts/${artifact.id}/download`)
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), originalArtifacts.get(artifact.id))
    }
    await stopPackagedOwner(replacementCli, store, owner)
  } finally { await server.close() }
  console.log(`Verified ${packed[0].filename} (${files.size} files), parsing, offline reinstall, saved settings, frozen exports, MCP and static UI`)
} finally {
  // Never remove the installation while an owned server might still use it.
  await stopLiveServers()
  const resolvedWork = resolve(work)
  if (!resolvedWork.startsWith(`${tempRoot}${sep}`) || !resolvedWork.split(sep).at(-1).startsWith('ivoraige-package-smoke-')) {
    throw new Error(`Refusing to remove unexpected temporary path: ${resolvedWork}`)
  }
  await rm(resolvedWork, { recursive: true, force: true })
}
console.log('Package smoke passed, including removal of both installations')
