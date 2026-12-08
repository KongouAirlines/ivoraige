import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from '../src/app.mjs'
import { serve } from './fixtures/owner-http.mjs'

test('translation entry preference persists across Owner origins and remains independent of formal model edits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-translation-entry-'))
  const settingsDir = join(directory, 'settings')
  const options = { store: join(directory, 'records.sqlite'), settingsDir }
  let app, listener
  t.after(async () => {
    await listener?.close()
    await app?.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  async function open() {
    app = await createApp(options)
    listener = await serve(app, { port: 0, mcp: false })
  }
  async function close() {
    await listener.close()
    listener = null
    await app.dispose()
    app = null
  }
  const config = join(settingsDir, 'cordis.yml')
  const request = async (body, status = 200) => {
    const response = await fetch(listener.url + '/api/settings/translation-entry', body === undefined ? {} : {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    assert.equal(response.status, status, JSON.stringify(body))
    return (await response.json()).preference
  }

  await open()
  await close()
  // Simulate a profile written before this setting was contributed.
  const bundle = join(settingsDir, 'node_modules', 'ivoraige-model-settings', 'cordis.patch.yml')
  const oldBundle = JSON.parse(await readFile(bundle, 'utf8')).filter(step =>
    !step.insert?.some(item => item.id === 'ivoraige-translation-entry'))
  await writeFile(bundle, JSON.stringify(oldBundle) + '\n')
  await open()
  const beforeRead = await readFile(config, 'utf8')
  const defaultLanguages = { source: 'en', target: 'zh-CN' }
  const languages = { source: 'ja', target: 'fr' }
  assert.deepEqual(await request(), { mode: 'remember', fixed: null, last: null, languages: defaultLanguages })
  assert.equal(await readFile(config, 'utf8'), beforeRead)
  const availability = await app.operations.invoke('capabilities')
  for (const id of ['getTranslationEntry', 'updateTranslationEntry']) {
    assert.equal(availability.operations.find(op => op.id === id)?.available, true)
  }

  const capacity = { api: 'openai-completions', contextWindow: 8192, maxTokens: 512 }
  await app.settings.update({ ...capacity, provider: 'local-one', model: 'same',
    baseURL: 'http://127.0.0.1:9901/v1' })
  const saved = await app.settings.update({ ...capacity, provider: 'local-two', model: 'same', select: false,
    baseURL: 'http://127.0.0.1:9902/v1',
  })
  const fixed = { connectionId: 'local-two', model: 'same' }
  const last = { connectionId: 'local-one', model: 'same' }
  await Promise.all([request({ mode: 'fixed', fixed }), request({ last }), request({ languages })])
  assert.deepEqual(await request(), { mode: 'fixed', fixed, last, languages })
  assert.deepEqual((await app.settings.get()).revisions, saved.revisions)
  assert.deepEqual(app.settings.resolve(), saved.selected)
  await close()
  await open()
  assert.deepEqual(await request(), { mode: 'fixed', fixed, last, languages })
  await request({ mode: 'remember' })
  assert.deepEqual(await request(), { mode: 'remember', fixed, last, languages })
  const { blockers, revisions } = await app.settings.referenceImpact({ connectionId: fixed.connectionId })
  assert.deepEqual(blockers, [])
  await app.settings.removeReference({ connectionId: fixed.connectionId, routesRevision: revisions.routes,
    selectedRevision: revisions.selected })
  assert.deepEqual(await request(), { mode: 'remember', fixed, last, languages },
    'the unavailable identity is retained, not silently replaced or used to pin a route')
  for (const invalid of [{ source: 'ja', target: 'ja' }, { source: 'xx', target: 'fr' }])
    await request({ languages: invalid }, 400)
  assert.deepEqual(await request({ fixed: null, last: null }), { mode: 'remember', fixed: null, last: null, languages })
})
