// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'

export async function terminal(f, answers) {
  const input = new PassThrough()
  input.isTTY = true
  let count = 0, raw = false, log = ''
  const toggles = []
  input.setRawMode = on => { raw = on; toggles.push(on) }
  const write = value => {
    log += value
    if (!value.endsWith(' > ')) return
    assert.equal(raw, true)
    const answer = answers[count++]
    setImmediate(() => {
      if (answer === undefined) input.write('\x03')
      else if (answer === null) input.end()
      else input.write(answer + '\r')
    })
  }
  const result = await f.cli(['setup'], input, { stderr: { isTTY: true, write } })
  assert.equal(raw, false)
  assert.deepEqual(toggles, [true, false])
  assert.equal(input.listenerCount('data'), 0)
  assert.equal(input.listenerCount('keypress'), 0)
  assert.equal(count, answers.length, log)
  return { ...result, log }
}
