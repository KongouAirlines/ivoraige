// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { existsSync } from 'node:fs'
import { execute, textFixture } from './fixtures/text-cli.mjs'
import { activeService, readSetup, saveSetup, setupSamples } from '../src/setup-service.mjs'
import { translationLanguages } from '../src/translation-languages.mjs'

async function terminal(f, answers) {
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

test('short help and noninteractive setup never boot the host or wait for input', async t => {
  const f = await textFixture(t)
  const short = await f.cli([])
  assert.match(short.stdout, /ivoraige setup/)
  assert.match(short.stdout, /ivoraige web/)
  assert.ok(short.stdout.length < (await execute(['help'])).stdout.length)
  const pipe = new PassThrough()
  const r = await f.cli(['setup'], pipe)
  assert.equal(r.code, 2)
  assert.match(r.stderr, /settings --set JSON/)
  assert.equal(r.stdout, '')
  const json = await f.cli(['setup', '--json'], pipe)
  assert.equal(JSON.parse(json.stdout).error.code, 'INVALID_ARGUMENT')
  assert.equal((await f.cli(['setup', '--help'], pipe)).code, 0)
  assert.equal(existsSync(f.store), false)
  assert.equal(pipe.listenerCount('data'), 0)
  assert.deepEqual(Object.keys(setupSamples), translationLanguages.map(([code]) => code))
})

test('back, cancel, EOF and skip leave drafts untouched and never send a sample', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  const snapshot = () => readSetup((id, params) => app.operations.invoke(id, params))
  const before = await snapshot()
  const canceled = await terminal(f, ['en', 'ja', '/back', 'fr', 'fr', 'en', '1', 'n'])
  assert.equal(canceled.code, 0)
  assert.match(canceled.log, /fr → en/)
  assert.ok(canceled.log.includes(f.directory))
  assert.equal((await terminal(f, ['zh', undefined])).code, 5)
  assert.equal((await terminal(f, [null])).code, 5)
  assert.deepEqual(await snapshot(), before)
  assert.equal((await terminal(f, ['zh', 'ja', '/skip'])).code, 0)
  const skipped = await snapshot()
  assert.equal(skipped.progress.cli, 'skipped')
  assert.equal(skipped.progress.setup, 'welcome')
  assert.equal(skipped.locale, before.locale)
  assert.deepEqual(skipped.settings, before.settings)
  assert.deepEqual(app.records.listTasks(), [])
})

test('empty profile saves languages alone or opts into Index without a generation', async t => {
  const f = await textFixture(t)
  const first = await terminal(f, ['zh', 'zh-CN', '', '', 'y'])
  assert.equal(first.code, 0)
  assert.match(first.log, /设置已保存/)
  assert.equal(first.stdout, '')
  const select = await terminal(f, ['', '', '', '1', 'y', ''])
  assert.equal(select.code, 0)
  assert.match(select.log, /下午三点发车。.*en.*bilibili/)
  assert.equal(select.stdout, '')
  const app = await f.start()
  assert.equal((await terminal(f, ['/skip'])).code, 0)
  const saved = await readSetup((id, params) => app.operations.invoke(id, params))
  assert.equal(saved.progress.cli, 'complete')
  assert.equal(saved.locale, 'zh')
  assert.deepEqual(saved.languages, { source: 'zh-CN', target: 'en' })
  assert.equal(saved.settings.selected.model, 'Index-Translate-35B-A3B')
  assert.deepEqual(app.records.listTasks(), [])
})

