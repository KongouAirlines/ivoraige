// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { PassThrough } from 'node:stream'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { execute, textFixture } from './fixtures/text-cli.mjs'
import { attachHost } from '../src/host-client.mjs'
import { resourcePolicy } from '../src/resource-policy.mjs'
import { KernelError } from '../src/errors.mjs'

test('text validates argument, UTF-8, length, duplicate input and options before host calls', async () => {
  const app = { cli: { invoke: () => assert.fail('unexpected owner request') } }
  for (const [args, input] of [[[], []], [[], { isTTY: true }], [['a', 'b']], [['a'], ['b']],
    [[], [' \n\t']], [[], [Buffer.from([0xff])]], [[], ['a\0b']], [[], [Buffer.alloc(resourcePolicy.uploadFileBytes + 1)]],
    [['a', '--from', 'en', '--to', 'EN']], [['a', '--to', 'auto']], [['a', '--no-wait']],
    [['a', '--task', 'x']], [['--task', 'x'], ['a']], [['a', '--json-events']], [['a', '--to', 'not a language']]]) {
    const result = await execute(['text', ...args], input, { app })
    assert.equal(result.code, 2, JSON.stringify(args) + ' ' + result.stderr)
    assert.equal(result.stdout, '')
    assert.ok(result.stderr.length)
  }
  const help = await execute(['text', '--help'], { isTTY: true }, { app })
  assert.equal(help.code, 0)
  assert.match(help.stdout, /stdin/)
  const ac = new AbortController()
  const read = execute(['text'], new PassThrough(), { app, signal: ac.signal })
  setImmediate(() => ac.abort())
  assert.equal((await read).code, 5)
})

test('a missing service and conflicting saved language never admit an import or select a preset', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  const missing = await f.cli(['text', 'Hello'])
  assert.equal(missing.code, 3)
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /ivoraige setup/)
  const conflict = await f.cli(['text', 'Hello', '--to', 'en'])
  assert.equal(conflict.code, 2)
  assert.match(conflict.stderr, /--from and --to/)
  assert.deepEqual(app.records.listTasks(), [])
  assert.equal(app.settings.resolve(), null)
  assert.equal(f.requests.length, 0)
})

test('real CLI reads split UTF-8, waits for a temporary kernel, emits text only and releases the store', async t => {
  const f = await textFixture(t)
  await f.configure()
  const child = spawn(process.execPath, ['src/cli.mjs', 'text', '--store', f.store, '--from', 'zh-CN', '--to', 'en'],
    { windowsHide: true, stdio: 'pipe' })
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', value => { stdout += value })
  child.stderr.setEncoding('utf8').on('data', value => { stderr += value })
  const bytes = Buffer.from('第一句。\n\n第二句。\n')
  child.stdin.write(bytes.subarray(0, 1))
  child.stdin.end(bytes.subarray(1))
  assert.equal((await once(child, 'close'))[0], 0, stderr)
  assert.equal(stdout, '译 第一句。\n\n译 第二句。\n')
  assert.deepEqual(f.requests.map(({ sourceText }) => sourceText), ['第一句。', '第二句。'])
  assert.ok(f.requests.every(row => row.sourceLang === 'zh-CN' && row.targetLang === 'en'))
  const app = await f.start()
  assert.equal(app.reused, false)
  assert.equal(app.records.hasDirectTranslation(), true)
  assert.equal(app.records.listTasks().filter(row => row.kind === 'translate').length, 1)
})

