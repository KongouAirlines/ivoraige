// SPDX-License-Identifier: MIT
import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, until } from './fixtures/paired-workbench.mjs'
import { textFixture } from './fixtures/text-cli.mjs'
import { setupSamples } from '../src/setup-samples.mjs'
import { closedFrame, interpolateFrame, openFrame, tourMask, tourPosition } from '../web/tour-position.mjs'

const progress = f => f.app.ctx.get('ivoraige.firstRun').get()
const read = (page, selector) => page.doc.querySelector(selector)
const find = (page, selector) => until(() => read(page, selector), selector)
const click = async (page, selector) => (await find(page, selector + ':not(:disabled)')).click()
const next = page => click(page, '[data-tour-next]')
const step = (page, name) => find(page, '[data-tour=' + name + '] .tour-panel[data-ready=true]')
const home = async page => {
  await until(() => !read(page, '.workbench-tour, .setup-loading, .setup-scene[data-step]'), 'introduction closed')
  return find(page, '.getting-started')
}
const go = (page, href) => click(page, '.workspace-nav [href="#' + href + '"]')
const type = async (page, selector, value) => {
  const input = await find(page, selector)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
  input.dispatchEvent(new page.window.Event('input', { bubbles: true }))
}

// JSDOM has no layout. Only supply dimensions and a reduced motion preference.
// The rendered pages, owner, event stream, requests and settings are real.
function layout(window) {
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = query => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} })
  const rect = window.Element.prototype.getBoundingClientRect
  window.Element.prototype.getBoundingClientRect = function () {
    if (this.hasAttribute('data-tour-target')) return new window.DOMRect(32, 64, 250, 108)
    return rect.call(this)
  }
}
const mount = (f, options = {}) => f.mount('', { bootstrap: true, beforeMount: layout, ...options })
async function profile(t, changes = {}) {
  const f = await fixture(t, { settings: true })
  const windowId = randomUUID()
  const update = (action, details) => f.app.operations.invoke('updateFirstRun', { action, windowId, ...details })
  const { progress } = await update('claim')
  await update('save', { changes: { setup: 'complete', ...changes }, revision: progress.revision })
  await update('release')
  return f
}

test('the aperture stays outside its copy, expands beyond the viewport and closes without a remaining pinhole', () => {
  for (const [w, h] of [[360, 665], [640, 480], [950, 620], [1440, 900]]) {
    const start = openFrame(w, h)
    assert.ok(start.x < 0 && start.x + start.width > w && start.y < 0 && start.y + start.height > h)
    for (const [left, top, width, height] of [[5, 75, 45, 210], [68, 105, w - 79, 110], [70, h - 150, w - 120, 100]]) {
      const { frame, panel } = tourPosition({ left, top, width, height, right: left + width, bottom: top + height }, w, h)
      assert.ok(panel.left >= 0 && panel.left + panel.width <= w)
      assert.ok(panel.top + panel.maxHeight / 2 <= h)
      assert.ok(panel.left >= frame.x + frame.width || panel.left + panel.width <= frame.x ||
        panel.top + panel.maxHeight / 2 <= frame.y || panel.top - panel.maxHeight / 2 >= frame.y + frame.height)
      assert.ok(tourMask(interpolateFrame(start, frame, .5), w, h).includes('Q'))
    }
    assert.equal(tourMask(closedFrame(w, h), w, h), 'M0 0H' + w + 'V' + h + 'H0Z')
    assert.equal(tourPosition({ width: 0, height: 0 }, w, h), null)
  }
})

