// Exercise a real built WebUI and host without publishing a package or using a real channel.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { unpack, openUpdates } from '../../src/shell-updates.mjs'
import { buildManagedUpdate } from '../../scripts/build-managed-update-format1.mjs'

// A Windows process cannot remove its own loaded native addon. Keep cleanup
// in the parent, after the process that loaded the staged build has exited.
if (!process.argv[2]) {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-managed-'))
  try { execFileSync(process.execPath, [import.meta.filename, directory], { stdio: 'inherit' }) }
  finally { await rm(directory, { recursive: true, force: true, maxRetries: 5 }) }
  process.exit(0)
}
const parent = process.argv[2]
const output = join(parent, 'artifacts')
const dataDir = join(parent, 'test-data')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
let host
try {
  const { version, assets } = await buildManagedUpdate({ app: resolve(import.meta.dirname, '../..'),
    output, variants: ['web'], privateKey, expires: Date.now() + 3600000 })
  // A rollback destination must contain the actual application entry points.
  await unpack(join(output, assets.web.file), parent, 'web', version)
  const pkg = JSON.parse(await readFile(join(parent, 'package.json')))
  await writeFile(join(parent, 'package.json'), JSON.stringify({ ...pkg, version: '0.0.0' }))
  await writeFile(join(parent, 'desktop-channel.json'), JSON.stringify({
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }), manifest: 'https://fixture.invalid/current.json',
  }))
  const registryRoot = join(parent, 'registry')
  const channel = await openUpdates({ base: parent, registryRoot, dataDir, parent, variant: 'web', fetcher: async url => {
    const name = url.pathname.slice(1)
    assert.ok(['current.json', assets.web.file].includes(name))
    return new Response(await readFile(join(output, name)))
  } })
  await channel.run('download-on')
  await channel.run('nextStart-on')
  const downloaded = await channel.run('tick')
  assert.equal(downloaded.phase, 'ready')
  const result = await channel.run('boot')
  assert.equal(result.current, version)
  const root = channel.location()
  const { launch } = await import(pathToFileURL(join(root, 'src/launch.mjs')))
  let pairing
  host = await launch({ dataDir, registryRoot, appRoot: root, pairWindow: value => { pairing = value } })
  assert.equal((await fetch(host.url)).status, 200)
  const page = await (await fetch(host.url + '/app.js')).text()
  assert.ok(page.includes('/desktop-updates'))
  assert.equal(pairing.url, host.url)
  assert.equal(host.reused, false)
  assert.equal((await channel.run('rollback')).busy, true)
  await host.close()
  host = undefined
  assert.equal((await channel.run('rollback')).current, '0.0.0')
  assert.equal(channel.location(), parent)
  console.log('Activated signed Web build and opened its isolated host', version, assets.web.bytes, 'bytes')
} finally {
  await host?.close()
}