test('attached text uses saved languages but overrides do not replace them or the open editor preference', async t => {
  const f = await textFixture(t, 'v0.1.0')
  await f.configure()
  const app = await f.start()
  const languages = { source: 'fr', target: 'zh-TW' }
  const before = await app.operations.invoke('updateTranslationEntry', { languages, mode: 'fixed',
    fixed: { connectionId: 'editor', model: 'another' } })
  assert.deepEqual(await f.cli(['text', 'Bonjour.']), { code: 0, stdout: '译 Bonjour.\n', stderr: '' })
  assert.deepEqual(await f.cli(['text', '--to', 'ja', '--', '--bonjour']), { code: 0, stdout: '译 --bonjour\n', stderr: '' })
  assert.deepEqual(f.requests.map(r => [r.sourceLang, r.targetLang]), [['fr', 'zh-TW'], ['fr', 'ja']])
  assert.deepEqual(await app.operations.invoke('getTranslationEntry'), before)
})

test('a queued import and multiple result pages preserve paragraph order with one translation admission', async t => {
  const f = await textFixture(t)
  await f.configure()
  const resident = await f.start()
  const calls = []
  const app = { reused: true, cli: { async invoke(op, params) {
    calls.push(op)
    if (op === 'importDocument') params.background = true
    if (op === 'listDirectTranslationUnits') params.limit = 1
    const result = await resident.operations.invoke(op, params)
    if (op === 'importDocument') assert.ok(result.taskId && !result.document)
    return result
  } } }
  const source = 'One.\n\nTwo.\n\nThree.'
  const result = await execute(['text', source], { isTTY: true }, { app })
  assert.deepEqual(result, { code: 0, stdout: '译 One.\n\n译 Two.\n\n译 Three.\n', stderr: '' })
  const count = name => calls.filter(item => item === name).length
  assert.equal(count('importDocument'), 1)
  assert.equal(count('translate'), 1)
  assert.equal(count('listDirectTranslationUnits'), 3)
  assert.ok(count('getTask') >= 2)
  assert.ok(!calls.some(id => /accept|export/i.test(id)))
})

test('a preserved failure gives an actionable retry without leaking a partial result to stdout', async t => {
  const f = await textFixture(t)
  await f.configure()
  const app = await f.start()
  f.respond(payload => payload.sourceText === 'One.' ? '一。' : JSON.stringify(payload))
  const result = await f.cli(['text', 'One.\n\nSecond line.'])
  assert.equal(result.code, 4, result.stderr)
  assert.equal(result.stdout, '')
  assert.doesNotMatch(result.stderr, /Second line|一。|sourceText|test-only/)
  const task = app.records.listTasks().find(job => job.kind === 'translate')
  assert.match(result.stderr, new RegExp('task ' + task.id))
  assert.ok(result.stderr.includes('--retry-failed-from ' + task.id))
  assert.equal(app.records.hasDirectTranslation(), false)
  f.respond(() => '第二行。')
  const retry = await f.cli(['translate', task.docId, '--mode', 'direct', '--target-lang', 'zh-CN', '--retry-failed-from', task.id])
  assert.equal(retry.code, 0, retry.stderr)
  assert.equal(app.records.hasDirectTranslation(), true)
  assert.equal(f.requests.filter(r => r.sourceText === 'One.').length, 1)
})

test('interrupting an attached text wait leaves the admitted task on its owner and reports the task ID', async t => {
  const f = await textFixture(t)
  await f.configure()
  const app = await f.start()
  const entered = Promise.withResolvers(), unblock = Promise.withResolvers()
  f.respond(async () => { entered.resolve(); await unblock.promise; return '保留。' })
  const controller = new AbortController()
  const attached = await attachHost({ store: f.store })
  const polling = Promise.withResolvers()
  const appClient = { reused: true, cli: { invoke(op, ...rest) {
    if (op === 'getTask') polling.resolve()
    return attached.cli.invoke(op, ...rest)
  } } }
  const command = execute(['text', 'Keep this.'], [], { app: appClient, signal: controller.signal })
  try {
    await Promise.race([Promise.all([entered.promise, polling.promise]), command.then(res => assert.fail('no generation: ' + res.stderr))])
    const [task] = app.records.listTasks().filter(job => job.kind === 'translate')
    controller.abort()
    const result = await command
    assert.equal(result.code, 5)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /Stopped waiting/)
    assert.ok(result.stderr.includes(task.id))
    unblock.resolve()
    assert.equal((await app.tasks.wait(task.id)).state, 'succeeded')
    assert.ok(result.stderr.includes('ivoraige text --task ' + task.id))
    await app.operations.invoke('clearTranslationModel', { selectedRevision: (await app.settings.get()).revisions.selected })
    assert.deepEqual(await f.cli(['text', '--task', task.id]), { code: 0, stdout: '保留。\n', stderr: '' })
    assert.equal(f.requests.length, 1)
  } finally { unblock.resolve(); await attached.dispose() }
})

