// SPDX-License-Identifier: MIT
// Build-host tool only. The two setup programs never need a preinstalled Node.
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { assembleDirectory } from './build-managed-update.mjs'
import { authenticatedPayload, digestFile } from './release-signing.mjs'
import { settingsNotices, windowsPackages } from './settings-notices.mjs'
import webview from './windows-webview2.json' with { type: 'json' }
import { validateManifest } from '../src/install-plan.mjs'

const root = resolve(import.meta.dirname, '..')
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const native = ['ivoraige.exe', 'ivoraige-cli.exe', 'ivoraige-maintenance.exe']
const compilerSha256 = 'e0f9f1dc32032650c6629f6dee41eb6d20ba140e4e3c07c25d8a24f9ba781644'
const termsSource = 'https://developer.microsoft.com/microsoft-edge/api/eula/webview2?locale=en-us'
const termsSha256 = 'ce6fa83e57c338256e5cabe9e1eea83076c271b0fdb253408213eeb08859d7b6'

export function evergreenText({ source, evergreenHtml }) {
  if (source !== termsSource || typeof evergreenHtml !== 'string' ||
      createHash('sha256').update(evergreenHtml).digest('hex') !== termsSha256)
    throw new Error('Review the Microsoft Evergreen license and notice before building')
  // Convert only this reviewed snapshot. Keep the destinations of all links.
  const content = evergreenHtml.replace(/<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_, href, label) => label.trim() === href ? href : label.trim() + ' (' + href + ')')
    .replace(/<\/(?:p|li|h3)>|<br>|<hr \/>/gi, '\n\n').replace(/<[^>]*>/g, '')
    .replaceAll('&nbsp;', ' ').split(/\n\s*\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
  return '\uFEFF' + [source, ...content].join('\r\n\r\n') + '\r\n'
}

export function setupUrl(channel, file) {
  const url = new URL(channel)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username || url.password || url.hash || url.search || !url.pathname.endsWith('/current.json') ||
      !/^[A-Za-z0-9._-]+$/.test(file) || file.startsWith('.'))
    throw new Error('Expected an HTTPS current.json endpoint and a component filename')
  return new URL(file, url).href.replaceAll("'", "''")
}

const predicates = { runtime: '', cli: '', pages: '(Web or Desktop)', desktop: 'Desktop', tray: 'Tray' }

// Emit only literal file names and sizes from a verified catalog. The wizard
// downloads by choice. The worker authenticates the received catalog and bytes.
export function wizardInput(manifest, channel, fixedBytes, catalogBytes = 0, termsBytes = 0) {
  const { entries, assets, version, offline = false } = validateManifest(manifest, { offline: manifest.offline === true })
  const mode = offline ? 'offline' : 'online'
  const output = 'ivoraige-' + version + '-windows-x64-' + mode
  const info = {
    ProductVersion: '"' + version + '"', OutputName: '"' + output + '"', Online: +!offline,
    HasDesktop: +entries.desktop, HasWeb: +entries.web, HasTray: +entries.tray, HasWebView2: +!!assets.webview2,
  }
  const config = Object.entries(info).map(([name, value]) => '#define ' + name + ' ' + value).join('\n')
  const files = []
  const embedded = []
  const steps = []
  const pending = (id, file, bytes) => "PendingDownload('" + id + "', '" + file + "', " + bytes + ')'
  const sizes = ['  Installed := ' + fixedBytes + ';',
    '  Download := ' + (offline ? 0 : pending('catalog', 'current.json', catalogBytes)) + ';']
  const extract = name => "StageSetupFile('" + name + "');"
  function embed(file, name = file, compressed = false) {
    embedded.push(file)
    files.push('Source: "' + file + '"; DestName: "' + name + '"; Flags: dontcopy' +
      (compressed ? ' nocompression' : ''))
  }
  function acquire(id, file, when = '') {
    if (offline) embed(file, file, file.endsWith('.tgz'))
    const call = offline ? extract(file) : "FetchSetupFile('" + id + "', '" + setupUrl(channel, file) + "', '" + file + "');"
    steps.push('  ' + when + call)
  }
  embed('setup.json')
  steps.push('  ' + extract('setup.json'))
  for (const file of native) {
    const name = file === native[2] ? 'worker.exe' : file
    embed(file, name)
    steps.push('  ' + extract(name))
  }
  for (const file of [native[2], 'SETUP-NOTICES.txt'])
    files.push('Source: "' + file + '"; DestDir: "{app}\\maintenance"; Flags: ignoreversion')
  steps.push('  if Restoring or LocalChange then Exit;')
  acquire('catalog', offline ? 'offline.json' : 'current.json')
  for (const [id, expression] of Object.entries(predicates)) {
    const item = assets[id]
    if (!item) continue
    const when = expression ? 'if ' + expression + ' then ' : ''
    const bytes = item.files.reduce((sum, member) => sum + member.bytes, 0)
    sizes.push('  ' + when + 'Installed := Installed + ' + bytes + ';')
    const get = !offline && item.files.every(member => member.sha256)
      ? when + "if not ReuseComponent('" + id + "') then " : when
    if (!offline) sizes.push('  ' + get + 'Download := Download + ' + pending(id, item.file, item.bytes) + ';')
    acquire(id, item.file, get)
  }
  const dependency = assets.webview2
  if (dependency) {
    const { source, ...pin } = webview[dependency.kind]
    if (!isDeepStrictEqual({ ...pin, kind: dependency.kind }, dependency))
      throw new Error('Unrecognized WebView2 package')
    sizes.push('  if Desktop then Installed := Installed + ' + termsBytes + ';')
    embed(dependency.file, dependency.file, true)
    embed('WebView2-Terms.txt')
    files.push('Source: "WebView2-Terms.txt"; DestDir: "{app}\\maintenance"; Components: desktop; Flags: ignoreversion')
  }
  const code = [
    'procedure PayloadSize(Web, Desktop, Tray: Boolean; var Download, Installed: Int64);',
    'begin', ...sizes, 'end;', '',
    'procedure ExtractRuntime;', 'begin', dependency ? '  ' + extract(dependency.file) : '', 'end;', '',
    'procedure ExtractPayload(Web, Desktop, Tray, Runtime: Boolean);',
    'begin', ...steps, '  if Desktop and Runtime then ExtractRuntime;', 'end;',
  ].join('\n')
  return { files: files.join('\n'), config, code, output: output + '.exe', embedded }
}

