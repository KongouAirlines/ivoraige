// Exercise a real built WebUI and host without publishing a package or using a real channel.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { openUpdates } from '../../src/shell-updates.mjs'
import { buildManagedUpdate } from '../../scripts/build-managed-update.mjs'

const parent = await mkdtemp(join(tmpdir(), 'ivoraige-managed-'))
const output = join(parent, 'artifacts')
const dataDir = join(parent, 'test-data')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
let host
try {
  const { version, assets } = await buildManagedUpdate({ app: resolve(import.meta.dirname, '../..'),
    output, variants: ['web'], privateKey, expires: Date.now() + 3600000 })
  await writeFile(join(parent, 'package.json'), JSON.stringify({ name: 'ivoraige', version: '0.0.0' }))
  await writeFile(join(parent, 'desktop-channel.json'), JSON.stringify({
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }), manifest: 'https://fixture.invalid/current.json',
  }))
  const channel = await openUpdates({ base: parent, dataDir, parent, variant: 'web', fetcher: async url => {
    const name = url.pathname.slice(1)
    assert.ok(['current.json', assets.web.file].includes(name))
    return new Response(await readFile(join(output, name)))
  } })
  await channel.run('download-on')
  await channel.run('nextStart-on')
  const downloaded = await channel.run('tick')
  assert.equal(downloaded.phase, 'ready')
  assert.equal((await channel.run('boot', { canActivate: async () => false })).current, '0.0.0')
  const result = await channel.run('boot', { canActivate: async () => true })
  assert.equal(result.current, version)
  const root = channel.location()
  const { launch } = await import(pathToFileURL(join(root, 'src/launch.mjs')))
  let pairing
  host = await launch({ dataDir, registryRoot: join(parent, 'registry'), appRoot: root, pairWindow: value => { pairing = value } })
  assert.equal((await fetch(host.url)).status, 200)
  const page = await (await fetch(host.url + '/app.js')).text()
  assert.ok(page.includes('/desktop-updates'))
  assert.equal(pairing.url, host.url)
  assert.equal(host.reused, false)
  console.log('Activated signed Web build and opened its isolated host', version, assets.web.bytes, 'bytes')
} finally {
  await host?.close()
  await rm(parent, { recursive: true, force: true, maxRetries: 5 })
}
