import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostNativeFiles } from '../src/host-artifacts.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const cache = path.join(root, 'evaluation', 'runs', 'tooling-0.1.x')
const nodeVersion = '26.15.1'
const headers = `node-v${nodeVersion}-headers.tar.gz`
const nodeDist = `https://nodejs.org/dist/v${nodeVersion}/`
const assets = {
  [headers]: {
    url: nodeDist + headers,
    sha256: '3f60c4c9207036010691b8506556dca58b8e7857958bdf0cb09e408692d206d2',
  },
  'node.lib': {
    url: nodeDist + 'win-x64/node.lib',
    sha256: 'caad0090dc3add94c06abd01e395e8ec0f1586c10071bda1f99480445d695f6f',
  },
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${path.basename(executable)} failed (${result.signal ?? `exit ${result.status}`})`)
  }
  return result.stdout
}

async function findVcvars() {
  const programFiles = process.env['ProgramFiles(x86)'] ?? process.env.ProgramFiles
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const installation = run(vswhere, [
    '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property', 'installationPath', '-utf8',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
  if (!installation) throw new Error('Install Visual Studio Build Tools with the MSVC x64 tools and a Windows SDK.')
  const vcvars = path.join(installation, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
  await access(vcvars)
  return vcvars
}

function verify(bytes, file, expected) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}`)
  }
}

async function stageNodeAsset(name, stage) {
  const { url, sha256 } = assets[name]
  const cached = path.join(cache, name)
  const staged = path.join(stage, name)
  let bytes
  try {
    bytes = await readFile(cached)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`Downloading ${url} failed (HTTP ${response.status})`)
    bytes = Buffer.from(await response.arrayBuffer())
    verify(bytes, url, sha256)

    const download = path.join(stage, `${name}.download`)
    await writeFile(download, bytes)
    await rename(download, cached)
  }
  verify(bytes, cached, sha256)
  await writeFile(staged, bytes)
}

async function compile(source, target, { tray = false, consoleTest = false } = {}) {
  const vcvars = await findVcvars()
  const system = path.join(process.env.SystemRoot, 'System32')
  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(path.join(cache, 'build-'))
  const destination = path.join(root, target)
  const binary = path.basename(destination)
  try {
    if (!tray) {
      await stageNodeAsset(headers, stage)
      await stageNodeAsset('node.lib', stage)
      run(path.join(system, 'tar.exe'), ['-xf', headers], { cwd: stage })
    }

    const relativeSource = path.relative(stage, path.join(root, source))
    // C++/WinRT in current Windows SDKs uses the standard coroutine headers.
    const standard = tray ? 'c++20' : 'c++17'
    const flags = `/nologo /MT /utf-8 /std:${standard} /EHsc /W4 /O2 /DUNICODE /D_UNICODE`
    const libraries = 'Advapi32.lib Bcrypt.lib'
    const targetFlags = tray ? '' : `/LD /I"node-v${nodeVersion}\\include\\node"`
    const link = tray
      ? `/SUBSYSTEM:${consoleTest ? 'CONSOLE' : 'WINDOWS'} Shell32.lib User32.lib Ole32.lib OleAut32.lib RuntimeObject.lib`
      : 'node.lib'
    // CMD receives only fixed arguments. The CALL expansion resolves the vcvars
    // variable on its second pass, so % and other metacharacters in it stay literal.
    await writeFile(path.join(stage, 'build.cmd'), [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'call "%%IVORAIGE_VCVARS%%"',
      'if errorlevel 1 exit /b %errorlevel%',
      'set CL=',
      'set _CL_=',
      'set LINK=',
      'set _LINK_=',
      `cl.exe ${flags} ${targetFlags} "${relativeSource}" /Fo:build.obj /link /Brepro /OUT:${binary} ${link} ${libraries}`,
      'exit /b %errorlevel%',
      '',
    ].join('\r\n'), 'ascii')
    run(path.join(system, 'cmd.exe'), ['/d', '/v:off', '/s', '/c', 'build.cmd'], {
      cwd: stage,
      // VsDevCmd otherwise starts an optional Windows PowerShell telemetry process.
      env: { ...process.env, IVORAIGE_VCVARS: vcvars, VSCMD_SKIP_SENDTELEMETRY: '1' },
    })

    await mkdir(path.dirname(destination), { recursive: true })
    try {
      // Publish only a completed binary. Windows refuses the rename if the
      // destination is mapped as an executable or otherwise locked.
      await rename(path.join(stage, binary), destination)
    } catch (error) {
      if (['EACCES', 'EBUSY', 'EPERM'].includes(error.code)) {
        throw new Error(`Cannot replace ${destination}. Close any process using it and rebuild.`, { cause: error })
      }
      throw error
    }
    console.log(`Built ${path.relative(root, destination)}`)
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function main(args) {
  if (args.length > 1 || (args.length === 1 && !['--tray', '--tray-tips-test', '--tray-actions-test', '--setup-startup-test', '--volume-root-test', '--tray-driver'].includes(args[0]))) {
    throw new Error('Usage: node scripts/build-windows-host.mjs [--tray|--tray-tips-test|--tray-actions-test|--setup-startup-test|--volume-root-test|--tray-driver]')
  }
  const [addon] = hostNativeFiles()
  if (!addon) {
    console.log('Skipping Windows native build on this platform')
    return
  }
  if (args[0] === '--tray-driver')
    return compile('test/native/tray-driver.cpp', 'dist/tray/driver.exe', { tray: true, consoleTest: true })
  if (args[0] === '--volume-root-test')
    return compile('test/fixtures/windows-volume-root.cpp', 'dist/test/windows-volume-root.exe', { tray: true, consoleTest: true })
  if (args[0] === '--setup-startup-test')
    return compile('test/fixtures/windows-setup-startup.cpp', 'dist/test/windows-setup-startup.exe', { tray: true, consoleTest: true })
  if (args[0] === '--tray-actions-test')
    return compile('test/fixtures/windows-tray-actions.cpp', 'dist/test/windows-tray-actions.exe', { tray: true, consoleTest: true })
  if (args[0] === '--tray-tips-test')
    return compile('test/fixtures/windows-tray-tips.cpp', 'dist/test/windows-tray-tips.exe', { tray: true })
  if (args[0] === '--tray') return compile('tray/main.cpp', 'dist/tray/ivoraige-tray.exe', { tray: true })
  await compile('native/windows/addon.cpp', addon)
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
