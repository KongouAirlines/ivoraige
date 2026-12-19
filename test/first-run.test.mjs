import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../src/app.mjs'
import { textFixture } from './fixtures/text-cli.mjs'
import { defaultServiceState, initialTranslationModel, selectSavedService } from '../src/translation-selection.mjs'
import { serve } from './fixtures/owner-http.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-first-run-'))
  const options = { settingsDir: join(root, 'profile'), store: join(root, 'store.sqlite') }
  let app, server
  async function open() {
    app = await createApp(options)
    server = await serve(app, { port: 0, mcp: false })
  }
  async function close() {
    await server?.close()
    await app?.dispose()
  }
  t.after(async () => { await close(); await rm(root, { recursive: true, force: true }) })
  await open()
  async function request(body, status = 200) {
    const response = await fetch(server.url + '/api/settings/first-run', body && {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result.progress
  }
  return { request, get app() { return app }, async restart() { await close(); await open() },
    readProfile: () => readFile(join(options.settingsDir, 'cordis.yml'), 'utf8') }
}

test('entry progress survives changing origins, not a change of data directory or a stale writer', async t => {
  const a = await fixture(t)
  const b = await fixture(t)
  const before = await a.readProfile()
  const { revision, ...rest } = await a.request()
  assert.deepEqual(rest, { setup: 'welcome', tour: 'pending', checklist: 'expanded',
    cli: 'pending', tray: 'pending', translated: false, busy: false })
  const windowId = randomUUID()
  assert.equal((await a.request({ action: 'claim', windowId })).busy, true)
  assert.equal(await a.readProfile(), before)
  const command = { action: 'save', revision, changes: { cli: 'complete' } }
  const cli = await a.request(command)
  assert.equal(cli.setup, 'welcome')
  assert.equal(cli.tour, 'pending')
  assert.equal(cli.translated, false)
  await a.request({ ...command, changes: { tray: 'skipped' } }, 409)
  await a.request({ ...command, revision: cli.revision, changes: { setup: 'skipped' } }, 409)
  const saved = await a.request({ ...command, windowId, revision: cli.revision,
    changes: { setup: 'skipped', tour: 'skipped', tray: 'skipped', checklist: 'hidden' } })
  assert.equal(saved.translated, false)
  assert.equal((await a.request({ action: 'renew', windowId })).revision, saved.revision)
  assert.ok(!(await a.readProfile()).includes(windowId))
  assert.equal((await b.request()).busy, false)
  assert.equal((await b.request()).cli, 'pending')
  await a.restart()
  const resumed = await a.request()
  assert.equal(resumed.busy, false)
  assert.equal(resumed.setup, 'skipped')
  assert.equal(resumed.checklist, 'hidden')
  assert.equal(resumed.tray, 'skipped')
  assert.equal(resumed.cli, 'complete')
  await a.request({ ...command, revision: saved.revision }, 409)
  for (const changes of [{ translated: true }, { key: 'secret' }, { setup: 'bogus' }, {}])
    await a.request({ ...command, revision: resumed.revision, changes }, 400)
})

test('only one live window can present the tour and old windows cannot release a later lease', async t => {
  const { app } = await fixture(t)
  const ids = [randomUUID(), randomUUID()]
  const update = (action, windowId) => app.operations.invoke('updateFirstRun', { action, windowId })
  const attempts = await Promise.allSettled(ids.map(id => update('claim', id)))
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1)
  assert.equal(attempts.find(a => a.status === 'rejected').reason.code, 'CONFLICT')
  const winner = attempts.findIndex(a => a.status === 'fulfilled')
  const active = ids[winner], other = ids[1 - winner]
  const { progress } = attempts[winner].value
  const save = (windowId, tour) => app.operations.invoke('updateFirstRun',
    { action: 'save', windowId, revision: progress.revision, changes: { tour } })
  await assert.rejects(save(other, 'complete'), { code: 'CONFLICT' })
  const writes = await Promise.allSettled([save(active, 'sidebar'), save(active, 'models')])
  assert.equal(writes.filter(a => a.status === 'fulfilled').length, 1)
  assert.equal(writes.find(a => a.status === 'rejected').reason.code, 'CONFLICT')
  app.ctx.get('ivoraige.firstRun').lease.expires = Date.now() - 1
  await assert.rejects(update('renew', active), { code: 'CONFLICT' })
  await update('claim', other)
  assert.equal((await update('release', active)).progress.busy, true)
  assert.equal((await update('release', other)).progress.busy, false)
})

