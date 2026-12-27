// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { traySetup } from '../src/tray-setup.mjs'
import { textFixture } from './fixtures/text-cli.mjs'

async function pipe(directory, request, env = process.env) {
  const child = spawn(process.execPath, ['src/tray-setup.mjs', directory], { windowsHide: true, env })
  let output = '', error = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { error += chunk })
  child.stdin.end(JSON.stringify(request))
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
  assert.equal(error, '')
  return JSON.parse(output)
}

test('reading the basic settings client never starts a host or creates a profile', async t => {
  const f = await textFixture(t)
  assert.deepEqual(await pipe(f.directory, { action: 'load' }), { status: 'unknown' })
  assert.equal(existsSync(f.store), false)
})

test('native settings saves a separate tray marker and requires a fresh confirmation to translate', async t => {
  const f = await textFixture(t)
  await f.configure()
  const app = await f.start()
  const { view } = await pipe(f.directory, { action: 'load' })
  assert.match(view.selection, /local/)
  assert.equal(view.progress, 'pending')
  assert.ok(!JSON.stringify(view).includes('IVORAIGE_TEXT_TEST'))
  const sample = { action: 'sample', version: view.version }
  assert.equal((await traySetup(f.directory, sample)).status, 'invalid')
  const save = { action: 'save', version: view.version, locale: 'zh', languages: { source: 'zh-CN', target: 'ja' } }
  assert.equal((await traySetup(f.directory, save)).status, 'invalid')
  const staleInstall = await pipe(f.directory, { ...save, confirmed: true },
    { ...process.env, IVORAIGE_INSTALL_STATE: '{}' })
  assert.deepEqual(staleInstall, { status: 'installation-changed' })
  assert.equal((await app.operations.invoke('getFirstRun')).progress.tray, 'pending')
  const saved = await pipe(f.directory, { ...save, confirmed: true })
  assert.equal(saved.status, 'saved')
  assert.equal(saved.view.progress, 'complete')
  assert.equal(saved.view.sample, '下午三点发车。')
  const stale = await traySetup(f.directory, { ...sample, confirmed: true })
  assert.equal(stale.status, 'changed')
  assert.equal(f.requests.length, 0)
  const result = await pipe(f.directory, { ...sample, version: saved.view.version, confirmed: true })
  assert.deepEqual(result, { status: 'translated', translation: '译 下午三点发车。' })
  assert.equal(f.requests.length, 1)
  const { progress } = await app.operations.invoke('getFirstRun')
  assert.equal(progress.translated, true)
  assert.equal(progress.cli, 'pending')
  assert.equal(progress.setup, 'welcome')
  assert.equal((await traySetup(f.directory, { action: 'skip', version: saved.view.version })).status, 'skipped')
  assert.equal((await app.operations.invoke('getFirstRun')).progress.tray, 'complete')
})

test('native service setup rechecks the owner, keeps secrets out of the reply and sends no text', async t => {
  const f = await textFixture(t)
  await f.start()
  const run = request => traySetup(f.directory, request)
  const { view } = await run({ action: 'load' })
  assert.equal(view.sample, '')
  const skip = await run({ action: 'skip', version: view.version })
  assert.equal(skip.status, 'skipped')
  assert.equal((await run({ action: 'load' })).view.progress, 'skipped')
  const service = { key: 'provider/ollama', model: 'test-local', secret: 'dummy-value-only' }
  const save = { action: 'save', confirmed: true, locale: null, languages: view.languages, service, version: view.version }
  await f.close()
  const app = await f.start()
  const stale = await run(save)
  assert.equal(stale.status, 'changed')
  assert.equal((await app.settings.get()).savedModels.length, 0)
  const local = await pipe(f.directory, { ...save, version: stale.view.version })
  assert.equal(local.status, 'saved')
  assert.ok(!JSON.stringify(local).includes(service.secret))
  const preset = view.services.find(item => item.kind === 'public')
  const result = await run({ ...save, service: { key: preset.key }, version: local.view.version })
  assert.equal(result.status, 'saved')
  assert.match(result.view.selection, /Index-Translate/)
  assert.deepEqual(app.records.listTasks(), [])
  assert.deepEqual(f.requests, [])
})

test('native setup reports an echoed source without completing the first translation', async t => {
  const f = await textFixture(t)
  await f.configure()
  f.respond(({ sourceText }) => sourceText)
  const app = await f.start()
  const { view } = await traySetup(f.directory, { action: 'load' })
  const result = await traySetup(f.directory, { action: 'sample', confirmed: true, version: view.version })
  assert.equal(result.status, 'unchanged')
  assert.equal(f.requests.length, 1)
  assert.equal((await app.operations.invoke('getFirstRun')).progress.translated, false)
})

