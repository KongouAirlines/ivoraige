// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, cp, link, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { hostNativeFiles } from '../src/host-artifacts.mjs'
import { attachHost, observeHost } from '../src/host-client.mjs'
import { installationBinding } from '../src/host-transport.mjs'
import { acquireStoreLock } from '../src/store-lock.mjs'
import { createCleanup } from './fixtures/cleanup.mjs'

const project = resolve(import.meta.dirname, '..')
const version = '0.1.0-0123456789ab'
const owner = `
  import { startHost } from './src/app.mjs'
  import { createInterface } from 'node:readline'
  const app = await startHost({ store: process.argv[1] })
  const input = createInterface({ input: process.stdin })
  let release
  input.on('line', async command => {
    if (command === 'BUSY') release = app.host.control.beginAdmission()
    if (command === 'IDLE') release()
    if (command === 'TASK') await app.records.createImportTask('Synthetic import')
    if (command === 'VIEW') app.host.bindHttp('http://127.0.0.1:12345', { hasActivity: closed => closed })
    if (command === 'STOP') { await app.dispose(); return }
    console.log(command)
  })
  console.log('READY')
  await app.host.whenClosed
  input.close()
  process.stdin.destroy()
`

// Run the real owner and a distinct maintenance process, without the GUI or
// a user registry. Match the installed layout so identity checks stay active.
async function fixture(t) {
  const cleanup = createCleanup(t)
  const tmp = await mkdtemp(join(await realpath(tmpdir()), 'iv-maint-08-'))
  cleanup(() => rm(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const registryRoot = join(tmp, 'registry')
  const root = join(tmp, '安装 目录')
  const app = join(root, 'versions', version, 'app')
  const runtime = join(dirname(app), 'runtime/node.exe')
  const state = { product: 'ivoraige', format: 2, scope: 'user', installId: randomUUID(), revision: randomUUID(),
    active: { version: '0.1.0', id: version, entries: { desktop: false, web: false, tray: false } } }
  await mkdir(join(root, 'maintenance'), { recursive: true })
  await writeFile(join(root, 'maintenance/installation.json'), JSON.stringify(state))
  const env = { ...process.env, IVORAIGE_HOST_REGISTRY_ROOT: registryRoot }
  function child(exe, args, cwd, extra = {}) {
    const proc = spawn(exe, args, { cwd, env: { ...env, ...extra }, windowsHide: true, timeout: 45_000 })
    const done = once(proc, 'close')
    cleanup(async () => {
      if (proc.exitCode === null && !proc.signalCode) proc.kill()
      await done
    })
    let errors = ''
    proc.stderr.setEncoding('utf8').on('data', text => { errors += text })
    const stream = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
    return {
      write: line => line ? proc.stdin.write(line + '\r\n') : proc.stdin.end(),
      async read(line) { assert.equal((await stream.next()).value, line, errors || undefined) },
      async exit(code) {
        assert.equal((await done)[0], code, errors || undefined)
        assert.equal((await stream.next()).done, true)
        assert.equal(errors, '')
      },
    }
  }

  async function prepare() {
    await mkdir(dirname(runtime), { recursive: true })
    await link(process.execPath, runtime).catch(() => copyFile(process.execPath, runtime))
    await cp(join(project, 'src'), join(app, 'src'), { recursive: true })
    for (const file of ['package.json', 'dist/dsh.mjs', ...hostNativeFiles()]) {
      await mkdir(dirname(join(app, file)), { recursive: true })
      await copyFile(join(project, file), join(app, file))
    }
    await symlink(join(project, 'node_modules'), join(app, 'node_modules'), 'junction')
  }
  async function start(name, identity = state) {
    const store = join(tmp, name)
    const proc = child(runtime, ['--input-type=module', '-e', owner, store], app, {
      IVORAIGE_INSTALL_ROOT: root, IVORAIGE_APP_ROOT: app, IVORAIGE_INSTALL_REVISION: identity.revision,
      IVORAIGE_INSTALL_STATE: JSON.stringify(identity),
    })
    await proc.read('READY')
    return { ...proc, store, status: () => observeHost({ store, registryRoot }) }
  }
  const worker = () => child(process.execPath,
    [join(project, 'src/windows-maintenance.mjs'), root, state.installId, state.revision], tmp)
  return { prepare, worker, start, state, tmp, registryRoot, root }
}

test('an unused installation has an empty handshake and creates no user data', async t => {
  const { worker, tmp } = await fixture(t)
  const before = await readdir(tmp)
  const proc = worker()
  await proc.read('IDLE')
  proc.write('CLOSE')
  await proc.read('LOCKED')
  proc.write('RELEASE')
  await proc.read('RELEASED')
  await proc.exit(0)
  assert.deepEqual(await readdir(tmp), before)
})

test('activity, stale revisions and replacement generations block maintenance without draining', { timeout: 45_000 }, async t => {
  const { prepare, worker, start, state, root, registryRoot } = await fixture(t)
  await prepare()
  const first = await start('store.sqlite')
  const probe = await attachHost({ store: first.store, registryRoot,
    maintenance: { binding: installationBinding({ root, ...state }), closed: true } })
  const pending = worker()
  await pending.read('IDLE')
  first.write('BUSY')
  await first.read('BUSY')
  // Work arriving after a successful probe must still veto the actual exit.
  await assert.rejects(probe.client.requestExit({ budgetMs: 5000, timeoutMs: 6000 }),
    { details: { reason: 'maintenance-owner-busy' } })
  await probe.dispose()
  pending.write('CLOSE')
  await pending.read('BUSY')
  await pending.exit(1)
  const busy = worker()
  await busy.read('BUSY')
  await busy.exit(1)
  assert.equal((await first.status()).status, 'ready')
  first.write('IDLE')
  await first.read('IDLE')
  const stale = worker()
  await stale.read('IDLE')
  first.write('STOP')
  await first.exit(0)
  const second = await start('store.sqlite')
  stale.write('CLOSE')
  await stale.read('BUSY')
  await stale.exit(1)
  assert.equal((await second.status()).status, 'ready')
  const wrong = await start('stale.sqlite', { ...state, revision: randomUUID() })
  const mismatch = worker()
  await mismatch.read('BUSY')
  await mismatch.exit(1)
  assert.equal((await wrong.status()).status, 'ready')
})

test('a remaining view blocks CLOSE and a queued import blocks the read-only probe', { timeout: 30_000 }, async t => {
  const { prepare, worker, start } = await fixture(t)
  await prepare()
  const first = await start('active.sqlite')
  first.write('VIEW')
  await first.read('VIEW')
  const pending = worker()
  await pending.read('IDLE')
  pending.write('CLOSE')
  await pending.read('BUSY')
  await pending.exit(1)
  first.write('TASK')
  await first.read('TASK')
  const blocked = worker()
  await blocked.read('BUSY')
  await blocked.exit(1)
  assert.equal((await first.status()).status, 'ready')
})

test('only this installation exits, with all its store locks held through release or EOF', { timeout: 60_000 }, async t => {
  const { prepare, worker, start, state } = await fixture(t)
  await prepare()
  const other = await start('other.sqlite', { ...state, installId: randomUUID() })
  for (const release of [true, false]) {
    const owners = [await start('a.sqlite'), await start('b.sqlite')]
    const proc = worker()
    await proc.read('IDLE')
    proc.write('CLOSE')
    await proc.read('LOCKED')
    for (const host of owners) {
      await host.exit(0)
      assert.equal(await acquireStoreLock(host.store, { deferBusy: true }), null)
    }
    assert.equal((await other.status()).status, 'ready')
    if (release) {
      proc.write('RELEASE')
      await proc.read('RELEASED')
      await proc.exit(0)
    } else {
      proc.write(null)
      await proc.read('BUSY')
      await proc.exit(1)
    }
    for (const host of owners) (await acquireStoreLock(host.store)).release()
  }
  other.write('STOP')
  await other.exit(0)
})
