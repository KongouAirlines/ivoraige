// Windows format 2 inputs for the native wizard. Production ZIP tooling calls
// build-setup-format1.mjs explicitly until the release and Pages cutover.
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { assembleDirectory, buildManagedUpdate, signedComponents, stageComponentFiles } from './build-managed-update.mjs'
import { setupSigning } from './release-signing.mjs'
import { webView2Input } from './windows-webview2.mjs'
import installers from './windows-webview2.json' with { type: 'json' }
import { validateManifest } from '../src/install-plan.mjs'

const root = resolve(import.meta.dirname, '..')

// Verify the bytes in the actual setup input, not a path later reopened for copying.
async function embedWebView2(source, directory, kind) {
  if (!source) throw new Error('Supply the WebView2 installer directory or explicitly omit this dependency')
  const file = installers[kind].file
  const path = join(source, file)
  if (!(await lstat(path)).isFile()) throw new Error('Expected a WebView2 installer file')
  await copyFile(path, join(directory, file))
  return (await webView2Input(directory, kind)).asset
}

export async function buildSetup({ stage, output, version, web = true, desktop, tray, webview2,
  signing, expires = Date.now() + 3600000 }, expectedNode) {
  const { publicKey, privateKey, channel } = signing
  const bootstrap = JSON.stringify({ format: 2, product: 'ivoraige', version, channel: {
    manifest: channel, publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  } })
  return assembleDirectory(output, async work => {
    const site = join(work, 'channel'), online = join(work, 'online'), offline = join(work, 'offline')
    await mkdir(online)
    const bundleDependency = desktop && webview2 !== false
    const bootstrapper = bundleDependency ? await embedWebView2(webview2, online, 'bootstrapper') : undefined
    const manifest = await buildManagedUpdate({
      app: join(stage, 'app'), runtime: join(stage, 'runtime'), output: site,
      version, web, desktop, tray, bootstrapper, expires, privateKey,
    }, expectedNode)
    // Materialize all program components from exactly the signed site bytes.
    // The Microsoft dependency is embedded separately in each setup EXE.
    const envelope = JSON.parse(await readFile(join(site, 'current.json'), 'utf8'))
    await stageComponentFiles({ envelope, publicKey, version, selection: manifest.entries,
      webview2Installed: true, output: offline, open: file => createReadStream(join(site, file)) })
    const assets = { ...manifest.assets }
    if (bundleDependency) assets.webview2 = await embedWebView2(webview2, offline, 'standalone')
    const local = { ...manifest, assets, offline: true }
    delete local.expires
    validateManifest(local, { offline: true, version })
    await writeFile(join(offline, 'offline.json'), JSON.stringify(signedComponents(local, privateKey)), { flag: 'wx' })
    for (const directory of [online, offline])
      await writeFile(join(directory, 'setup.json'), bootstrap, { flag: 'wx' })
    return { online: manifest, offline: local }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const runs = join(root, 'evaluation/runs')
  const { values } = parseArgs({ options: {
    output: { type: 'string' }, stage: { type: 'string' }, 'test-port': { type: 'string' },
    desktop: { type: 'string' }, tray: { type: 'string' }, webview2: { type: 'string' },
    'no-tray': { type: 'boolean' }, 'no-web': { type: 'boolean' },
    'no-desktop': { type: 'boolean' }, 'no-webview2': { type: 'boolean' },
  } })
  if (!values.output) throw new Error('Specify --output NEW_DIRECTORY')
  for (const id of ['desktop', 'tray', 'webview2']) {
    if (values[id] && values['no-' + id]) throw new Error('Conflicting options for ' + id)
  }
  if (values['no-desktop'] && values.webview2) throw new Error('WebView2 requires desktop')
  const signing = await setupSigning({ production: false })
  const port = values['test-port']
  if (port !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(port) || +port > 65535) throw new Error('Invalid loopback test port')
    signing.channel = 'http://127.0.0.1:' + port + '/current.json'
  }
  await buildSetup({
    stage: resolve(values.stage ?? join(runs, 'distribution-' + version, 'windows-x64')),
    output: resolve(values.output), version, web: !values['no-web'],
    desktop: !values['no-desktop'] && resolve(values.desktop ?? join(root, 'desktop/target/release/ivoraige-desktop.exe')),
    tray: !values['no-tray'] && resolve(values.tray ?? join(root, 'dist/tray/ivoraige-tray.exe')),
    webview2: !values['no-webview2'] && resolve(values.webview2 ?? join(runs, 'webview2-' + version)),
    signing,
  })
  console.log('Windows component inputs (ephemeral signing):', resolve(values.output))
}
