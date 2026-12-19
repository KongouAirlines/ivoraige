// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, until } from './fixtures/paired-workbench.mjs'

const progress = f => f.app.ctx.get('ivoraige.firstRun').get()
const scene = (page, step) => until(() => page.doc.querySelector('.setup-scene[data-step="' + step + '"]'), step)
const click = async (page, selector) => (await until(() => page.doc.querySelector(selector + ':not(:disabled)'), selector)).click()
const next = page => click(page, '[data-setup-next]')
const finished = page => until(() => page.doc.querySelector('.welcome-work:not([inert])') &&
  !page.doc.querySelector('.setup-loading, .setup-scene[data-step]'))
const choose = async (page, selector, value) => {
  const select = await until(() => page.doc.querySelector(selector + ':not(:disabled)'), selector)
  select.value = value
  select.dispatchEvent(new page.window.Event('change', { bubbles: true }))
}
const open = f => f.mount('', { bootstrap: true })

test('the same globe follows real language choices, skips unavailable desktop settings and returns to home', async t => {
  const f = await fixture(t, { settings: true })
  const a = open(f)
  await scene(a, 'welcome')
  assert.equal(a.doc.querySelector('#setup-heading').textContent, '你好。')
  assert.ok(a.doc.querySelector('.sidebar[inert]'))
  await next(a)
  await scene(a, 'locale')
  const globe = a.doc.querySelector('.language-globe')
  assert.ok(globe.querySelector('text[lang="en"][data-pick]'))
  assert.equal(globe.querySelector('text[lang="fr"][data-pick]'), null)
  await choose(a, '.setup-controls select', 'en')
  await until(() => a.doc.documentElement.lang === 'en')
  assert.equal(globe.querySelector('[data-accent="0"]').getAttribute('lang'), 'en')
  await next(a)
  await scene(a, 'direction')
  await choose(a, '[data-language="target"] select', 'ja')
  await until(() => globe.querySelector('[data-accent="1"]').getAttribute('lang') === 'ja')
  await click(a, '.setup-direction button')
  await until(() => globe.querySelector('[data-accent="0"]').getAttribute('lang') === 'ja')
  await next(a)
  await scene(a, 'invite')
  assert.equal(a.doc.querySelector('[data-preference]'), null)
  await click(a, '[data-tour-decline]')
  await finished(a)
  assert.equal(globe, a.doc.querySelector('.language-globe'))
  assert.equal(progress(f).setup, 'complete')
  assert.equal(progress(f).tour, 'skipped')
  assert.equal(progress(f).translated, false)
  const { preference } = await f.app.operations.invoke('getTranslationEntry')
  assert.deepEqual(preference.languages, { source: 'ja', target: 'en' })
  const b = f.mount('')
  await finished(b)
  await until(() => b.doc.querySelector('[data-check="setup"][data-done="true"]'))
  assert.ok(!f.writes.some(url => url.includes('modelconfig') || url.includes('translate')))
  assert.deepEqual(f.imports, [])
})

test('a second tab stays usable, a closed tab releases its step and skipping never completes the tour', async t => {
  const f = await fixture(t, { settings: true })
  const a = open(f)
  await scene(a, 'welcome')
  await next(a)
  await scene(a, 'locale')
  const b = f.mount('')
  await finished(b)
  await click(b, '[data-check=setup] button')
  await until(() => b.doc.querySelector('.getting-started [role="status"]'))
  assert.equal(b.doc.querySelector('.setup-scene[data-step]'), null)
  a.window.dispatchEvent(new a.window.Event('pagehide'))
  await until(() => !progress(f).busy)
  a.close()
  await click(b, '[data-check=setup] button')
  await scene(b, 'locale')
  await click(b, '[data-setup-skip]')
  await finished(b)
  assert.equal(progress(f).setup, 'skipped')
  assert.equal(progress(f).tour, 'pending')
  const reopened = f.mount('')
  await finished(reopened)
  await click(reopened, '[data-check=setup] button')
  await scene(reopened, 'welcome')
  reopened.doc.querySelector('#setup-heading').dispatchEvent(new reopened.window.KeyboardEvent('keydown',
    { key: 'Escape', bubbles: true }))
  await finished(reopened)
  assert.deepEqual(f.app.records.listTasks(), [])
})

