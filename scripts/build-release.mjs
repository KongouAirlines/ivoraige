// SPDX-License-Identifier: MIT
// Assemble a candidate locally. Publication is a separate operation.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { buildSetup } from './build-setup.mjs'
import { buildInstallers } from './build-windows-installer.mjs'
import { releaseInfo } from './release-docs.mjs'
import { productionChannel, setupSigning } from './release-signing.mjs'
import { clearReleaseWeb } from './release-web-output.mjs'
import { writeSetupRelease } from './setup-archives.mjs'
import { verifySetupKit } from './verify-setup-kit.mjs'
import { releaseIdentity } from './windows-release-channel.mjs'
import { packPluginAdapter } from './build-plugin-delivery.mjs'

const root = resolve(import.meta.dirname, '..')
const json = async path => JSON.parse(await readFile(path, 'utf8'))

function checkLauncherImports(directory) {
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? process.env.ProgramFiles,
    'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const options = { encoding: 'utf8', windowsHide: true }
  const dumpbin = execFileSync(vswhere, ['-latest', '-products', '*', '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-find', 'VC\\Tools\\MSVC\\*\\bin\\Hostx64\\x64\\dumpbin.exe',
    '-utf8'], options).trim().split(/\r?\n/)[0]
  if (!dumpbin) throw new Error('MSVC x64 dumpbin is required to check launcher dependencies')
  for (const file of ['ivoraige.exe', 'ivoraige-cli.exe', 'ivoraige-maintenance.exe']) {
    const imports = execFileSync(dumpbin, ['/dependents', join(directory, file)], options)
    const runtime = imports.match(/^\s*((?:VCRUNTIME|MSVCP|CONCRT)\d+[\w_]*\.dll)\s*$/im)
    if (runtime) throw new Error(`${file} requires an external VC runtime: ${runtime[1]}`)
  }
}

// The two EXEs, immutable channel and signed evidence leave staging together.
// In-memory tests supply a fresh pair and use the same packaging path.
export async function buildWindowsRelease({ stage, output, source, signing, production,
  web = true, desktop, tray, webview2, bin, compiler }) {
  const { version } = source
  releaseIdentity(source, signing.channel, signing.publicKey, production)
  if (production) {
    const portable = await json(join(dirname(stage), 'build-evidence.json'))
    const pages = await json(join(stage, 'app/dist/web/release-info.json'))
    if (![portable.source, pages, await releaseInfo(root)].every(info => isDeepStrictEqual(info, source)))
      throw new Error('Rebuild all components from the selected clean source commit')
  }
  checkLauncherImports(bin)
  const work = await mkdtemp(join(dirname(output), '.candidate-'))
  try {
    const inputs = join(work, 'inputs'), exe = join(work, 'exe'), ready = join(work, 'ready')
    const expires = Date.now() + (production ? 30 * 86400000 : 86400000)
    await buildSetup({ stage, output: inputs, version, web, desktop, tray, webview2, signing, expires })
    await buildInstallers({ inputs, output: exe, compiler, bin, webview2, version })
    const evidence = await writeSetupRelease({ inputs, exe, output: ready, source, signing, production })
    await verifySetupKit(ready, signing.publicKey, source, { production })
    await rename(ready, output)
    return evidence
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 })
  }
}

// This is a GitHub Release attachment, never a Windows installer/channel member.
export async function buildAdapterAttachment(root, output) {
  const catalog = JSON.parse(await readFile(join(root, 'src/bundles/catalog.generated.json'), 'utf8'))
  const adapter = catalog.find(item => item.id === 'mineru')?.recipe?.adapter
  if (!adapter) return null
  await mkdir(output)
  const actual = await packPluginAdapter({ id: 'mineru', output })
  if (actual.name !== adapter.name || actual.size !== adapter.size || actual.sha256 !== adapter.sha256)
    throw new Error('MinerU Release attachment differs from the application catalog')
  return actual
}

export function releaseArguments(args) {
  const { values } = parseArgs({ args, options: {
    channel: { type: 'string' }, compiler: { type: 'string' }, webview2: { type: 'string' },
    registry: { type: 'boolean' }, 'test-port': { type: 'string' }, desktop: { type: 'boolean' },
    'no-web': { type: 'boolean' }, 'no-desktop': { type: 'boolean' }, 'no-tray': { type: 'boolean' },
    'no-webview2': { type: 'boolean' }, 'plugin-manifest': { type: 'string' },
  } })
  const port = values['test-port'], production = port === undefined
  if (!values.compiler || (values.desktop && values['no-desktop']) ||
      (values.webview2 && (values['no-webview2'] || values['no-desktop'])) ||
      (!production && (values.channel || !/^[1-9]\d{0,4}$/.test(port) || +port > 65535)))
    throw new Error('Specify --compiler ISCC and either --channel HTTPS_URL or --test-port PORT. Check optional components.')
  if (production) {
    const url = new URL(productionChannel(values.channel))
    if (url.search || !url.pathname.endsWith('/current.json')) throw new Error('Use a direct URL ending in /current.json')
  }
  return { values, port, production }
}

