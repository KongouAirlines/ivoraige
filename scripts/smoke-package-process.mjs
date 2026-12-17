import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { readdir, writeFile } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, join } from 'node:path'

const liveServers = new Set()

export function runPublicLauncher(executable, args, { cwd, env, systemRoot }) {
  return spawnSync(...publicLauncherCommand(executable, args, {
    cwd, env, systemRoot, encoding: 'utf8', windowsHide: true, timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'],
  }))
}

// Used by both one-shot probes and the long-lived native window test.
export function publicLauncherCommand(executable, args, { systemRoot, env, ...options }) {
  assert.ok(isAbsolute(executable), 'The public launcher must have an absolute path')
  if (process.platform !== 'win32') return [executable, args, { ...options, env }]

  assert.ok(isAbsolute(systemRoot), 'SystemRoot must have an absolute path')
  assert.match(executable, /\.cmd$/i)
  const shellEnv = { ...env }
  const tokens = [executable, ...args].map((value, index) => {
    // Constrain the values used by this smoke. Only fixed variable references
    // appear in the cmd command, and expansion takes place inside quotes.
    assert.doesNotMatch(value, /["%\u0000\r\n]/, 'Unsupported cmd smoke argument')
    const key = `IVORAIGE_SMOKE_CMD_${index}`
    shellEnv[key] = value
    return `"%${key}%"`
  })
  return [join(systemRoot, 'System32', 'cmd.exe'), ['/d', '/v:off', '/s', '/c', `"${tokens.join(' ')}"`], {
    ...options, env: shellEnv, windowsVerbatimArguments: true,
  }]
}

const argsChecked = 'ivoraige smoke: public launcher argv verified'
const launcherGuard = `
  import assert from 'node:assert/strict'
  import { realpathSync } from 'node:fs'
  assert.deepEqual(process.argv.slice(2), JSON.parse(process.env.IVORAIGE_SMOKE_EXPECTED_ARGS))
  assert.equal(realpathSync(process.argv[1]), realpathSync(process.env.IVORAIGE_SMOKE_EXPECTED_ENTRY))
  process.stderr.write(${JSON.stringify(argsChecked + '\n')})
`

export async function smokePublicShellLaunchers({ executable, nodeEntry, cwd, nodeDirectory }) {
  const windows = process.platform === 'win32'
  const windowsX64 = windows && process.arch === 'x64'
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const profile = join(cwd, 'profile')
  // Even a broken portable shim that drops the entire argument list cannot
  // create the default domain or open a browser under this directory.
  const blocker = join(cwd, 'default data fence')
  await writeFile(blocker, '', { flag: 'wx' })
  const env = {
    ...(windows ? { SystemRoot: systemRoot, WINDIR: systemRoot,
      PATHEXT: '.COM;.EXE;.BAT;.CMD' } : {}),
    PATH: nodeDirectory ? [nodeDirectory, ...(windows ? [join(systemRoot, 'System32')] : [])].join(delimiter) : cwd,
    HOME: profile, USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile, XDG_DATA_HOME: profile,
    TMPDIR: cwd, TEMP: cwd, TMP: cwd, IVORAIGE_DATA_DIR: join(blocker, 'domain'),
    IVORAIGE_HOST_REGISTRY_ROOT: join(cwd, 'owner registry'),
    NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(launcherGuard).toString('base64'),
    IVORAIGE_SMOKE_EXPECTED_ENTRY: nodeEntry,
  }
  const dataDir = join(cwd, 'selected data 中文')
  const missing = join(cwd, 'missing native 二进制.exe')
  async function probe(args, expected) {
    const label = args.join(' ')
    const result = runPublicLauncher(executable, args, {
      cwd, env: { ...env, IVORAIGE_SMOKE_EXPECTED_ARGS: JSON.stringify(args) }, systemRoot,
    })
    assert.ifError(result.error)
    assert.equal(result.signal, null, label)
    const stderr = result.stderr.split(/\r?\n/)
    assert.equal(stderr.filter(line => line === argsChecked).length, 1,
      `${label}: the public launcher must deliver the exact command and arguments\n${result.stderr}`)
    const diagnostic = stderr.filter(line => line !== argsChecked).join('\n')
    if (args.includes('--help')) {
      assert.equal(result.status, 0, label + ': ' + diagnostic)
      assert.match(result.stdout, expected, label)
      assert.equal(diagnostic.trim(), '', label)
    } else {
      assert.ok(Number.isInteger(result.status) && result.status !== 0, label + ' must fail')
      assert.match(diagnostic, expected, label)
      assert.equal(result.stdout, '', label)
    }
    assert.deepEqual(await readdir(cwd), [basename(blocker)], label + ' must leave data and registry absent')
  }
  await probe(['--help'], /ivoraige .*COMMAND/)
  for (const entry of ['desktop', 'tray']) {
    await probe([entry, '--help'], new RegExp(`Usage: ivoraige ${entry} --binary`))
    await probe([entry], windowsX64 ? /--binary requires the path/ : /require Windows x64/)
    await probe([entry, '--data-dir', dataDir, '--binary', missing],
      windowsX64 ? /--binary must point to an existing \.exe file/ : /require Windows x64/)
  }
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null
}

function waitForExit(child, timeoutMs) {
  if (hasExited(child)) return Promise.resolve(true)
  return new Promise(resolveExit => {
    const onExit = () => { clearTimeout(timer); resolveExit(true) }
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolveExit(hasExited(child))
    }, timeoutMs)
    child.once('exit', onExit)
    if (hasExited(child)) onExit()
  })
}

