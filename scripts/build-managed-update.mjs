// Input is a reviewed, assembled application directory with runtime dependencies.
// No upload, registry access, signing key generation or release publication.
import { createHash, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as tar from 'tar'
import { applicationEntryFiles, hostNativeFiles, shellLauncherFiles } from '../src/host-artifacts.mjs'
import semver from 'semver'

export async function buildManagedUpdate({ app, output, variants, privateKey, expires, bootstrap, desktop, mineru = false }) {
  const pkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  const version = pkg.version
  if (pkg.name !== 'ivoraige' || !semver.valid(version) || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version) ||
      !Number.isSafeInteger(expires) || expires <= Date.now() || !variants.length ||
      variants.some(v => !['core', 'web', 'desktop'].includes(v))) throw new Error('Invalid release inputs')
  for (const name of applicationEntryFiles()) {
    const file = await lstat(join(app, name))
    if (!file.isFile() || !file.size) throw new Error('Invalid application entry: ' + name)
  }
  const manifest = { product: 'ivoraige', format: 1, version, platform: process.platform, arch: process.arch, expires, assets: {} }
  await mkdir(output, { recursive: false })
  for (const variant of new Set(variants)) {
    const file = ['ivoraige', version, process.platform, process.arch, variant].join('-') + '.tgz'
    const path = join(output, file)
    const sources = ['package.json', 'package-lock.json', 'node_modules', 'src', ...hostNativeFiles(), ...shellLauncherFiles(), 'dist/dsh.mjs',
      'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt', 'LICENSE', 'COPYING', 'COPYING.LESSER']
    if (variant !== 'core') sources.push('dist/web')
    if (variant === 'desktop' && !desktop) sources.push('dist/native/ivoraige-desktop.exe')
    if (variant === 'desktop' && desktop) {
      if (!(await lstat(desktop)).isFile()) throw new Error('Expected a matching desktop executable')
      if (basename(desktop) !== 'ivoraige-desktop.exe') throw new Error('Unexpected desktop name')
      sources.push(relative(app, desktop))
    }
    const seen = new Set()
    await tar.c({ file: path, cwd: app, gzip: true, portable: true, strict: true,
      onWriteEntry(entry) {
        if (desktop && variant === 'desktop' && resolve(entry.absolute) === resolve(desktop))
          entry.path = 'dist/native/ivoraige-desktop.exe'
      },
      filter(name, stat) {
        if (name.split(/[\\/]/).some(part => ['.bin', '.git', '__pycache__'].includes(part))) return false
        if (!stat.isDirectory() && !stat.isFile()) throw new Error('Only plain release files are supported')
        const key = name.toLowerCase()
        if (seen.has(key)) throw new Error('Ambiguous package path')
        seen.add(key)
        return true
      },
    }, sources)
    const bytes = (await lstat(path)).size
    if (bytes > 512 * 1024 * 1024) throw new Error('Package too large')
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    manifest.assets[variant] = { file, bytes, sha256: hash.digest('hex') }
  }
  if (bootstrap) {
    // Separate signed local media. The network updater never accepts this
    // timeless envelope as an online release.
    if (mineru) {
      const file = 'ivoraige-mineru-' + version + '.tgz'
      const directory = join(app, 'plugins/mineru')
      const pkg = JSON.parse(await readFile(join(directory, 'package.json')))
      const members = ['package.json', ...pkg.files]
      for (const name of members) {
        if (!/^[a-z0-9._-]+$/i.test(name) || !(await lstat(join(directory, name))).isFile())
          throw new Error('Invalid MinerU source member')
      }
      await tar.c({ file: join(output, file), cwd: directory, gzip: true, portable: true, strict: true }, members)
      const content = await readFile(join(output, file))
      manifest.assets.mineru = { file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') }
    }
    const assets = manifest.assets
    for (const file of ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']) {
      const destination = join(output, file)
      await copyFile(join(bootstrap, file), destination)
      const content = await readFile(destination)
      assets[file] = { file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') }
    }
    const local = Buffer.from(JSON.stringify({ ...manifest, expires: undefined, offline: true, assets }))
    await writeFile(join(output, 'offline.json'), JSON.stringify({
      payload: local.toString('base64'), signature: sign(null, local, privateKey).toString('base64'),
    }), { flag: 'wx' })
  }
  const payload = Buffer.from(JSON.stringify(manifest))
  const envelope = { payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') }
  await writeFile(join(output, 'current.json'), JSON.stringify(envelope), { flag: 'wx' })
  return manifest
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [app, output, ...variants] = process.argv.slice(2)
  if (!app || !output || !variants.length || !process.env.IVORAIGE_RELEASE_KEY_FILE)
    throw new Error('Set IVORAIGE_RELEASE_KEY_FILE and pass APP NEW_OUTPUT_DIR [core|web|desktop] ...')
  const privateKey = await readFile(process.env.IVORAIGE_RELEASE_KEY_FILE)
  await buildManagedUpdate({ app, output, variants, privateKey, expires: Date.now() + 30 * 86400000 })
}
