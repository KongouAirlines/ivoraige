// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { on } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createHostDomain, hostRegistryDirectory } from '../src/host-domain.mjs'

const worker = new URL('./fixtures/windows-registry-fence.mjs', import.meta.url)

function startWorker(t, children, args) {
  const child = fork(worker, args, { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const messages = on(child, 'message', { close: ['close'], signal: t.signal })
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve([code, signal])))
  children.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  })
  async function receive(type) {
    const { value, done } = await messages.next()
    assert.equal(done, false, `${args[0]} exited before ${type}: ${stderr}`)
    assert.equal(value[0].type, type)
    return value[0]
  }
  return {
    pid: child.pid,
    receive,
    request(message, expected) {
      child.send(message)
      return receive(expected)
    },
    async finish() {
      child.send({ type: 'finish' })
      assert.deepEqual(await closed, [0, null], stderr)
    }
  }
}

for (const outcome of ['success', 'failure']) {
  test(`Windows registry lock fences a delayed native replacement ${outcome}`, {
    skip: process.platform !== 'win32' || process.arch !== 'x64',
    timeout: 55_000
  }, async t => {
    const temp = await realpath(tmpdir())
    const root = await realpath(await mkdtemp(join(temp, 'ivoraige-registry-fence-')))
    assert.equal(dirname(root), temp)
    const children = []
    t.after(async () => {
      await Promise.all(children.map(stop => stop()))
      await rm(root, { recursive: true, force: true })
    })
    const registryRoot = join(root, 'state')
    const registry = join(hostRegistryDirectory(registryRoot), 'domains.json')
    const pendingStore = join(root, 'pending.sqlite')
    const successorStore = join(root, 'successor.sqlite')
    const seed = await createHostDomain({
      store: join(root, 'seed.sqlite'), registryRoot, ownerConfigBinding: {}
    })
    seed.storeLease.release()
    const before = await readFile(registry, 'utf8')

    const contender = startWorker(t, children, ['contender', registryRoot])
    await contender.receive('ready')
    const writer = startWorker(t, children, ['writer', registryRoot, pendingStore, outcome])
    assert.notEqual(writer.pid, contender.pid)
    const replacing = await writer.receive('replacing')
    const staged = await readFile(replacing.path, 'utf8')
    const stagedRecords = JSON.parse(staged).domains
    assert.equal(stagedRecords.length, 2)
    assert.deepEqual(stagedRecords.find(record => record.domainId === seed.dataDomainRef),
      JSON.parse(before).domains[0])
    const pending = stagedRecords.find(record => record.canonicalStore === pendingStore)
    assert.ok(pending)

    assert.equal((await contender.request({ type: 'probe' }, 'probe')).state, 'busy')
    // Opt in locally to a prolonged native registry operation while the exclusive writer remains held.
    if (outcome === 'success' && process.env.IVORAIGE_TEST_LONG_REGISTRY_FENCE === '1') {
      await delay(15_250, undefined, { signal: t.signal })
      assert.equal((await contender.request({ type: 'probe' }, 'probe')).state, 'busy')
    }
    assert.equal(await readFile(registry, 'utf8'), before)
    await writer.request({ type: 'execute' }, 'awaiting-result')
    const expectedRegistry = outcome === 'success' ? staged : before
    assert.equal(await readFile(registry, 'utf8'), expectedRegistry)
    assert.equal((await contender.request({ type: 'probe' }, 'probe')).state, 'busy')
    const { result, replaceAttempts } = await writer.request({ type: 'acknowledge' }, 'settled')
    assert.equal(replaceAttempts, 1)
    const expected = { dataDomainRef: pending.domainId, registrationId: pending.registrationId }
    assert.deepEqual(result, outcome === 'success'
      ? expected
      : { code: 'PRECONDITION_FAILED', reason: 'registry-unavailable' })
    assert.equal((await contender.request({ type: 'probe' }, 'probe')).state, 'acquired')
    assert.equal(await readFile(registry, 'utf8'), expectedRegistry)
    await assert.rejects(readFile(replacing.path, 'utf8'), { code: 'ENOENT' })

    const { result: successor } = await contender.request({ type: 'write', store: successorStore }, 'written')
    if (outcome === 'failure') {
      const afterSuccessor = JSON.parse(await readFile(registry, 'utf8')).domains
      assert.deepEqual(new Set(afterSuccessor.map(record => record.domainId)),
        new Set([seed.dataDomainRef, successor.dataDomainRef]))
      // An explicit retry replays the saved intent without losing the newer
      // registration or allocating a different identity for the pending store.
      const replay = await contender.request({ type: 'write', store: pendingStore }, 'written')
      assert.deepEqual(replay.result, expected)
    }
    const final = JSON.parse(await readFile(registry, 'utf8')).domains
    assert.equal(final.length, 3)
    assert.deepEqual(new Set(final.map(record => record.domainId)),
      new Set([seed.dataDomainRef, pending.domainId, successor.dataDomainRef]))
    await Promise.all([writer.finish(), contender.finish()])
  })
}
