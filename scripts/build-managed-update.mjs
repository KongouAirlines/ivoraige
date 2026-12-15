// Input is a reviewed, assembled application directory with runtime dependencies.
// No upload, registry access, signing key generation or release publication.
import { createHash, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as tar from 'tar'
import semver from 'semver'

export async function buildManagedUpdate({ app, output, variants, privateKey, expires }) {
  const pkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  const version = pkg.version
  if (pkg.name !== 'ivoraige' || !semver.valid(version) || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version) ||
      !Number.isSafeInteger(expires) || expires <= Date.now() || !variants.length ||
      variants.some(v => !['core', 'web', 'desktop'].includes(v))) throw new Error('Invalid release inputs')
  const manifest = { product: 'ivoraige', format: 1, version, platform: process.platform, arch: process.arch, expires, assets: {} }
  await mkdir(output, { recursive: false })
  for (const variant of new Set(variants)) {
    const file = ['ivoraige', version, process.platform, process.arch, variant].join('-') + '.tgz'
    const path = join(output, file)
    const sources = ['package.json', 'package-lock.json', 'node_modules', 'src', 'plugins', 'dist/dsh.mjs',
      'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt', 'LICENSE', 'COPYING', 'COPYING.LESSER']
    if (variant !== 'core') sources.push('dist/web')
    if (variant === 'desktop') sources.push('dist/native/ivoraige-desktop.exe',
      'scripts/desktop.mjs', 'scripts/desktop-owner.mjs', 'scripts/shell-domain.mjs')
    const seen = new Set()
    await tar.c({ file: path, cwd: app, gzip: true, portable: true, strict: true,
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
