// Run in Windows Sandbox using the staged portable Node executable in C:\Input.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, cp, lstat, mkdir, open, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { release, version } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Windows Sandbox acceptance requires Windows x64')
}
const { values } = parseArgs({
  options: {
    'input-dir': { type: 'string', default: 'C:\\Input' },
    'results-dir': { type: 'string', default: 'C:\\Results' },
    'package-dir': { type: 'string', default: 'C:\\Package' },
    'work-dir': { type: 'string', default: 'C:\\Acceptance' },
    'core-only': { type: 'boolean' },
    'require-no-powershell': { type: 'boolean' },
  },
})
const input = resolve(values['input-dir'])
const results = resolve(values['results-dir'])
const packageDirectory = resolve(values['package-dir'])
const workDirectory = resolve(values['work-dir'])
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const system32 = join(systemRoot, 'System32')
const coreOnly = values['core-only']
const report = {
  scope: coreOnly ? 'core-only' : 'core-and-pdf',
  startedAt: new Date().toISOString(), finishedAt: null, passed: false, stage: 'starting',
  failedAtStage: null, packageArchive: null, smokeExitCode: null, evidencePassed: null,
  checks: [], error: null,
}
let ranSmoke = false

async function statIfPresent(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function canonicalLocation(path) {
  if (await statIfPresent(path)) return realpath(path)
  const parent = dirname(path)
  if (parent === path) throw new Error(`Path root is unavailable: ${path}`)
  return join(await canonicalLocation(parent), relative(parent, path))
}

function contains(parent, path) {
  const rest = relative(parent, path)
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

async function checkSeparateDirectories() {
  const paths = await Promise.all([input, results, packageDirectory, workDirectory].map(canonicalLocation))
  for (const [index, path] of paths.entries()) {
    if (paths.slice(index + 1).some(other => contains(path, other) || contains(other, path))) {
      throw new Error(`Input, results, package and work directories must be separate: ${path}`)
    }
  }
}

async function saveJson(data, filename) {
  await writeFile(join(results, filename), JSON.stringify(data, null, 2) + '\n')
}

async function stage(name) {
  report.stage = name
  await saveJson(report, 'report.json')
}

function findTool(name) {
  const query = spawnSync(join(system32, 'where.exe'), [name], {
    cwd: system32, encoding: 'utf8', windowsHide: true,
  })
  if (query.error) throw query.error
  if (query.status === 1) return []
  if (query.status !== 0) throw new Error(`Could not locate ${name}: ${query.stderr}`)
  return query.stdout.trim().split(/\r?\n/).filter(Boolean)
}

async function toolLocations() {
  const powershell51 = findTool('powershell.exe')
  for (const directory of [system32, join(systemRoot, 'SysWOW64')]) {
    const legacy = join(directory, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (await statIfPresent(legacy)) powershell51.push(legacy)
  }
  const powershell7 = findTool('pwsh.exe')
  const programFilesPaths = new Set([process.env.ProgramFiles, process.env['ProgramFiles(x86)']])
  for (const path of programFilesPaths) {
    if (!path) continue
    const parent = join(path, 'PowerShell')
    if (!(await statIfPresent(parent))) continue
    for (const folder of await readdir(parent, { withFileTypes: true })) {
      if (!folder.isDirectory() && !folder.isSymbolicLink()) continue
      const candidate = join(parent, folder.name, 'pwsh.exe')
      if (await statIfPresent(candidate)) powershell7.push(candidate)
    }
  }
  return {
    powershell: { legacy: [...new Set(powershell51)], modern: [...new Set(powershell7)] },
    preinstalledTools: ['node.exe', 'python.exe', 'git.exe'].flatMap(name =>
      findTool(name).map(source => ({ name, source }))),
  }
}

async function writeEnvironment() {
  let tools
  let toolQueryError = null
  try {
    tools = await toolLocations()
  } catch (error) {
    toolQueryError = error.message
  }
  await saveJson({
    os: version(), version: release(), build: release().split('.').at(-1), arch: process.arch,
    powershell: tools?.powershell ?? null, preinstalledTools: tools?.preinstalledTools ?? [], toolQueryError,
    bootstrapNode: { path: process.execPath, version: process.version },
  }, 'environment.json')
  if (values['require-no-powershell'] &&
      (toolQueryError || tools.powershell.legacy.length || tools.powershell.modern.length)) {
    throw new Error(toolQueryError ?? 'PowerShell was found in PATH or a standard Windows installation location')
  }
}

async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function runSmoke(runtime, args) {
  const stdout = await open(join(results, 'smoke.stdout.log'), 'w')
  try {
    const stderr = await open(join(results, 'smoke.stderr.log'), 'w')
    try {
      return await new Promise((done, fail) => {
        const child = spawn(runtime, args, {
          cwd: packageDirectory, windowsHide: true, stdio: ['ignore', stdout.fd, stderr.fd],
        })
        child.once('error', fail)
        child.once('close', (code, signal) => {
          if (signal) fail(new Error(`Smoke process stopped with signal ${signal}`))
          else done(code)
        })
      })
    } finally {
      await stderr.close()
    }
  } finally {
    await stdout.close()
  }
}

async function collectEvidence() {
  try {
    const downloads = join(workDirectory, 'downloads')
    if ((await statIfPresent(downloads))?.isDirectory()) {
      await cp(downloads, join(results, 'downloads'), { recursive: true, force: true })
    }
  } catch (error) {
    report.error ??= `Could not collect downloads: ${error.message}`
  }
  const source = join(workDirectory, 'evidence.json')
  if (!(await statIfPresent(source))?.isFile()) {
    if (report.smokeExitCode !== null) {
      throw new Error('Smoke process did not write evidence.json; inspect smoke stdout and stderr logs')
    }
    return
  }
  await copyFile(source, join(results, 'evidence.json'))
  const evidence = JSON.parse(await readFile(source, 'utf8'))
  report.evidencePassed = evidence.passed === true
  report.checks = (evidence.checks ?? []).map(check => check.name)
  if (!report.evidencePassed) report.error ??= evidence.error?.message ?? 'Smoke evidence reported failure'
}

await checkSeparateDirectories()
await mkdir(results, { recursive: true })
try {
  await stage('starting')
  await writeEnvironment()
  await stage('locating-package')
  const archives = (await readdir(input, { withFileTypes: true })).filter(entry =>
    entry.isFile() && /^ivoraige-.*-win32-x64\.zip$/i.test(entry.name))
  if (archives.length !== 1) {
    throw new Error(`Expected one distribution ZIP in ${input}; found ${archives.length}`)
  }
  report.packageArchive = archives[0].name
  const archive = join(input, report.packageArchive)
  const smoke = join(input, 'smoke-distribution.mjs')
  const smokeProcess = join(input, 'smoke-package-process.mjs')
  const manifest = coreOnly ? null : join(input, 'components-manifest.json')
  const required = [smoke, smokeProcess]
  if (manifest) required.push(manifest)
  for (const path of required) {
    if (!(await statIfPresent(path))?.isFile()) throw new Error(`Missing ${path}`)
  }
  if (await statIfPresent(packageDirectory)) throw new Error(`Package directory must be fresh: ${packageDirectory}`)
  if (await statIfPresent(workDirectory)) throw new Error(`Work directory must be fresh: ${workDirectory}`)

  await stage('extracting-package')
  await mkdir(packageDirectory)
  // Use the system bsdtar's default path and symlink protections in an empty destination.
  const extraction = spawnSync(join(system32, 'tar.exe'), ['-xf', archive, '-C', packageDirectory], {
    cwd: system32, encoding: 'utf8', windowsHide: true,
  })
  if (extraction.error) throw extraction.error
  if (extraction.status !== 0) throw new Error(`ZIP extraction failed (${extraction.status}): ${extraction.stderr}`)
  const runtimeFolder = join(packageDirectory, 'runtime')
  const runtime = join(runtimeFolder, 'node.exe')
  if (!(await statIfPresent(runtimeFolder))?.isDirectory() || !(await statIfPresent(runtime))?.isFile()) {
    throw new Error(`Bundled runtime is missing: ${runtime}`)
  }
  if (await digest(runtime) !== await digest(process.execPath)) {
    throw new Error('Bundled Node executable differs from the staged acceptance runtime')
  }

  await stage('running-smoke')
  const args = [smoke, packageDirectory, workDirectory]
  if (manifest) {
    args.push(manifest)
    const fixture = join(input, 'fixture.pdf')
    if ((await statIfPresent(fixture))?.isFile()) args.push(fixture)
  }
  ranSmoke = true
  report.smokeExitCode = await runSmoke(runtime, args)
  await stage('collecting-evidence')
} catch (error) {
  report.failedAtStage = report.stage
  report.error = error.message
  await writeFile(join(results, 'failure.txt'), error.stack + '\n')
} finally {
  if (ranSmoke) {
    try {
      await collectEvidence()
    } catch (error) {
      report.error ??= `Could not collect evidence: ${error.message}`
    }
  }
  report.smokeExitCode ??= -1
  if (report.smokeExitCode !== 0) report.failedAtStage ??= 'running-smoke'
  if (report.error) report.failedAtStage ??= 'collecting-evidence'
  report.passed = report.smokeExitCode === 0 && report.evidencePassed === true && !report.error
  report.finishedAt = new Date().toISOString()
  await writeFile(join(results, 'exit-code.txt'), `${report.smokeExitCode}\n`)
  await stage('finished')
}
if (!report.passed) process.exitCode = 1