async function main() {
  const { values, port, production } = releaseArguments(process.argv.slice(2))
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Assemble the full release candidate on Windows x64')
  const nodeVersion = (await readFile(join(root, '.node-version'), 'utf8')).trim()
  if (process.versions.node !== nodeVersion)
    throw new Error('Use the official Node.js ' + nodeVersion + ' x64 runtime for release builds')
  const source = await releaseInfo(root)
  if (production && source.sourceTree !== 'clean') throw new Error('Release candidate requires a clean checkout')
  const signing = await setupSigning({ production, channel: values.channel })
  if (!production) signing.channel = 'http://127.0.0.1:' + port + '/current.json'
  releaseIdentity(source, signing.channel, signing.publicKey, production)
  // Neither compiler, npm, nor an installer inherits the signing configuration.
  for (const name of ['IVORAIGE_RELEASE_KEY_FILE', 'IVORAIGE_RELEASE_PUBLIC_KEY_FILE']) delete process.env[name]
  const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const run = (program, args, env = {}) => execFileSync(program, args, {
    cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, ...env },
  })
  const script = (name, ...args) => run(process.execPath, [join(root, 'scripts', name), ...args], { npm_execpath: npmCli })
  const runs = join(root, 'evaluation/runs')
  await mkdir(runs, { recursive: true })
  const build = await mkdtemp(join(runs, (production ? 'release-' : 'rehearsal-') + source.version + '-'))
  await clearReleaseWeb(root)
  script('setup-dsh.mjs')
  script('build-windows-host.mjs')
  script('build.mjs')
  script('build-web.mjs')
  const manifest = values['plugin-manifest']
  script('build-distribution.mjs', ...(manifest === undefined ? [] : ['--plugin-manifest', resolve(manifest)]))
  const npmOutput = join(build, 'npm')
  await mkdir(npmOutput)
  script('pack-npm.mjs', npmOutput, ...(values.registry ? ['--registry'] : []))

  const compile = (project, ...options) => {
    const target = resolve(process.env.CARGO_TARGET_DIR ?? join(root, project, 'target'))
    run('cargo', ['build', '--locked', '--release', '--manifest-path', join(root, project, 'Cargo.toml'),
      ...options], { CARGO_TARGET_DIR: target })
    return join(target, 'release')
  }
  const bin = compile('installer', '--no-default-features', '--features', 'maintenance',
    '--bin', 'ivoraige', '--bin', 'ivoraige-cli', '--bin', 'ivoraige-maintenance')
  let desktop, tray
  if (!values['no-desktop']) {
    desktop = join(compile('desktop'), 'ivoraige-desktop.exe')
    script('windows-notices.mjs', 'desktop')
  }
  if (!values['no-tray']) {
    script('build-windows-host.mjs', '--tray')
    compile('installer', '--no-default-features', '--features', 'settings', '--bin', 'ivoraige-settings')
    script('windows-notices.mjs', 'settings')
    await copyFile(join(bin, 'ivoraige-settings.exe'), join(root, 'dist/tray/ivoraige-settings.exe'))
    tray = join(root, 'dist/tray/ivoraige-tray.exe')
  }
  const distribution = join(runs, 'distribution-' + source.version)
  const output = join(build, 'windows')
  if (!production) await writeFile(join(build, 'test-public.pem'),
    signing.publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' })
  await buildWindowsRelease({ stage: join(distribution, 'windows-x64'), output, source, signing, production,
    web: !values['no-web'], bin, desktop, tray, compiler: resolve(values.compiler),
    webview2: !values['no-webview2'] && resolve(values.webview2 ?? join(runs, 'webview2-' + source.version)) })
  const attachment = await buildAdapterAttachment(root, join(build, 'attachments'))
  console.log('Candidate source:', source.sourceCommit)
  console.log('Npm candidate:', npmOutput)
  console.log('Portable candidate:', distribution)
  console.log(production ? 'Windows candidate:' : 'Windows rehearsal (test key):', output)
  if (attachment) console.log('Independent MinerU Release attachment:', join(build, 'attachments', attachment.name))
}

if (import.meta.main) await main()