test('closing the private settings pipe leaves an admitted translation readable without resending', async t => {
  const f = await textFixture(t)
  await f.configure()
  const app = await f.start()
  const { view } = await traySetup(f.directory, { action: 'load' })
  const pending = Promise.withResolvers()
  f.respond(async () => { await pending.promise; return '下午三点发车。' })
  const child = spawn(process.execPath, ['src/tray-setup.mjs', f.directory], { windowsHide: true })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  child.stdin.end(JSON.stringify({ action: 'sample', confirmed: true, version: view.version, reportTask: true }))
  try {
    const imported = JSON.parse((await lines.next()).value)
    const expected = JSON.parse((await lines.next()).value)
    const task = JSON.parse((await lines.next()).value)
    assert.deepEqual(expected, { status: 'submitting', taskId: task.taskId, kind: 'translate' })
    assert.equal(imported.kind, 'import')
    assert.deepEqual(Object.keys(task).sort(), ['kind', 'status', 'taskId'])
    assert.equal(task.status, 'admitted')
    assert.equal(task.kind, 'translate')
    assert.ok(app.records.getTask(task.taskId))
    child.kill()
    await closed
    pending.resolve()
    const result = await pipe(f.directory, { action: 'result', taskId: task.taskId })
    assert.deepEqual(result, { status: 'translated', translation: '下午三点发车。' })
    assert.equal(f.requests.length, 1)
    assert.equal(app.records.listTasks().filter(item => item.kind === 'translate').length, 1)
    assert.equal((await pipe(f.directory, { action: 'result', taskId: 'invalid --value' })).status, 'invalid')
  } finally {
    pending.resolve()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
})

test('stopping the tray client before the translation receipt still identifies the original task', async t => {
  const f = await textFixture(t)
  await f.configure()
  const app = await f.start()
  const { view } = await traySetup(f.directory, { action: 'load' })
  const admitted = Promise.withResolvers(), complete = Promise.withResolvers()
  const invoke = app.operations.invoke.bind(app.operations)
  const intercept = t.mock.method(app.operations, 'invoke', async (op, ...args) => {
    const reply = await invoke(op, ...args)
    if (op === 'translate') {
      admitted.resolve(app.records.getTask(reply.taskId))
      await complete.promise
    }
    return reply
  })
  const controller = new AbortController()
  try {
    const request = traySetup(f.directory, { action: 'sample', confirmed: true, version: view.version },
      { signal: controller.signal })
    const original = await Promise.race([admitted.promise, request.then(() => assert.fail('no receipt intercepted'))])
    controller.abort()
    const stopped = await request
    assert.equal(stopped.taskId, original.id)
    assert.equal(stopped.kind, 'translate')
    assert.equal(stopped.unconfirmed, true)
    complete.resolve()
    assert.equal((await pipe(f.directory, { action: 'result', taskId: stopped.taskId })).status, 'translated')
    assert.equal(f.requests.length, 1)
    assert.equal(app.records.listTasks().filter(item => item.kind === 'translate').length, 1)
  } finally {
    complete.resolve()
    intercept.mock.restore()
  }
})

test('native setup reopens and finishes the same interrupted connection only after confirmation', async t => {
  const f = await textFixture(t)
  let app = await f.start()
  const run = request => pipe(f.directory, request)
  const { view } = await run({ action: 'load' })
  const service = { key: 'provider/ollama', model: 'llama3.2', secret: 'test-only-never-echo' }
  const save = { action: 'save', confirmed: true, version: view.version, locale: view.locale, languages: view.languages, service }
  const fail = t.mock.method(app.ctx.credentials, 'set', () => { throw new Error('offline') })
  const interrupted = await run(save)
  fail.mock.restore()
  assert.equal(interrupted.status, 'failed')
  assert.deepEqual(interrupted.writes, ['connection'])
  assert.doesNotMatch(JSON.stringify(interrupted), /test-only-never-echo|IVORAIGE_[A-Z0-9]{32}/)
  const [id] = Object.keys((await app.settings.get()).routes)
  const repair = interrupted.view.services.find(item => item.kind === 'repair')
  assert.ok(repair)
  assert.ok(repair.shortLabel)
  assert.equal(interrupted.repairName, repair.shortLabel)
  assert.match(repair.label, /127\.0\.0\.1:11434/)
  assert.ok(repair.label.includes(service.model))
  assert.ok(repair.label.includes(id.slice('ivoraige-connection-'.length, 'ivoraige-connection-'.length + 8)))
  await f.close()
  app = await f.start()
  const fresh = await run({ action: 'load' })
  assert.deepEqual(fresh.view.services.find(item => item.kind === 'repair'), repair)
  const retry = { ...save, version: fresh.view.version, service: { key: repair.key, secret: '' } }
  assert.equal((await run({ ...retry, confirmed: false })).status, 'invalid')
  assert.equal((await run({ ...retry, version: interrupted.view.version })).status, 'changed')
  const duplicate = await run({ ...retry, service })
  assert.equal(duplicate.status, 'failed')
  assert.equal(duplicate.repairName, repair.shortLabel)
  assert.equal((await app.settings.get()).credentials[id].configured, false)
  const saved = await run(retry)
  assert.equal(saved.status, 'saved')
  assert.equal(saved.view.services.some(item => item.kind === 'repair'), false)
  const after = await app.settings.get()
  assert.deepEqual(Object.keys(after.routes), [id])
  assert.equal(after.selected.provider, id)
  assert.equal(after.credentials[id].configured, true)
  assert.deepEqual(app.records.listTasks(), [])
  assert.deepEqual(f.requests, [])
})
