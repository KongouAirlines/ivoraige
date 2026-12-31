import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash, createPublicKey } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join, posix, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { list as listTar } from 'tar'
import { guideFiles, guideHtml, licenseNames, portableLinks, releaseInfo, rootNames } from './release-docs.mjs'
import { verifySetupKit } from './verify-setup-kit.mjs'
import { stageNpmPackage } from './pack-npm.mjs'
import { clearReleaseWeb } from './release-web-output.mjs'
import { readPluginToolFiles } from './portable-plugins.mjs'
import { portableLauncher } from './portable-launcher.mjs'
import { applicationEntryFiles, hostNativeFiles, isShellBuildArtifact, shellLauncherFiles } from '../src/host-artifacts.mjs'
import { packPluginAdapter } from './build-plugin-delivery.mjs'

// Verification follows the archive target even on macOS.
const [nativeHost] = hostNativeFiles({ platform: 'win32', arch: 'x64' })
export async function verifyAdapterAttachment(root, directory) {
  const catalog = JSON.parse(await readFile(join(root, 'src/bundles/catalog.generated.json'), 'utf8'))
  const expected = catalog.find(item => item.id === 'mineru')?.recipe?.adapter
  if (!expected) return null
  const generated = await packPluginAdapter({ id: 'mineru' })
  if (generated.name !== expected.name || generated.size !== expected.size || generated.sha256 !== expected.sha256)
    throw new Error('MinerU catalog adapter differs from release source')
  const path = join(directory, expected.name)
  const file = await stat(path)
  if (!file.isFile() || file.size !== expected.size ||
      createHash('sha256').update(await readFile(path)).digest('hex') !== expected.sha256)
    throw new Error('MinerU Release attachment differs from the application catalog')
  return { file: path, ...expected }
}
async function rebuildHost(root) {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (!manifest.files.includes(nativeHost)) return
  if (process.platform !== 'win32')
    throw new Error('Build and verify the cross-platform release with the Windows x64 toolchain')
  execFileSync(process.execPath, [join(root, 'scripts/build-windows-host.mjs')], { cwd: root, stdio: 'pipe' })
  return readFile(join(root, nativeHost))
}

async function verifyNpmArchive(root, info, archive, registry) {
  const files = new Map(), names = new Set()
  let invalid
  await listTar({ file: archive, strict: true, async onEntry(entry) {
    const name = entry.path.replaceAll('\\', '/')
    const normalized = posix.normalize(name).replace(/\/$/, '')
    if (name !== normalized && name !== `${normalized}/` || name.split('/').includes('..') ||
      (normalized !== 'package' && !normalized.startsWith('package/')) || names.has(normalized)) {
      invalid ??= new Error(`Unsafe or duplicate npm archive member: ${name}`)
      return
    }
    names.add(normalized)
    if (entry.type === 'Directory') return
    if (entry.type !== 'File' || entry.size > 32 * 1024 * 1024) {
      invalid ??= new Error(`Unsupported npm archive member: ${name}`)
      return
    }
    // tar 8 exposes response-like bodies. The awaited callback consumes each
    // accepted entry before the iterator can advance to the next header.
    files.set(normalized.slice('package/'.length), Buffer.from(await entry.arrayBuffer()))
  } })
  if (invalid) throw invalid
  for (const name of files.keys()) {
    if (isShellBuildArtifact(name)) throw new Error('Npm tarball contains a shell build artifact: ' + name)
  }
  for (const required of ['package.json', 'src/app.mjs', ...applicationEntryFiles(),
    'dist/dsh.mjs', 'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt',
    'dist/web/index.html', 'dist/web/app.js', 'dist/web/app.css', 'dist/web/release-info.json']) {
    if (!files.get(required)?.length) throw new Error(`Npm tarball is missing ${required}`)
  }
  const work = await mkdtemp(join(tmpdir(), 'ivoraige-release-npm-'))
  try {
    // dist is ignored by Git. Rebuild it from the checked tag before comparing
    // package bytes, so a modified local bundle cannot certify itself.
    await clearReleaseWeb(root)
    await rebuildHost(root)
    for (const script of ['build.mjs', 'build-web.mjs']) {
      execFileSync(process.execPath, [join(root, 'scripts', script)], { cwd: root, stdio: 'pipe' })
    }
    await stageNpmPackage(root, work, { registry })
    async function compare(directory, prefix = '') {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const name = `${prefix}${entry.name}`
        if (entry.isDirectory()) { await compare(join(directory, entry.name), `${name}/`); continue }
        if (!entry.isFile()) throw new Error(`Unsupported staged npm file: ${name}`)
        const packaged = files.get(name)
        if (!packaged) throw new Error(`Npm tarball is missing ${name}`)
        const expected = await readFile(join(directory, entry.name))
        if (!packaged.equals(expected)) throw new Error(`Npm tarball differs from release source/build: ${name}`)
        files.delete(name)
      }
    }
    await compare(work)
    if (files.size) throw new Error(`Npm tarball includes unexpected files: ${[...files.keys()].join(', ')}`)
    // Re-render from committed Markdown instead of trusting an ignored dist directory.
    for (const { source, html } of guideFiles) {
      const expected = guideHtml(await readFile(join(root, source), 'utf8'), info, source)
      if (await readFile(join(root, 'dist/web', html), 'utf8') !== expected)
        throw new Error(`Generated ${html} differs from source Markdown`)
    }
  } finally { await rm(work, { recursive: true, force: true }) }
}