test('the invitation opens the real sidebar, supports both navigation directions and returns from the service form', async t => {
  const f = await profile(t, { setup: 'invite' })
  const a = mount(f)
  const globe = await find(a, '.setup-scene[data-step=invite] .language-globe')
  await click(a, '[data-setup-next]')
  await step(a, 'sidebar')
  assert.equal(globe, read(a, '.language-globe'))
  assert.ok(read(a, '.content[inert]'))
  assert.equal(a.doc.activeElement.id, 'tour-title')
  const mask = read(a, '.workbench-tour path')
  await go(a, '/translate')
  await step(a, 'translation')
  assert.equal(a.window.location.hash, '#/translate')
  assert.ok(read(a, '.sidebar[inert]'))
  await next(a)
  await step(a, 'projects')
  await click(a, '[data-tour-back]')
  await step(a, 'translation')
  assert.equal(mask, read(a, '.workbench-tour path'))
  await next(a)
  await step(a, 'projects')
  await next(a)
  await step(a, 'models')
  await find(a, '[data-default-service]')
  assert.equal((await f.app.operations.invoke('getSettings')).settings.selected, null)
  await click(a, '[data-service-form]')
  await find(a, '.model-fields')
  assert.equal(read(a, '.workbench-tour'), null)
  const cancel = [...a.doc.querySelectorAll('.model-settings button')].find(el => el.textContent === '取消')
  cancel.click()
  await step(a, 'models')
  await click(a, '[data-default-service]')
  await find(a, '.tour-panel .first-service p[title]')
  assert.equal((await f.app.operations.invoke('getSettings')).settings.selected.model, 'Index-Translate-35B-A3B')
  await next(a)
  if (read(a, '.workspace-nav a[href="#/plugins"]')) {
    await step(a, 'plugins')
    await next(a)
  }
  await find(a, '.tour-end')
  assert.equal(read(a, '.workbench-tour path').getAttribute('d'), 'M0 0H1024V768H0Z')
  await home(a)
  assert.equal(progress(f).tour, 'complete')
  assert.ok(read(a, '[data-check=service][data-done=true]'))
  assert.ok(read(a, '[data-check=translation][data-done=false]'))
  assert.equal(f.writes.filter(path => path.endsWith('/preset')).length, 1)
  assert.equal(f.imports.length, 0)
  assert.deepEqual(f.app.records.listTasks(), [])
})

test('closed chapter restores on Home, Escape skips without configuring a service and the checklist can be restored', async t => {
  const f = await profile(t, { setup: 'skipped', tour: 'translation' })
  const first = mount(f)
  await step(first, 'translation')
  await next(first)
  await step(first, 'projects')
  first.window.dispatchEvent(new first.window.Event('pagehide'))
  await until(() => !progress(f).busy)
  first.close()
  const a = f.mount('', { beforeMount: layout })
  await step(a, 'projects')
  await next(a)
  await step(a, 'models')
  a.window.dispatchEvent(new a.window.KeyboardEvent('keydown', { key: 'Escape' }))
  await home(a)
  assert.equal(progress(f).tour, 'skipped')
  assert.equal(progress(f).setup, 'skipped')
  assert.equal(read(a, '[data-done=true]'), null)
  assert.ok(!f.writes.some(path => path.includes('modelconfig')))
  await click(a, '#checklist-title button')
  await find(a, '#checklist-title button[aria-expanded=false]')
  assert.equal(progress(f).checklist, 'collapsed')
  await click(a, '.getting-started header button[data-ui=icon]')
  await until(() => progress(f).checklist === 'hidden' && !read(a, '.getting-started'))
  a.window.location.hash = '#/settings/general'
  await click(a, '[data-restore-checklist]')
  await until(() => progress(f).checklist === 'expanded')
  await click(a, '[data-replay-tour]')
  await step(a, 'sidebar')
  await click(a, '[data-tour-skip]')
  await home(a)
  assert.ok(read(a, '[data-check=setup]'))
})

async function withService(t) {
  const engine = await textFixture(t)
  const f = await profile(t, { tour: 'skipped' })
  await f.app.settings.update(engine.config)
  await f.app.settings.setCredential({ ref: engine.config.credentialRef, value: 'test-only' })
  return { engine, f }
}

test('a sample never spends existing preview permission, direct output can be copied and the result is recognized on Home', async t => {
  const { f, engine } = await withService(t)
  engine.respond(() => '下午三点发车。')
  const a = mount(f, { liveEvents: true })
  await home(a)
  await find(a, '[data-check=service][data-done=true]')
  a.window.location.hash = '#/settings/translation/preview'
  await click(a, 'dialog [role=switch]')
  await find(a, 'dialog [role=switch][aria-checked=true]')
  assert.ok(a.window.localStorage.getItem('ivoraige.entry-preview.' + f.app.dataDomainRef))
  a.window.location.hash = '#/'
  await until(() => !read(a, 'dialog'))
  await click(a, '[data-check=translation] button')
  const input = await find(a, '#ordinary-source')
  await until(() => input.value === setupSamples.en, 'the original example populates the editor')
  await find(a, '.ordinary-submit button:enabled')
  await delay(800) // beyond the preview debounce
  assert.deepEqual(engine.requests, [])
  assert.equal(f.imports.length, 0)
  assert.equal(f.writes.includes('/api/ordinary/preview'), false)
  await click(a, '.ordinary-submit button')
  const output = read(a, '#ordinary-result')
  await until(() => !output.disabled && output.value === '下午三点发车。', 'editable translation')
  assert.equal(engine.requests.length, 1)
  let copied
  Object.defineProperty(a.window.navigator, 'clipboard', { value: { async writeText(value) { copied = value } } })
  await click(a, '#ordinary-result + .ordinary-controls button')
  await until(() => copied === output.value, 'direct copy')
  assert.equal(f.writes.some(path => path.includes('/accept')), false)
  await go(a, '/')
  await find(a, '[data-check=translation][data-done=true]')
  assert.equal(progress(f).translated, true)
  await click(a, '[data-check=translation] a')
  await until(() => read(a, '#ordinary-result')?.value === copied, 'return to the saved translation')
  assert.equal(engine.requests.length, 1)
  assert.equal(f.imports.length, 1)
})