test('private preset credentials are hidden, discarded on back, and stored separately', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  const key = 'test-only-paste-value-111'
  const draft = ['en', '', '', 'deepseek', '', key]
  const canceled = await terminal(f, [...draft, '/back', '/skip'])
  assert.equal(canceled.code, 0)
  assert.ok(!canceled.log.includes(key))
  assert.deepEqual((await app.settings.get()).routes, {})
  for (const preset of ['deepseek', 'ollama']) {
    const r = await terminal(f, ['en', '', '', preset, '', preset === 'ollama' ? '' : key, 'yes', 'n'])
    assert.ok(!(r.log + r.stdout).includes(key))
    assert.equal(r.code, 0, r.log)
    const settings = await app.settings.get()
    const ref = activeService(settings).ref
    assert.equal(settings.credentials[ref.connectionId].configured, true)
    assert.match(settings.routes[ref.connectionId].apiKeyEnv, /^IVORAIGE_[A-F0-9]{32}$/)
    assert.ok(!JSON.stringify(settings).includes(key))
  }
  assert.equal((await app.settings.get()).savedModels.length, 2)
  assert.deepEqual(app.records.listTasks(), [])
})

test('attached owner reuses the active route and asks separately before one direct sample', async t => {
  const f = await textFixture(t)
  await f.configure()
  const app = await f.start()
  const previous = await app.settings.get()
  assert.equal((await terminal(f, ['en', '', '', '', 'y', ''])).code, 0)
  assert.deepEqual(f.requests, [])
  const trial = await terminal(f, ['', '', '', '1', 'y', 'yes'])
  assert.equal(trial.code, 0, trial.log)
  assert.match(trial.log, /The afternoon train leaves at three.*zh-CN.*local/)
  assert.equal(trial.stdout, '译 ' + setupSamples.en + '\n')
  assert.equal(f.requests.length, 1)
  assert.deepEqual(await app.settings.get(), previous)
  assert.equal((await app.operations.invoke('getFirstRun')).progress.translated, true)
  f.respond(() => '')
  const failed = await terminal(f, ['', 'ja', '', '', 'y', 'y'])
  assert.notEqual(failed.code, 0)
  assert.equal(failed.stdout, '')
  assert.match(failed.log, /Settings saved/)
  assert.equal((await app.operations.invoke('getTranslationEntry')).preference.languages.source, 'ja')
})

test('setup detects changes and never replaces a selection or marks a partial save complete', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  const invoke = (id, params) => app.operations.invoke(id, params)
  const first = await readSetup(invoke)
  await invoke('updateInterfaceLocale', { preference: 'zh' })
  await assert.rejects(saveSetup(invoke, first, { ...first, locale: 'en' }, 'cli'), { code: 'CONFLICT' })
  const current = await readSetup(invoke)
  const fail = (id, p) => id === 'setCredential' ? Promise.reject(new Error('unavailable')) : invoke(id, p)
  await assert.rejects(saveSetup(fail, current, { ...current, locale: 'en',
    service: { key: 'provider/ollama', model: 'llama3.2' } }, 'cli'), /unavailable/)
  const after = await readSetup(invoke)
  assert.equal(after.progress.cli, 'pending')
  assert.equal(after.settings.selected, null)
  assert.equal(after.locale, 'zh')
})

test('a concurrent edit reopens review and a later failure never replays the key', async t => {
  const f = await textFixture(t)
  const app = await f.start()
  let reads = 0, writes = 0
  const invoke = async (id, params) => {
    if (id === 'getInterfaceLocale' && ++reads === 2) await app.operations.invoke('updateInterfaceLocale', { preference: 'zh' })
    if (id === 'setCredential') writes++
    if (id === 'updateSettings' && params.selectOnly) throw new Error('denied')
    return app.operations.invoke(id, params)
  }
  const wrapped = { cli: (args, stdin, io) => execute(args, stdin, { ...io, app: { cli: { invoke } } }) }
  const result = await terminal(wrapped, ['en', '', '', 'deepseek', '', 'masked-test-only', 'y', 'y'])
  assert.equal(result.code, 4)
  assert.match(result.log, /Currently saved  zh/)
  assert.match(result.log, /Review again/)
  assert.match(result.log, /Connection saved/)
  assert.match(result.log, /Key saved/)
  assert.equal(writes, 1)
  assert.ok(!result.log.includes('masked-test-only'))
  assert.equal((await app.settings.get()).selected, null)
})