test('setup distinguishes missing settings, stale defaults and same-name saved services', async t => {
  const { app, request } = await fixture(t)
  const read = async () => (await app.operations.invoke('getSettings')).settings
  const save = p => app.operations.invoke('updateSettings', p)
  assert.equal(defaultServiceState(null), 'unavailable')
  assert.equal(defaultServiceState(await read()), 'unset')
  for (const [index, provider] of ['left', 'right'].entries()) {
    await save({ provider, model: 'same', baseURL: 'http://127.0.0.1:' + (9900 + index) + '/v1',
      api: 'openai-completions', contextWindow: 8192, maxTokens: 512, select: false })
  }
  const settings = await read()
  assert.equal(defaultServiceState(settings), 'unset')
  const ref = connectionId => ({ connectionId, model: 'same' })
  const inputs = ['left', 'right'].map(id => selectSavedService(settings, ref(id)))
  await save(inputs[1])
  await assert.rejects(save(inputs[0]), { code: 'CONFLICT' })
  const selected = await read()
  assert.equal(defaultServiceState(selected), 'selected')
  assert.equal(defaultServiceState({ ...selected, routes: {} }), 'missing')
  assert.equal(selectSavedService(selected, ref('gone')), null)
  assert.deepEqual(initialTranslationModel(selected, { mode: 'fixed', fixed: ref('left') }, true), ref('left'))
  assert.equal(initialTranslationModel(selected, { mode: 'remember', last: ref('gone') }, true), null)
  assert.deepEqual(initialTranslationModel(selected, { mode: 'remember' }, true), ref('right'))
  const progress = await request()
  assert.equal(progress.translated, false)
  assert.doesNotMatch(JSON.stringify(progress), /same|127\.0\.0|left|right/)
  const { document } = await app.records.importDocument({ format: 'txt', content: '42' }, { language: 'en' })
  const { taskId } = await app.operations.invoke('translate', { docId: document.id, mode: 'direct', targetLang: 'zh-CN' })
  assert.equal((await app.tasks.wait(taskId)).state, 'succeeded')
  assert.equal((await request()).translated, false)
})

test('first-run operations are unavailable on an unconfigured parse-only kernel', async t => {
  const app = await createApp()
  t.after(() => app.dispose())
  const { operations } = await app.operations.invoke('capabilities')
  assert.equal(operations.find(row => row.id === 'getFirstRun').available, false)
  await assert.rejects(app.operations.invoke('getFirstRun'), { code: 'COMPONENT_MISSING' })
})

test('closing a paired subscription frees only its own lease, even if pagehide cannot write', async t => {
  const f = await fixture(t)
  const app = f.app, windowId = randomUUID()
  const claim = session => f.request({ action: 'claim', windowId, subscriptionId: session.ready.subscriptionId })
  const old = app.events.subscribe({}, { owner: true })
  const fresh = app.events.subscribe({}, { owner: true })
  const unpaired = app.events.subscribe()
  await f.request({ action: 'claim', windowId, subscriptionId: unpaired.ready.subscriptionId }, 409)
  assert.equal((await claim(old)).busy, true)
  assert.equal((await claim(fresh)).busy, true)
  old.close()
  assert.equal((await f.request({ action: 'renew', windowId })).busy, true)
  fresh.close()
  assert.equal((await f.request()).busy, false)
  const next = randomUUID()
  assert.equal((await f.request({ action: 'claim', windowId: next })).busy, true)
  assert.equal((await f.request({ action: 'release', windowId })).busy, true)
  await f.request({ action: 'renew', windowId }, 409)
  unpaired.close()
})

test('ordinary text request IDs prevent concurrent admission and survive a new owner', async t => {
  const f = await textFixture(t)
  await f.configure()
  let app = await f.start()
  const submit = (op, input) => app.operations.invoke(op, input)
  const importParams = { origin: 'manual', format: 'txt', language: 'en', requestId: randomUUID(),
    contentBase64: Buffer.from('Keep only one.').toString('base64') }
  const once = async (op, body) => {
    const all = await Promise.allSettled([submit(op, body), submit(op, body)])
    const accepted = all.find(result => result.status === 'fulfilled')?.value
    const rejected = all.find(result => result.status === 'rejected')?.reason
    assert.ok(accepted?.taskId)
    assert.equal(rejected?.code, 'CONFLICT')
    assert.equal(rejected.details.taskId, accepted.taskId)
    return accepted
  }
  await assert.rejects(submit('importDocument', { ...importParams, requestId: 'bad' }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(submit('importDocument', { ...importParams, origin: 'mcp' }), { code: 'INVALID_ARGUMENT' })
  const doc = await once('importDocument', importParams)
  const translation = { mode: 'direct', docId: doc.document.id, targetLang: 'zh-CN', requestId: randomUUID() }
  const result = await once('translate', translation)
  assert.equal((await app.tasks.wait(result.taskId)).state, 'succeeded')
  await f.close()
  app = await f.start()
  await assert.rejects(submit('importDocument', importParams), e => e.code === 'CONFLICT' && e.details.taskId === doc.taskId)
  await assert.rejects(submit('translate', { ...translation, routesRevision: 999999 }),
    e => e.code === 'CONFLICT' && e.details.taskId === result.taskId)
  assert.equal(app.records.listDocuments().length, 1)
  assert.equal(app.records.listTasks().length, 2)
  assert.equal(f.requests.length, 1)
})
