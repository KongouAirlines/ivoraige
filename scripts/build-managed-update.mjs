// Assemble the same Windows program files for an offline kit and the update site.
// Only the build uses Node. No installer process needs it to choose or fetch files.
import { createHash, hash, sign } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix, relative, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as tar from 'tar'
import { windowsComponentFiles } from '../src/host-artifacts.mjs'
import { planInstallation, validateManifest } from '../src/install-plan.mjs'
import { guideFiles, rootNames } from './release-docs.mjs'
import { webAssetFiles } from './release-web-output.mjs'
import { authenticatedPayload } from './release-signing.mjs'
import { nodeSha256Required } from './windows-node.mjs'
import { readPluginToolFiles } from './portable-plugins.mjs'

const root = resolve(import.meta.dirname, '..')
const required = windowsComponentFiles()
const json = async path => JSON.parse(await readFile(path, 'utf8'))

// Never expose a partial catalog, or merge its members into an older build.
export async function assembleDirectory(output, prepare) {
  const target = resolve(output)
  try {
    await lstat(target)
    throw new Error('The output must be a new directory')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const stage = await mkdtemp(join(dirname(target), '.ivoraige-'))
  try {
    const result = await prepare(stage)
    await rename(stage, target)
    return result
  } catch (error) {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}

async function writePayload(path, stream, expected) {
  const digest = createHash('sha256')
  let bytes = 0
  await pipeline(stream, async function* (input) {
    for await (const chunk of input) {
      bytes += chunk.length
      if (bytes > (expected?.bytes ?? 512 * 1024 ** 2)) throw new Error('Component length exceeds limit')
      digest.update(chunk)
      yield chunk
    }
  }, createWriteStream(path, { flags: 'wx' }))
  const sha256 = digest.digest('hex')
  if (expected && (expected.bytes !== bytes || expected.sha256 !== sha256))
    throw new Error('Component length or digest mismatch: ' + expected.file)
  return { bytes, sha256 }
}

export function signedComponents(manifest, privateKey) {
  if (privateKey?.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519')
    throw new Error('Expected Ed25519 signing key')
  const bytes = Buffer.from(JSON.stringify(manifest))
  return { payload: bytes.toString('base64'), signature: sign(null, bytes, privateKey).toString('base64') }
}

// A fresh copy of selected bytes for build verification. "open" supplies a stream
// from the approved site, bundled dependency or local input. Nothing is executed.
export async function stageComponentFiles({ envelope, publicKey, version, offline = false, selection,
  webview2Installed, output, open }) {
  const manifest = authenticatedPayload(envelope, publicKey)
  if (manifest.format !== 2 || manifest.version !== version || (manifest.offline === true) !== offline)
    throw new Error('Unexpected component version or purpose')
  const plan = planInstallation({ manifest, selection, webview2Installed })
  return assembleDirectory(output, async stage => {
    for (const id of plan.components) {
      const asset = manifest.assets[id]
      await writePayload(join(stage, asset.file), await open(asset.file, id), asset)
    }
    return plan
  })
}

// Hash the exact bytes tar writes, without reopening a source or buffering a large runtime.
async function* hashBody(body, member) {
  const digest = createHash('sha256')
  for await (const chunk of body) {
    digest.update(chunk)
    yield chunk
  }
  member.sha256 = digest.digest('hex')
}

async function pack(directory, version, id, cwd, prefix, sources) {
  const file = 'ivoraige-' + version + '-win32-x64-' + id + '.tgz'
  const files = []
  // tar may invoke these callbacks from asynchronous filesystem operations.
  // Return an error through this promise so the outer build can remove its stage.
  let invalid
  const stream = tar.c({
    cwd, gzip: true, portable: true, noMtime: true, strict: true, prefix,
    filter(name, stat) {
      if (name.split(/[\\/]/).some(part => ['.bin', '.git', '__pycache__'].includes(part))) return false
      if (!stat.isDirectory() && !stat.isFile()) {
        invalid = 'Expected regular component input: ' + name
        return false
      }
      return true
    },
    onWriteEntry(entry) {
      if (entry.type === 'Directory') return
      if (entry.type !== 'File') {
        invalid = 'Unexpected archive entry: ' + entry.path
        return
      }
      const member = { path: prefix + '/' + entry.path.replaceAll('\\', '/'), bytes: entry.size }
      files.push(member)
      if (!entry.size || entry.body instanceof Uint8Array) member.sha256 = hash('sha256', entry.body ?? '')
      else entry.body = hashBody(entry.body, member)
    },
  }, sources)
  const digest = await writePayload(join(directory, file), stream)
  if (invalid) throw new Error(invalid)
  return { file, ...digest, files }
}

// Compare the actual archive with the checkout, including lazy imports. Checking
// the presence of cli.mjs alone misses a partially copied source tree.
async function checkModules(files) {
  const modules = await readdir(join(root, 'src'), { recursive: true, withFileTypes: true })
  const expected = new Set(modules.filter(entry => entry.isFile()).map(entry =>
    'app/' + relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/')))
  const tool = await readPluginToolFiles()
  for (const { path, bytes, sha256 } of files) {
    if (/(?:^|\/)node_modules\/pnpm(?:\/|$)/i.test(path)) {
      const name = path.slice(4)
      const source = tool.get(name)
      if (!source || source.length !== bytes || hash('sha256', source) !== sha256)
        throw new Error('Unexpected private pnpm file: ' + path)
      tool.delete(name)
    }
    if (!path.startsWith('app/src/')) continue
    if (!expected.delete(path) || !bytes) throw new Error('Unexpected or empty application module: ' + path)
  }
  if (expected.size) throw new Error('Missing application module: ' + expected.values().next().value)
  if (tool.size) throw new Error('Missing private pnpm file: ' + tool.keys().next().value)
}

export function buildManagedUpdate(options, expectedNode = nodeSha256Required) {
  return assembleDirectory(options.output, output => writeUpdate({ ...options, output }, expectedNode))
}

async function writeUpdate({ app, runtime, version, output, web, desktop, tray,
  bootstrapper, privateKey, expires }, expectedNode) {
  const pkg = await json(join(app, 'package.json'))
  const lock = await json(join(app, 'package-lock.json'))
  if (pkg.name !== 'ivoraige' || pkg.version !== version || lock.name !== pkg.name ||
      lock.version !== version || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version))
    throw new Error('Application identity does not match the requested release')
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    const key = 'node_modules/' + name
    const pinned = lock.packages?.[key]?.version
    if (!/^(@[a-z0-9._-]+\/)?[a-z0-9_-][a-z0-9._-]*$/i.test(name) || !pinned ||
        (await json(join(app, key, 'package.json'))).version !== pinned)
      throw new Error('Missing or incompatible runtime dependency: ' + name)
  }
  const entries = { web, desktop: Boolean(desktop), tray: Boolean(tray) }
  const assets = {}
  const manifest = { product: 'ivoraige', format: 2, version, platform: 'win32', arch: 'x64',
    entries, assets, expires }
  const archive = (id, directory, prefix, names) => pack(output, version, id, directory, prefix, names)
  assets.runtime = await archive('runtime', runtime, 'runtime', required.runtime.map(path => basename(path)))
  if (assets.runtime.files.find(member => member.path === 'runtime/node.exe')?.sha256 !== expectedNode)
    throw new Error('Incorrect Windows x64 Node.js runtime')
  const cli = required.cli.filter(name => !name.startsWith('app/src/')).map(name => name.slice(4))
  assets.cli = await archive('cli', app, 'app', [...cli, 'src', 'node_modules',
    ...rootNames, ...guideFiles.map(guide => guide.source), 'docs/assets/0.1.0/workbench.jpg'])
  await checkModules(assets.cli.files)
  if (web || desktop) {
    const page = await json(join(app, 'dist/web/release-info.json'))
    if (page.version !== version) throw new Error('Web pages belong to a different release')
    const pages = [...required.pages.map(path => basename(path)), 'release-info.json', 'THIRD_PARTY_LICENSES.txt',
      ...guideFiles.map(guide => guide.html), ...(await webAssetFiles(root)).map(name => 'assets/' + name)]
    assets.pages = await archive('pages', join(app, 'dist/web'), 'app/dist/web', pages)
  }
  for (const [id, path] of Object.entries({ desktop, tray })) {
    if (!path) continue
    const names = required[id].map(member => basename(member))
    if (basename(path) !== names[0]) throw new Error('Unexpected ' + id + ' filename')
    const prefix = posix.dirname(required[id][0])
    if (id === 'desktop') {
      assets.desktop = await archive(id, dirname(path), prefix, names)
      continue
    }
    // Use our pinned Slint license even when the binaries come from another build directory.
    const stage = await mkdtemp(join(output, '.tray-'))
    for (const name of names) {
      const input = name.startsWith('LicenseRef-') ? join(root, 'installer', name) : join(dirname(path), name)
      if (!(await lstat(input)).isFile()) throw new Error('Expected regular tray input: ' + name)
      await copyFile(input, join(stage, name))
    }
    assets.tray = await archive(id, stage, prefix, names)
    await rm(stage, { recursive: true, maxRetries: 3 })
  }
  if (bootstrapper) assets.webview2 = bootstrapper
  validateManifest(manifest, { version })
  await writeFile(join(output, 'current.json'), JSON.stringify(signedComponents(manifest, privateKey)), { flag: 'wx' })
  return manifest
}
