import test from 'node:test'
import assert from 'node:assert/strict'
import { createCleanup } from './fixtures/cleanup.mjs'

function fixture() {
  const hooks = []
  const defer = createCleanup({ after: hook => hooks.push(hook) })
  return { defer, async cleanup() { for (const hook of hooks) await hook() } }
}

test('fixture cleanup releases a blocked resource before closing its owner and removing files', async () => {
  const f = fixture(), calls = []
  let resume
  const pending = new Promise(resolve => { resume = resolve })
  let released = false
  f.defer(() => { calls.push('remove'); assert.equal(released, true) })
  f.defer(async () => {
    calls.push('dispose')
    assert.equal(released, true, 'blocked file-stat must be released before disposal')
    await pending
  })
  f.defer(() => { calls.push('restore'); released = true; resume() })
  await f.cleanup()
  assert.deepEqual(calls, ['restore', 'dispose', 'remove'])
})

test('fixture cleanup attempts all disposers and preserves their failures', async () => {
  const f = fixture(), calls = [], errors = [new Error('restore failed'), new Error('dispose failed')]
  f.defer(() => { calls.push('remove') })
  f.defer(() => { calls.push('dispose'); throw errors[1] })
  f.defer(() => { calls.push('restore'); throw errors[0] })
  await assert.rejects(f.cleanup(), error => error instanceof AggregateError &&
    error.errors.length === 2 && error.errors.every((item, i) => item === errors[i]))
  assert.deepEqual(calls, ['restore', 'dispose', 'remove'])
})