test('service setup from an empty editor keeps the draft and direction without generating', async t => {
  const f = await profile(t, { tour: 'skipped' })
  const a = mount(f, { liveEvents: true })
  await home(a)
  await go(a, '/translate')
  await find(a, '.ordinary-language-pair select:enabled')
  await type(a, '#ordinary-source', 'Keep this sentence.')
  const input = read(a, '#ordinary-source')
  const language = a.doc.querySelectorAll('.ordinary-language-pair select')[1]
  language.value = 'fr'
  language.dispatchEvent(new a.window.Event('change', { bubbles: true }))
  await click(a, '.ordinary-service a[href="#/services"]')
  await click(a, '.model-settings [data-default-service]')
  await until(() => !read(a, '.model-settings [data-default-service]') && read(a, '.ordinary-submit button:enabled'))
  await go(a, '/translate')
  await until(() => a.window.location.hash === '#/translate')
  assert.equal(read(a, '#ordinary-source'), input)
  assert.equal(input.value, 'Keep this sentence.')
  assert.equal(language.value, 'fr')
  assert.match(read(a, '.ordinary-service select').value, /Index-Translate/)
  assert.equal(f.imports.length, 0)
  assert.deepEqual(f.app.records.listTasks(), [])
  assert.equal(f.writes.filter(path => path.endsWith('/preset')).length, 1)
})

test('replay respects unsaved work and a saved source takes priority over the example', async t => {
  const f = await profile(t, { tour: 'complete' })
  const a = mount(f)
  await home(a)
  await go(a, '/translate')
  await type(a, '#ordinary-source', 'My own draft.')
  let prompts = 0
  a.window.confirm = () => { prompts++; return false }
  a.window.location.hash = '#/settings/general'
  await click(a, '[data-replay-tour]')
  await until(() => prompts === 1)
  assert.equal(read(a, '.workbench-tour'), null)
  assert.equal(read(a, '#ordinary-source').value, 'My own draft.')
  a.window.location.hash = '#/translate'
  await until(() => !read(a, 'dialog'))
  await click(a, '#ordinary-source + .ordinary-controls button')
  await until(() => read(a, '#ordinary-source + .ordinary-controls button:enabled')?.textContent === '新建文本',
    'the saved source is committed and the editor is idle')
  assert.equal(f.imports.length, 1)
  assert.ok(a.window.sessionStorage.getItem('ivoraige.u01.' + f.app.dataDomainRef))
  await go(a, '/')
  await click(a, '[data-check=translation] button')
  await until(() => read(a, '#ordinary-source')?.value === 'My own draft.')
  assert.equal(prompts, 1)
  assert.equal(progress(f).translated, false)
})

test('failed segments keep their source, stay incomplete and retry only the unsuccessful part', async t => {
  const { f, engine } = await withService(t)
  engine.respond(payload => payload.sourceText === 'One.' ? '一。' : JSON.stringify(payload))
  const a = mount(f)
  await home(a)
  await go(a, '/translate')
  await type(a, '#ordinary-source', 'One.\n\nSecond line.')
  await click(a, '.ordinary-submit button')
  const warning = await find(a, '[data-result=partial]')
  const id = f.app.records.listTasks().find(task => task.kind === 'translate').id
  assert.ok(warning.querySelector('a').href.endsWith(id))
  assert.equal(read(a, '#ordinary-source').value, 'One.\n\nSecond line.')
  assert.match(read(a, '#ordinary-result').value, /Second line/)
  assert.equal(progress(f).translated, false)
  engine.respond(() => '第二行。')
  await click(a, '[data-result=partial] button')
  await until(() => read(a, '#ordinary-result')?.value === '一。\n\n第二行。', 'repaired direct result')
  assert.equal(engine.requests.filter(payload => payload.sourceText === 'One.').length, 1)
  assert.equal(f.imports.length, 1)
  assert.equal(progress(f).translated, true)
  assert.equal(read(a, '[data-result=partial]'), null)
})