function archiveCommand(args) {
  const command = process.platform === 'win32' ? 'tar.exe' : 'tar'
  const result = spawnSync(command, args, { encoding: args.includes('-tf') ? 'utf8' : null, maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Cannot inspect release ZIP: ${result.stderr?.toString() ?? ''}`)
  return result.stdout
}
function archiveMembers(archive) {
  const names = new Map()
  for (const original of archiveCommand(['-tf', archive]).trim().split(/\r?\n/)) {
    const unix = original.replaceAll('\\', '/')
    if (unix.startsWith('/') || /^[A-Za-z]:\//.test(unix) || unix.split('/').includes('..'))
      throw new Error(`Unsafe archive member: ${original}`)
    const normalized = posix.normalize(unix).replace(/^\.\//, '').replace(/\/$/, '')
    if (!normalized || normalized === '.') continue
    if (names.has(normalized)) throw new Error(`Duplicate archive member: ${normalized}`)
    names.set(normalized, original)
  }
  return names
}
function archived(archive, names, path) {
  const member = names.get(path)
  if (!member) throw new Error(`Release ZIP is missing ${path}`)
  return archiveCommand(['-xOf', archive, member])
}
async function checkArchiveDocs(root, info, archive, names) {
  const docs = [...rootNames, ...guideFiles.map(file => file.source)]
  for (const name of docs) {
    const content = archived(archive, names, `app/${name}`).toString('utf8')
    const expected = portableLinks(await readFile(join(root, name), 'utf8'), name, info)
    if (content !== expected) throw new Error(`Release ZIP embeds stale ${name}`)
    for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const href = match[1].split('#')[0]
      if (!href || /^(?:https?:|mailto:)/.test(href)) continue
      const target = posix.normalize(posix.join('app', posix.dirname(name), decodeURIComponent(href)))
      if (!target.startsWith('app/') || !names.has(target)) throw new Error(`Broken ZIP documentation link: ${name} -> ${href}`)
    }
  }
}

export async function checkArchivePlugins(archive, names = archiveMembers(archive)) {
  const expected = await readPluginToolFiles()
  const directories = new Set([
    'app/node_modules/pnpm', 'app/node_modules/pnpm/bin', 'app/node_modules/pnpm/dist'])
  const members = []
  for (const [name, original] of names) {
    if (!/^(?:app\/)?(?:plugins|sidecars)(?:\/|$)/i.test(name) && !/(?:^|\/)node_modules\/pnpm(?:\/|$)/i.test(name)) continue
    const directory = directories.has(name)
    if (!directory && (!name.startsWith('app/') || !expected.has(name.slice(4))))
      throw new Error('Release ZIP contains an unexpected portable plugin member: ' + name)
    const canonical = directory ? name + '/' : name
    if (original !== canonical && original !== './' + canonical)
      throw new Error('Unsafe portable plugin archive member: ' + original)
    members.push({ original, directory })
  }
  const listings = members.length ? archiveCommand(['-tvf', archive, '--', ...members.map(member => member.original)])
    .toString('utf8').trim().split(/\r?\n/) : []
  for (const { original, directory } of members) {
    if (!listings.some(line => line[0] === (directory ? 'd' : '-') && line.endsWith(' ' + original)))
      throw new Error('Release ZIP portable plugin member has an invalid file type: ' + original)
  }
  for (const [file, bytes] of expected) {
    if (!archived(archive, names, 'app/' + file).equals(bytes)) throw new Error('Release ZIP embeds stale ' + file)
  }
}

async function checkArchiveWeb(root, archive, names) {
  // Use the normal builder in a fresh root with no existing dist. The release
  // checkout's ignored files must not be able to certify the archived app.
  const work = await mkdtemp(join(tmpdir(), 'ivoraige-release-web-'))
  try {
    for (const file of ['package.json', 'scripts/build-web.mjs', 'scripts/web-client-build.mjs',
      'scripts/release-docs.mjs', 'scripts/release-web-output.mjs', 'src', 'web', ...guideFiles.map(file => file.source), 'docs/assets/0.1.x/ui']) {
      const source = join(root, file)
      if (!existsSync(source)) continue
      const target = join(work, file)
      await mkdir(dirname(target), { recursive: true })
      await cp(source, target, { recursive: true })
    }
    for (const directory of ['node_modules', 'experiments/vendor/deepseek-harness']) {
      const source = join(root, directory)
      if (!existsSync(source)) continue
      const target = join(work, directory)
      await mkdir(dirname(target), { recursive: true })
      await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir')
    }
    execFileSync(process.execPath, [join(work, 'scripts/build-web.mjs')], { cwd: work, stdio: 'pipe' })
    for (const file of ['dist/web/app.js', 'dist/web/app.css', 'dist/web/index.html']) {
      if (!archived(archive, names, 'app/' + file).equals(await readFile(join(work, file))))
        throw new Error('Release ZIP differs from rebuilt ' + file)
    }
  } finally { await rm(work, { recursive: true, force: true }) }
}

async function cleanSource(root) {
  const info = await releaseInfo(root)
  if (info.sourceTree !== 'clean') throw new Error(`Release source provenance must be a clean Git checkout; found ${info.sourceTree}`)
  return info
}

export async function verifyCandidate(root, commit, evidencePath, trustedKey) {
  if (!/^[0-9a-f]{40}$/.test(commit) || !evidencePath)
    throw new Error('Candidate verification requires a full source commit and artifact build evidence')
  const info = await cleanSource(root)
  if (commit !== info.sourceCommit) throw new Error('Candidate commit differs from the source checkout')
  return { scope: 'build-candidate', ...await verifyArtifact(root, info, evidencePath, trustedKey) }
}

export async function verifyRelease(root, tag, evidencePath, trustedKey) {
  if (!tag || !evidencePath) throw new Error('Usage: verifyRelease(root, v<package-version>, build-evidence.json)')
  const info = await cleanSource(root)
  if (tag !== `v${info.version}`) throw new Error(`Release tag ${tag} differs from package version ${info.version}`)
  const tagCommit = execFileSync('git', ['rev-list', '-n', '1', `refs/tags/${tag}`], { cwd: root, encoding: 'utf8' }).trim()
  if (tagCommit !== info.sourceCommit) throw new Error(`Tag ${tag} points to ${tagCommit}, but source is ${info.sourceCommit}`)
  return { tag, ...await verifyArtifact(root, info, evidencePath, trustedKey) }
}

async function verifyArtifact(root, info, evidencePath, trustedKey) {
  const evidence = JSON.parse(await readFile(resolve(evidencePath), 'utf8'))
  if (evidence.format === 'windows-setup-release') {
    const directory = dirname(resolve(evidencePath))
    const keyPath = trustedKey ?? process.env.IVORAIGE_RELEASE_PUBLIC_KEY_FILE
    if (!keyPath || resolve(evidencePath) !== join(directory, 'build-evidence.json'))
      throw new Error('Windows release verification requires build-evidence.json and an independent public key')
    const setup = await verifySetupKit(directory, createPublicKey(await readFile(keyPath)), info)
    const attachment = await verifyAdapterAttachment(root, join(dirname(directory), 'attachments'))
    return { ...setup, ...(attachment && { adapterAttachment: attachment }) }
  }
  const metadata = JSON.parse(await readFile(join(root, 'dist/web/release-info.json'), 'utf8'))
  if (JSON.stringify(metadata) !== JSON.stringify(info)) throw new Error('Bundled guide metadata differs from release source; rebuild on the selected clean commit')
  if (evidence.version !== info.version || JSON.stringify(evidence.source) !== JSON.stringify(info))
    throw new Error('Artifact build evidence differs from release source/version')
  const archive = resolve(dirname(resolve(evidencePath)), evidence.output)
  const bytes = await readFile(archive)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if ((await stat(archive)).size !== evidence.bytes || sha256 !== evidence.sha256) throw new Error('Artifact bytes differ from build evidence')
  const result = { version: info.version, sourceCommit: info.sourceCommit, sourceUrl: info.sourceUrl,
    artifact: archive, bytes: evidence.bytes, sha256 }
  if (evidence.format === 'npm-tarball') {
    if (!bytes.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))) throw new Error('Artifact is not a gzip npm tarball')
    await verifyNpmArchive(root, info, archive, evidence.registry === true)
    return { ...result, format: 'npm-tarball' }
  }
  if (evidence.format && evidence.format !== 'portable-folder-zip') throw new Error(`Unsupported release format: ${evidence.format}`)
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('ZIP release verification requires Windows or macOS bsdtar')
  if (!bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw new Error('Artifact is not a ZIP archive')
  const names = archiveMembers(archive)
  const launchers = new Set(shellLauncherFiles())
  // Include new protocol and platform modules without maintaining a second
  // list. An old adapter next to a current binary is not a valid release.
  const hostSources = new Set((await readdir(join(root, 'src')))
    .filter(name => /^host-.*\.mjs$/i.test(name)).map(name => 'src/' + name))
  for (const name of names.keys()) {
    if (name === 'runtime/node.exe') continue
    const file = name.replace(/^app\//i, '')
    if (isShellBuildArtifact(file) ||
        (/^src\/host-.*\.mjs$/i.test(file) && (name !== 'app/' + file || !hostSources.has(file))) ||
        (/^(?:scripts|tray)\//i.test(file) && (name !== 'app/' + file || !launchers.has(file))))
      throw new Error('Release ZIP contains an unexpected shell file: ' + name)
  }
  const portableAddon = `app/${nativeHost}`
  for (const required of ['ivoraige.cmd', 'runtime/node.exe', 'runtime/NODE-LICENSE.txt',
    portableAddon, 'app/package.json', 'app/src/launch.mjs', 'app/src/app.mjs', 'app/dist/dsh.mjs', 'app/src/bundles/catalog.generated.json',
    'app/dist/web/index.html', 'app/dist/web/app.js', 'app/dist/web/app.css']) {
    const member = names.get(required)
    if (!member || member.endsWith('/')) throw new Error(`Release ZIP is missing ${required}`)
  }
  if (!archived(archive, names, 'ivoraige.cmd').equals(Buffer.from(portableLauncher)))
    throw new Error('Release ZIP differs from the portable launcher: ivoraige.cmd')
  const nativeDigest = createHash('sha256').update(archived(archive, names, portableAddon)).digest('hex')
  if (nativeDigest !== evidence.nativeHostSha256) throw new Error('Release ZIP host binding differs from build evidence')
  for (const file of [...licenseNames, ...launchers, ...hostSources, 'src/windows-native.mjs', 'src/data-directory.mjs',
    'src/store-lock.mjs', 'src/http.mjs', 'src/records.mjs', 'src/app.mjs', ...applicationEntryFiles(), 'src/mcp.mjs']) {
    const packaged = archived(archive, names, 'app/' + file)
    if (!packaged.equals(await readFile(join(root, file)))) throw new Error('Release ZIP embeds stale ' + file)
  }
  await checkArchivePlugins(archive, names)
  const rebuilt = await rebuildHost(root)
  if (rebuilt && createHash('sha256').update(rebuilt).digest('hex') !== nativeDigest)
    throw new Error('Release ZIP host binding differs from release source/build')
  const appManifest = JSON.parse(archived(archive, names, 'app/package.json').toString('utf8'))
  if (appManifest.version !== info.version) throw new Error('Release ZIP app package version differs from source')
  const embedded = JSON.parse(archived(archive, names, 'app/dist/web/release-info.json').toString('utf8'))
  if (JSON.stringify(embedded) !== JSON.stringify(info)) throw new Error('Release ZIP embeds stale or incorrect source metadata')
  for (const { source, html } of guideFiles) {
    const packaged = archived(archive, names, `app/dist/web/${html}`)
    const markdown = await readFile(join(root, source), 'utf8')
    const expected = Buffer.from(guideHtml(markdown, info, source))
    const local = await readFile(join(root, 'dist/web', html))
    if (!local.equals(expected)) throw new Error(`Generated ${html} differs from source Markdown`)
    if (!packaged.equals(expected)) throw new Error(`Release ZIP embeds stale ${html}`)
  }
  await checkArchiveDocs(root, info, archive, names)
  await checkArchiveWeb(root, archive, names)
  if (!archived(archive, names, 'app/docs/assets/0.1.0/workbench.jpg')
    .equals(await readFile(join(root, 'docs/assets/0.1.0/workbench.jpg'))))
    throw new Error('Release ZIP embeds stale workbench screenshot')
  return { ...result, format: 'portable-folder-zip' }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [tag, evidencePath, trustedKey] = process.argv.slice(2)
  const result = await verifyRelease(resolve(import.meta.dirname, '..'), tag, evidencePath, trustedKey)
  console.log(JSON.stringify(result, null, 2))
}