test('the startup step only offers installed entries and writes a single explicit shell choice', async t => {
  const f = await fixture(t, { settings: true })
  const prefs = { desktop: false, web: true, startup: 'web', login: false, autoHost: true }
  const changes = []
  f.app.host.desktopPreferences = async command => {
    if (command) { changes.push(command); prefs.startup = command[0] }
    return prefs
  }
  const a = f.mount('', { bootstrap: true,
    beforeMount(window) { window.localStorage.setItem('ivoraige.language-globe', 'off') } })
  await scene(a, 'welcome')
  await next(a)
  await scene(a, 'locale')
  assert.equal(a.doc.querySelector('.language-globe'), null)
  await next(a)
  await scene(a, 'direction')
  await next(a)
  await scene(a, 'startup')
  assert.deepEqual(changes, [])
  assert.deepEqual([...a.doc.querySelectorAll('[data-preference=startup] option')].map(item => item.value), ['web', 'tray'])
  assert.equal(a.doc.querySelector('[data-preference=hide]'), null)
  await choose(a, '[data-preference=startup]', 'tray')
  await until(() => a.doc.querySelector('[data-preference=autoHost]'))
  assert.deepEqual(changes, [['tray', '1']])
  await click(a, '.setup-tools button')
  await scene(a, 'direction')
  await click(a, '[data-setup-skip]')
  await finished(a)
})

test('direct links, settings windows and pending tasks do not claim the introduction', async t => {
  const f = await fixture(t, { settings: true })
  f.app.tasks.scheduling = true
  const { taskId } = await f.app.operations.invoke('importDocument', { format: 'txt', language: 'en',
    contentBase64: Buffer.from('A pending import.').toString('base64'), background: true })
  const a = open(f)
  await finished(a)
  await until(() => a.doc.querySelector('[data-check=setup]'))
  assert.equal(progress(f).busy, false)
  const b = f.mount('?view=desktop-settings#/settings/appearance')
  await until(() => b.doc.querySelector('.appearance-settings'))
  const c = f.mount('#/tasks/' + taskId)
  await until(() => c.doc.querySelector('.task-detail'))
  for (const page of [b, c]) assert.ok(!page.reads.includes('/api/settings/first-run'))
  assert.equal(progress(f).setup, 'welcome')
  assert.ok(!f.writes.includes('/api/settings/first-run'))
})

test('a failed direction update keeps the saved locale and permits an explicit reread without replay', async t => {
  const f = await fixture(t, { settings: true })
  let reject = true
  const a = f.mount('', { bootstrap: true, beforeFetch(path, options) {
    if (reject && path === '/api/settings/translation-entry' && options.method === 'PATCH') {
      reject = false
      throw new Error('disconnected')
    }
  } })
  await scene(a, 'welcome')
  await next(a)
  await scene(a, 'locale')
  await choose(a, '.setup-controls select', 'en')
  await until(() => a.doc.documentElement.lang === 'en')
  await next(a)
  await scene(a, 'direction')
  await choose(a, '[data-language="target"] select', 'ko')
  await until(() => a.doc.querySelector('.setup-controls [role=alert]'))
  assert.ok(a.doc.querySelector('[data-setup-next]').disabled)
  await click(a, '.setup-controls [role=alert] button')
  await until(() => a.doc.querySelector('[data-setup-next]:not(:disabled)'))
  assert.equal(a.doc.querySelector('[data-language=target] select').value, 'zh-CN')
  assert.equal(f.writes.filter(url => url === '/api/settings/translation-entry').length, 1)
  assert.equal((await f.app.operations.invoke('getInterfaceLocale')).preference, 'en')
  await click(a, '[data-setup-skip]')
  await finished(a)
})

test('abrupt closure of a live workbench hands the setup to another view without an unload request', async t => {
  const f = await fixture(t, { settings: true })
  let associated = false
  const page = f.mount('', { bootstrap: true, liveEvents: true, beforeFetch(path, options) {
    if (path === '/api/settings/first-run' && options.method === 'PATCH') {
      const body = JSON.parse(options.body)
      if (body.action === 'claim' && body.subscriptionId) associated = true
    }
  } })
  await scene(page, 'welcome')
  await until(() => associated)
  await next(page)
  await scene(page, 'locale')
  page.close()
  await until(() => !progress(f).busy)
  const other = f.mount('')
  await scene(other, 'locale')
  await click(other, '[data-setup-skip]')
  await finished(other)
})
