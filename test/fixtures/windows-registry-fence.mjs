// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { windowsNative as actualWindowsNative } from '../../src/windows-native.mjs'

const [role, registryRoot, store, outcome] = process.argv.slice(2)
const directory = join(registryRoot, 'ivoraige-host')
const registryFile = join(directory, 'domains.json')
const lockFile = join(directory, 'domains.owner.sqlite')
let replaceAttempts = 0

export function windowsNative() {
  const native = actualWindowsNative()
  return {
    async files(operation, path, target) {
      if (operation !== 'moveReplace' || target !== registryFile)
        return native.files(operation, path, target)
      assert.equal(++replaceAttempts, 1, 'The initial writer must submit the registry replacement once')
      const execute = once(process, 'message')
      process.send({ type: 'replacing', path })
      assert.equal((await execute)[0].type, 'execute')
      const result = outcome === 'success' ? await native.files(operation, path, target) : undefined
      const acknowledge = once(process, 'message')
      process.send({ type: 'awaiting-result' })
      assert.equal((await acknowledge)[0].type, 'acknowledge')
      if (outcome === 'failure') throw new Error('Injected late registry replacement failure')
      return result
    }
  }
}

async function write(createHostDomain, path) {
  const { dataDomainRef, registrationId, storeLease } = await createHostDomain({
    store: path, registryRoot, ownerConfigBinding: {}
  })
  storeLease.release()
  return { dataDomainRef, registrationId }
}

async function runWriter() {
  const aclModule = new URL('../../src/host-windows-acl.mjs', import.meta.url).href
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === './windows-native.mjs' && context.parentURL === aclModule)
        return { url: import.meta.url, shortCircuit: true }
      return nextResolve(specifier, context)
    }
  })
  let createHostDomain
  try { ({ createHostDomain } = await import('../../src/host-domain.mjs')) }
  finally { hook.deregister() }

  let result
  try { result = await write(createHostDomain, store) }
  catch (error) { result = { code: error.code, reason: error.details?.reason } }
  // Keep this process alive so handle cleanup on process exit cannot make the
  // contender's successful lock acquisition pass.
  const finish = once(process, 'message')
  process.send({ type: 'settled', result, replaceAttempts })
  assert.equal((await finish)[0].type, 'finish')
}

async function probeLock() {
  // The real native check also proves the contender has the lock owner's SID.
  await actualWindowsNative().files('assertFile', lockFile, '')
  const db = new DatabaseSync(lockFile, { timeout: 0 })
  try {
    db.exec('BEGIN IMMEDIATE')
    return 'acquired'
  } catch (error) {
    if ([5, 6].includes(error.errcode & 0xff)) return 'busy'
    throw error
  } finally { db.close() }
}

async function runContender() {
  const { createHostDomain } = await import('../../src/host-domain.mjs')
  const requests = on(process, 'message', { close: ['disconnect'] })
  process.send({ type: 'ready' })
  for await (const [request] of requests) {
    if (request.type === 'finish') return
    if (request.type === 'probe') {
      process.send({ type: 'probe', state: await probeLock() })
    } else {
      assert.equal(request.type, 'write')
      process.send({ type: 'written', result: await write(createHostDomain, request.store) })
    }
  }
}

// Let this module finish evaluating before the writer imports the production
// domain module, whose ACL dependency resolves back to the facade above.
void (role === 'writer' ? runWriter() : runContender()).catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => process.disconnect())
