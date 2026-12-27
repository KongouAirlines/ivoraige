// Isolated format 1 reproduction. Official release builds use build-setup.mjs.
import { createHash, sign } from 'node:crypto'
import { copyFile, link, mkdir, writeFile, readFile, mkdtemp, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { buildManagedUpdate } from './build-managed-update-format1.mjs'
import { parseSetupArgs, setupSigning, verifyMedia } from './release-signing.mjs'

const root = resolve(import.meta.dirname, '..')
const runs = join(root, 'evaluation/runs')
const { version } = JSON.parse(await readFile(join(root, 'package.json')))
const stage = join(runs, 'distribution-' + version, 'windows-x64')
const app = join(stage, 'app')
const options = parseSetupArgs(process.argv.slice(2))
const desktop = options.desktop
const { publicKey, privateKey, channel } = await setupSigning(options)
const destination = await mkdtemp(join(runs, 'setup-kit-'))
const bundle = join(destination, 'media')
const tools = join(destination, 'tools')
const bootstrap = await mkdtemp(join(runs, 'setup-runtime-'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
// A developer machine usually has the VC redistributable installed. Check
// both entry points before declaring this standalone kit ready for testing.
function checkLauncherImports(directory) {
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? process.env.ProgramFiles,
    'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const options = { encoding: 'utf8', windowsHide: true }
  const dumpbin = execFileSync(vswhere, ['-latest', '-products', '*', '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-find', 'VC\\Tools\\MSVC\\*\\bin\\Hostx64\\x64\\dumpbin.exe',
    '-utf8'], options).trim().split(/\r?\n/)[0]
  if (!dumpbin) throw new Error('MSVC x64 dumpbin is required to check launcher dependencies')
  for (const file of ['ivoraige-setup.exe', 'ivoraige-cli.exe']) {
    const imports = execFileSync(dumpbin, ['/dependents', join(directory, file)], options)
    const runtime = imports.match(/^\s*((?:VCRUNTIME|MSVCP|CONCRT)\d+[\w_]*\.dll)\s*$/im)
    if (runtime) throw new Error(`${file} requires an external VC runtime: ${runtime[1]}`)
  }
}

const copy = async (from, to) => {
  await mkdir(dirname(to), { recursive: true })
  await copyFile(from, to)
}
try {
  for (const name of ['node.exe', 'NODE-LICENSE.txt']) await copy(join(stage, 'runtime', name), join(bootstrap, name))
  await copy(join(root, 'dist/tray/ivoraige-tray.exe'), join(bootstrap, 'ivoraige-tray.exe'))
  const variants = desktop ? ['core', 'web', 'desktop'] : ['core', 'web']
  const manifest = await buildManagedUpdate({ app, output: bundle, variants, privateKey, bootstrap,
    desktop, mineru: options.mineru, expires: Date.now() + 3600000 })
  // Optional test-only sibling media, signed with the same ephemeral key.
  // Keep these separate from the actual kit and never persist the private key.
  if (options.alternate) {
    // Vary the signed inventory as well as the files. Removing a declared
    // desktop archive alone would exercise damaged media, not a Web kit.
    for (const variant of ['core', 'web']) {
      const media = join(destination, 'fixtures', variant)
      await mkdir(media, { recursive: true })
      const assets = { ...manifest.assets }
      delete assets.desktop
      delete assets.mineru
      if (variant === 'core') delete assets.web
      for (const { file } of Object.values(assets)) {
        const source = join(bundle, file), target = join(media, file)
        await link(source, target).catch(() => copy(source, target))
      }
      const payload = Buffer.from(JSON.stringify({ ...manifest, expires: undefined, offline: true, assets }))
      await writeFile(join(media, 'offline.json'), JSON.stringify({
        payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64'),
      }))
    }
    for (const [name, runtime] of [['alternate', await readFile(options.alternate)], ['broken', Buffer.from('invalid runtime')]]) {
      const media = join(destination, 'fixtures', name)
      await mkdir(media, { recursive: true })
      const assets = structuredClone(manifest.assets)
      assets['node.exe'].bytes = runtime.length
      assets['node.exe'].sha256 = hash(runtime)
      for (const item of Object.values(assets)) {
        if (item.file === 'node.exe') await writeFile(join(media, item.file), runtime)
        else await copy(join(bundle, item.file), join(media, item.file))
      }
      const payload = Buffer.from(JSON.stringify({ ...manifest, offline: true, assets }))
      await writeFile(join(media, 'offline.json'), JSON.stringify({
        payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64'),
      }))
    }
  }
  await build({ entryPoints: [join(root, 'scripts/setup-controller.mjs')], platform: 'node',
    format: 'esm', bundle: true, target: 'node26', outfile: join(tools, 'src/controller.mjs'),
    external: ['../dist/dsh.mjs', '../scripts/tray.mjs'],
    banner: { js: 'import {createRequire as __req} from "node:module"; const require = __req(import.meta.url);' } })
  const target = process.env.CARGO_TARGET_DIR ?? join(root, 'installer/target')
  const cargoEnv = { ...process.env }
  for (const name of ['IVORAIGE_RELEASE_KEY_FILE', 'IVORAIGE_RELEASE_PUBLIC_KEY_FILE']) delete cargoEnv[name]
  const buildBin = name => ['build', '--locked', '--release', '--manifest-path', join(root, 'installer/Cargo.toml'), '--bin', name]
  execFileSync('cargo', buildBin('ivoraige-preview-cli'), { stdio: 'inherit', windowsHide: true, env: cargoEnv })
  const cli = 'ivoraige-cli.exe'
  await copy(join(target, 'release', 'ivoraige-preview-cli.exe'), join(destination, cli))
  const files = { [cli]: hash(await readFile(join(destination, cli))) }
  for (const name of ['src/controller.mjs', 'dist/dsh.mjs', 'dist/host/win32-x64/ivoraige.node',
    'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt', 'LICENSE', 'COPYING', 'COPYING.LESSER']) {
    const file = join(tools, name)
    if (name !== 'src/controller.mjs') await copy(join(app, name), file)
    files['tools/' + name] = hash(await readFile(file))
  }
  for (const name of ['node.exe', 'NODE-LICENSE.txt']) {
    await link(join(bundle, name), join(tools, name)).catch(() => copy(join(bootstrap, name), join(tools, name)))
    files['tools/' + name] = manifest.assets[name].sha256
  }
  const config = JSON.stringify({ version, files, channel: { manifest: channel,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }) } })
  await writeFile(join(destination, 'setup.json'), config)
  console.log('Kit:', destination)
  execFileSync('cargo', buildBin('ivoraige-setup'),
    { stdio: 'inherit', windowsHide: true, env: { ...cargoEnv, IVORAIGE_SETUP_SHA: hash(config) } })
  await copy(join(target, 'release/ivoraige-setup.exe'), join(destination, 'ivoraige-setup.exe'))
  checkLauncherImports(destination)
  await verifyMedia(bundle, publicKey, { version, platform: process.platform, arch: process.arch, desktop: Boolean(desktop), mineru: options.mineru })
  console.log('Ready:', destination)
} finally { await rm(bootstrap, { recursive: true, force: true }) }
