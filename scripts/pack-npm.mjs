import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { copyUserDocs, guideFiles, licenseNames, releaseInfo, rootNames, validatePackagedLinks } from './release-docs.mjs'
import { hostNativeFiles, isShellBuildArtifact, shellLauncherFiles } from '../src/host-artifacts.mjs'

export async function stageNpmPackage(root, stage, { registry = false } = {}) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  // Only explicit registry candidates remove the source checkout's private flag.
  // Staging never contacts or publishes to the registry.
  if (registry) {
    if ((await releaseInfo(root)).sourceTree !== 'clean') throw new Error('Registry candidate requires a clean source checkout')
    delete manifest.private
  }
  const launchers = new Set(shellLauncherFiles())
  for (const file of launchers) {
    if (!manifest.files.includes(file)) throw new Error('The npm package allowlist omits ' + file)
  }
  for (const file of manifest.files) {
    if (isShellBuildArtifact(file) || (/^(?:scripts|tray)(?:\/|$)/i.test(file) && !launchers.has(file)))
      throw new Error('The npm package allowlist includes an unexpected shell file: ' + file)
  }
  // Windows builds carry the exact native binding. Unix builds deliberately
  // produce a POSIX-only package, never a broken Windows installation.
  const excluded = hostNativeFiles().length ? [] : hostNativeFiles({ platform: 'win32', arch: 'x64' })
  if (excluded.some(file => manifest.files.includes(file))) {
    manifest.os = ['darwin', 'linux']
    manifest.files = manifest.files.filter(file => !excluded.includes(file))
  }
  await mkdir(stage, { recursive: true })
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  const generatedDocs = new Set([...rootNames, ...licenseNames, ...guideFiles.map(file => file.source), 'docs/assets/0.1.0/workbench.jpg'])
  for (const file of generatedDocs) {
    if (!manifest.files.includes(file)) throw new Error('The npm package allowlist omits ' + file)
  }
  for (const file of manifest.files) {
    if (generatedDocs.has(file)) continue
    const source = join(root, file)
    const destination = join(stage, file)
    await mkdir(resolve(destination, '..'), { recursive: true })
    if (launchers.has(file)) await copyFile(source, destination)
    else if (file === 'plugins/mineru/') {
      // Package only the reviewed bridge, never local Python bytecode or scratch assets.
      await mkdir(destination, { recursive: true })
      for (const name of ['index.mjs', 'pdf_content.py', 'pdf_pages.py', 'pdf_recovery.py', 'pdf_render.py', 'pdf_tagged.py', 'runner.py', 'package.json'])
        await copyFile(join(source, name), join(destination, name))
    } else await cp(source, destination, { recursive: true })
  }
  // npm fixes CRLF shebangs on installation. Stage a portable first line so
  // both the archive and the installed executables have exactly the same bytes.
  for (const entry of Object.values(manifest.bin ?? {})) {
    if (!/^\.\/src\/[a-z0-9-]+\.mjs$/.test(entry)) throw new Error('Unexpected npm command path: ' + entry)
    const path = join(stage, entry)
    const bytes = await readFile(path)
    const end = bytes.indexOf(10)
    if (end < 0 || !bytes.subarray(0, 2).equals(Buffer.from('#!'))) throw new Error('Missing npm shebang: ' + entry)
    if (bytes[end - 1] === 13) await writeFile(path, Buffer.concat([bytes.subarray(0, end - 1), bytes.subarray(end)]))
  }
  await copyUserDocs(root, stage)
  await validatePackagedLinks(stage)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const root = resolve(import.meta.dirname, '..')
  const args = process.argv.slice(2)
  const registry = args.includes('--registry')
  const output = args.filter(value => value !== '--registry')
  if (args.filter(value => value === '--registry').length > 1 || output.length > 1 || output.some(value => value.startsWith('--')))
    throw new Error('Usage: npm run pack:npm -- [OUTPUT] [--registry]')
  const destination = resolve(output[0] ?? root)
  await mkdir(destination, { recursive: true })
  const temp = await mkdtemp(join(tmpdir(), 'ivoraige-npm-stage-'))
  try {
    const stage = join(temp, 'package')
    await stageNpmPackage(root, stage, { registry })
    const npmCli = process.env.npm_execpath
    if (!npmCli) throw new Error('Run with npm run pack:npm')
    const result = spawnSync(process.execPath, [npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', destination],
      { cwd: stage, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`npm pack failed: ${result.stderr}`)
    const parsed = JSON.parse(result.stdout)
    const packages = Array.isArray(parsed) ? parsed : Object.values(parsed)
    if (packages.length !== 1) throw new Error('Expected one npm package')
    const pkg = packages[0]
    const bytes = await readFile(join(destination, pkg.filename))
    const evidence = { format: 'npm-tarball', version: pkg.version, source: await releaseInfo(root),
      output: pkg.filename, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      files: pkg.entryCount, ...(registry ? { registry: true } : {}) }
    const evidencePath = join(destination, pkg.filename.replace(/\.tgz$/, '.build-evidence.json'))
    await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + '\n')
    console.log(JSON.stringify({ ...evidence, evidencePath }, null, 2))
  } finally { await rm(temp, { recursive: true, force: true }) }
}