test('a lost task read shows the admitted task ID and only rereads it on retry', async t => {
  const { f, engine } = await withService(t)
  let lost = false
  const a = mount(f, { beforeFetch(path) {
    if (!lost && path.startsWith('/api/tasks/')) { lost = true; throw new Error('offline') }
  } })
  await home(a)
  await click(a, '[data-check=translation] button')
  await click(a, '.ordinary-submit button')
  const link = await find(a, '[data-original-task]')
  assert.equal(read(a, '#ordinary-source').value, setupSamples.en)
  const id = f.app.records.listTasks().find(task => task.kind === 'translate').id
  assert.ok(link.href.endsWith(id))
  assert.ok(read(a, '.ordinary-submit button').disabled)
  await click(a, '.ordinary-translation [role=alert] button')
  await until(() => read(a, '#ordinary-result')?.value === '译 ' + setupSamples.en)
  assert.equal(engine.requests.length, 1)
  assert.equal(f.writes.filter(url => url.endsWith('/translate')).length, 1)
  assert.equal(f.imports.length, 1)
})

test('an unavailable service read does not offer to replace an existing selection', async t => {
  const { f, engine } = await withService(t)
  let offline = true
  const a = mount(f, { beforeFetch(path) {
    if (offline && path === '/api/settings/modelconfig') throw new Error('offline')
  } })
  await home(a)
  await find(a, '[data-check=service] small')
  await until(() => read(a, '[data-check=service] small')?.textContent.includes('无法读取'))
  assert.ok(read(a, '[data-check=service][data-done=false]'))
  await click(a, '[data-check=tour] button')
  await step(a, 'sidebar')
  await go(a, '/services')
  await find(a, '.tour-panel [role=alert]')
  assert.equal(read(a, '[data-default-service]'), null)
  offline = false
  await click(a, '.tour-panel [role=alert] button')
  await find(a, '.tour-panel .first-service p[title]')
  assert.equal(read(a, '[data-default-service]'), null)
  assert.equal((await f.app.operations.invoke('getSettings')).settings.selected.model, engine.config.model)
  assert.equal(f.writes.some(path => path.includes('modelconfig')), false)
  assert.equal(engine.requests.length, 0)
  await click(a, '[data-tour-skip]')
  await home(a)
})

test('a partial preset save identifies the retained connection and requires another explicit selection', async t => {
  const f = await profile(t, { tour: 'models' })
  const settings = f.app.ctx.settings
  const mutate = settings.mutate
  const fault = t.mock.method(settings, 'mutate', function (ns, ...args) {
    if (ns === 'ivoraige-model') throw new Error('failed to save the default')
    return mutate.call(this, ns, ...args)
  })
  const a = mount(f)
  await step(a, 'models')
  await click(a, '.tour-panel [data-default-service]')
  const alert = await find(a, '.first-service [role=alert]')
  assert.match(alert.textContent, /连接已保存/)
  fault.mock.restore()
  const snapshot = async () => (await f.app.operations.invoke('getSettings')).settings
  const partial = await snapshot()
  assert.equal(partial.selected, null)
  assert.equal(Object.keys(partial.routes).length, 1)
  await click(a, '.first-service [role=alert] button')
  const list = await find(a, '.first-service select')
  await until(() => !list.disabled && list.options[1])
  list.value = list.options[1].value
  list.dispatchEvent(new a.window.Event('change', { bubbles: true }))
  await click(a, '.first-service [data-default-service]')
  await find(a, '.first-service p[title]')
  const saved = await snapshot()
  assert.equal(saved.selected.provider, Object.keys(partial.routes)[0])
  assert.deepEqual(Object.keys(saved.routes), Object.keys(partial.routes))
  assert.equal(f.writes.filter(url => url.endsWith('/preset')).length, 1)
  assert.equal(f.writes.filter(url => url.endsWith('/modelconfig')).length, 1)
  assert.equal(f.imports.length, 0)
  await click(a, '[data-tour-skip]')
  await home(a)
})

test('a missing target offers return, retry and skip and recovers in place', async t => {
  const f = await profile(t, { tour: 'projects' })
  let visible = false
  const a = mount(f, { beforeMount(window) {
    layout(window)
    const get = window.Element.prototype.getBoundingClientRect
    window.Element.prototype.getBoundingClientRect = function () {
      if (!visible && this.dataset?.tourTarget === 'projects') return new window.DOMRect()
      return get.call(this)
    }
  } })
  await find(a, '.tour-panel [role=alert]')
  assert.ok(read(a, '[data-tour-back]'))
  assert.ok(read(a, '[data-tour-skip]'))
  visible = true
  await click(a, '.tour-panel [role=alert] button')
  await until(() => !read(a, '.tour-panel [role=alert]'))
  await step(a, 'projects')
  await click(a, '[data-tour-skip]')
  await home(a)
  assert.equal(progress(f).tour, 'skipped')
})
