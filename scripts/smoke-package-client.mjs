// The installed Windows module stays mapped until the last client exits.
// Keep the package smoke's cleanup process independent of both installations.
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [cli, store, settingsDir, origin] = process.argv.slice(2)
try {
  const bootstrapModule = pathToFileURL(join(dirname(cli), 'host-bootstrap.mjs')).href
  const { attachHost, hostConfigBinding } = await import(bootstrapModule)
  const binding = await hostConfigBinding({ store, settingsDir,
    components: { directory: join(dirname(store), 'components') } })
  const attached = await attachHost({ store, binding })
  let grant
  try {
    assert.equal(attached.reused, true)
    grant = await attached.client.request('ownerBootstrap')
    assert.equal(grant.origin, origin)
    assert.equal(grant.generation, attached.generation)
    assert.equal(grant.dataDomainRef, attached.dataDomainRef)
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(grant.credential))
  } finally { await attached.dispose() }
  process.stdout.write(JSON.stringify({ generation: grant.generation, dataDomainRef: grant.dataDomainRef,
    credential: grant.credential }))
} catch (error) {
  console.error('Packaged host bootstrap failed', error.details?.reason ?? error.code ?? 'unknown')
  process.exitCode = 1
}