test('UTF-8 pipes above the IPC frame size work with and without a resident owner', async t => {
  const f = await textFixture(t)
  await f.configure()
  // Keep the translated segment small. It is the original input size, not
  // the capacity of the model, that this transport test exercises.
  const source = ' '.repeat(800 * 1024) + 'Last line.'
  const expected = { code: 0, stdout: '译 Last line.\n', stderr: '' }
  assert.deepEqual(await f.cli(['text'], [source]), expected)
  await f.start()
  assert.deepEqual(await f.cli(['text'], [source]), expected)
  assert.deepEqual(f.requests.map(row => row.sourceText), ['Last line.', 'Last line.'])
})

test('large IPC sources survive queued admission and are removed after success and failure', async t => {
  const f = await textFixture(t)
  await f.configure()
  const host = await f.start()
  let path
  const source = ' '.repeat(resourcePolicy.uploadFileBytes - 4) + 'End.'
  const invoke = async (op, params) => {
    if (op === 'importDocument') {
      path = params.path
      assert.equal(params.contentBase64, undefined)
      assert.equal(await readFile(path, 'utf8'), source)
      assert.match(params.sourceId, /^manual:/)
      params.background = true
    } else if (op === 'getTask' && !host.records.listTasks().some(t => t.kind === 'translate')) {
      assert.ok(existsSync(path))
    }
    return host.operations.invoke(op, params)
  }
  const run = invoke => execute(['text'], [source], { app: { reused: true, cli: { invoke } } })
  assert.deepEqual(await run(invoke), { code: 0, stdout: '译 End.\n', stderr: '' })
  assert.ok(!existsSync(dirname(path)))
  const old = path
  const failed = await run((id, params) => {
    if (id !== 'importDocument') return invoke(id, params)
    path = params.path
    throw new KernelError('PRECONDITION_FAILED', 'unavailable')
  })
  assert.notEqual(failed.code, 0)
  assert.notEqual(path, old)
  assert.ok(!existsSync(dirname(path)))
  assert.equal(f.requests.length, 1)
})

test('an attached CLI can find the translation when the owner reply never reaches the caller', async t => {
  const f = await textFixture(t)
  await f.configure()
  const owner = await f.start()
  const attached = await attachHost({ store: f.store })
  let admission
  const app = { reused: true, cli: { async invoke(operation, input, options) {
    const reply = await attached.cli.invoke(operation, input, options)
    if (operation === 'translate') {
      admission = owner.records.getTask(reply.taskId)
      throw new KernelError('CONFLICT', 'Local connection lost', { reason: 'outcome-unknown' })
    }
    return reply
  } } }
  try {
    const result = await execute(['text', 'One submission.'], [], { app })
    assert.notEqual(result.code, 0)
    assert.equal(result.stdout, '')
    assert.equal(admission.kind, 'translate')
    assert.match(result.stderr, /request unconfirmed/)
    assert.ok(result.stderr.includes('text --task ' + admission.id), result.stderr)
    const recovered = await f.cli(['text', '--task', admission.id])
    assert.deepEqual(recovered, { code: 0, stdout: '译 One submission.\n', stderr: '' })
    assert.equal(f.requests.length, 1)
    assert.equal(owner.records.listTasks().filter(task => task.kind === 'translate').length, 1)
  } finally { await attached.dispose() }
})