export async function stopServer(child, stopTimeoutMs = 5_000) {
  if (hasExited(child) || child.pid === undefined) return
  child.kill('SIGTERM')
  if (await waitForExit(child, stopTimeoutMs)) return
  child.kill('SIGKILL')
  if (await waitForExit(child, stopTimeoutMs)) return
  throw new Error(`Packaged CLI serve did not exit after SIGKILL (pid ${child.pid})`)
}

export async function stopLiveServers() {
  // If cleanup fails, the caller must not remove files still used by a server.
  for (const child of liveServers) await stopServer(child)
}

export async function startServer(cli, cwd, store, settingsDir, startupTimeoutMs = 20_000) {
  const child = spawn(process.execPath,
    [cli, 'serve', '--store', store, '--settings-dir', settingsDir, '--port', '0', '--mcp-enabled'],
    { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
  liveServers.add(child)
  child.once('exit', () => liveServers.delete(child))
  child.once('error', () => { if (child.pid === undefined) liveServers.delete(child) })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  // Keep an error listener for the entire child lifetime, including shutdown.
  let childError
  child.on('error', error => { childError = error })
  try {
    const url = await new Promise((resolveUrl, rejectUrl) => {
      const onError = error => finish(error)
      const onExit = (code, signal) => finish(new Error(`Packaged CLI serve exited ${code ?? signal}: ${stderr}`))
      const onData = () => {
        const match = /https?:\/\/[^\s]+/.exec(stdout)
        if (match) finish(null, match[0])
      }
      const timer = setTimeout(() => finish(new Error(`Packaged CLI serve timed out: ${stderr}`)), startupTimeoutMs)
      function finish(error, value) {
        clearTimeout(timer)
        child.off('error', onError)
        child.off('exit', onExit)
        child.stdout.off('data', onData)
        if (error) rejectUrl(error)
        else resolveUrl(value)
      }
      child.on('error', onError)
      child.on('exit', onExit)
      child.stdout.on('data', onData)
      onData()
    })
    if (childError || hasExited(child)) throw childError ?? new Error(`Packaged CLI serve exited during startup: ${stderr}`)
    return { url, close: (stopTimeoutMs) => stopServer(child, stopTimeoutMs) }
  } catch (error) {
    try { await stopServer(child) }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Packaged CLI serve failed and could not be stopped') }
    throw error
  }
}