async function inputsForBuild(inputs, version) {
  const setup = await json(join(inputs, 'online/setup.json'))
  if (setup.format !== 2 || setup.product !== 'ivoraige' || setup.version !== version ||
      !isDeepStrictEqual(setup, await json(join(inputs, 'offline/setup.json'))))
    throw new Error('Both installers must use the same bootstrap configuration')
  const key = createPublicKey(setup.channel.publicKey)
  const channel = setup.channel.manifest
  const result = {}
  for (const [mode, source] of [['online', 'channel/current.json'], ['offline', 'offline/offline.json']]) {
    const manifest = authenticatedPayload(await json(join(inputs, source)), key)
    result[mode] = validateManifest(manifest, { version, offline: mode === 'offline' })
  }
  const program = ({ assets: { webview2, ...assets }, entries }) => ({ entries, assets })
  if (!isDeepStrictEqual(program(result.online), program(result.offline)))
    throw new Error('Online and offline application components differ')
  return { channel, ...result }
}

export async function buildInstallers({ inputs, output, compiler, bin, webview2, version }) {
  version ??= (await json(join(root, 'package.json'))).version
  if (process.platform !== 'win32' || (await digestFile(compiler)).sha256 !== compilerSha256)
    throw new Error('Use the reviewed Inno Setup 7.1.1 x64 compiler on Windows')
  const compile = (cwd, ...args) => execFileSync(compiler, ['--no-ide-signtools', ...args],
    { cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 ** 2 })
  if (compile(root, '--version').trim() !== '7.1.1') throw new Error('Unexpected ISCC version')
  const plan = await inputsForBuild(inputs, version)
  const terms = plan.offline.assets.webview2 && evergreenText(await json(join(webview2, 'evergreen-terms-en-us.json')))
  const notices = settingsNotices(windowsPackages('maintenance'), 'maintenance') +
    '\n' + await readFile(join(dirname(compiler), 'license.txt'), 'utf8')
  return assembleDirectory(output, async destination => {
    const script = await mkdtemp(join(destination, 'compile-'))
    try {
      const put = (name, text) => writeFile(join(script, name), text, { flag: 'wx' })
      for (const name of ['setup.iss', 'maintenance.iss', 'integration.iss'])
        await copyFile(join(root, 'installer/windows', name), join(script, name))
      for (const name of ['icon.ico', 'icon.png'])
        await copyFile(join(root, 'desktop/icons', name), join(script, name))
      await mkdir(join(script, 'output'))
      await put('SETUP-NOTICES.txt', notices)
      if (terms) await put('WebView2-Terms.txt', terms)
      let fixed = Buffer.byteLength(notices)
      for (const file of native) {
        const path = join(bin, file)
        fixed += (await stat(path)).size * (file === native[1] ? 2 : 1)
        await copyFile(path, join(script, file))
      }
      const outputs = {}
      // Compile a matching management entry from the authenticated online
      // plan. Both installers can register it without retaining the offline
      // package or copying an untrusted executable from the download folder.
      for (const variant of ['manager', 'online', 'offline']) {
        const manager = variant === 'manager'
        const mode = manager ? 'online' : variant
        const catalogBytes = (await stat(join(inputs, 'channel/current.json'))).size
        const task = wizardInput(plan[mode], plan.channel, fixed, catalogBytes, terms ? Buffer.byteLength(terms) : 0)
        task.config += '\n#define Manager ' + Number(manager)
        if (!manager)
          task.files += '\nSource: "ivoraige-setup.exe"; DestDir: "{app}\\maintenance"; Flags: ignoreversion nocompression'
        for (const file of task.embedded) {
          if (!native.includes(file) && file !== 'WebView2-Terms.txt')
            await copyFile(join(inputs, mode, file), join(script, file))
        }
        for (const [name, body] of [['package.iss', task.config], ['payload.iss', task.code], ['files.iss', task.files]])
          await writeFile(join(script, name), '\uFEFF' + body + '\n')
        const messages = compile(script, '--quiet', '--messages-jsonl', 'setup.iss')
        if (messages.trim()) console.log(messages.trim())
        if (manager) {
          const path = join(script, 'ivoraige-setup.exe')
          await rename(join(script, 'output', task.output), path)
          fixed += (await stat(path)).size
          continue
        }
        await rename(join(script, 'output', task.output), join(destination, task.output))
        outputs[mode] = task.output
      }
      return outputs
    } finally {
      await rm(script, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const keys = ['inputs', 'output', 'compiler', 'bin', 'webview2']
  const { values } = parseArgs({ options: Object.fromEntries(keys.map(name => [name, { type: 'string' }])) })
  if (!keys.slice(0, 4).every(key => values[key])) throw new Error('Specify --inputs --output --compiler --bin')
  const options = Object.fromEntries(Object.entries(values).map(([key, path]) => [key, resolve(path)]))
  const { version } = await json(join(root, 'package.json'))
  options.webview2 ??= join(root, 'evaluation/runs/webview2-' + version)
  console.log(await buildInstallers(options))
}
