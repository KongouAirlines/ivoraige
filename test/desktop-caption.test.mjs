import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const owner = 'http://127.0.0.1:43621'
const script = await readFile(new URL('../desktop/src/caption.js', import.meta.url), 'utf8')
async function page(t, url = owner) {
  const { window } = new JSDOM('<title>ivoraige</title><main>Home</main><dialog>Settings</dialog>', {
    url, runScripts: 'outside-only',
  })
  t.after(() => window.close())
  const { document } = window
  const query = document.querySelectorAll.bind(document)
  // JSDOM does not implement the dialog top layer.
  document.querySelectorAll = selector => query(selector === 'dialog:modal' ? 'dialog[open]' : selector)
  window.eval(`(() => { const ownerOrigin = ${JSON.stringify(owner)}; ${script} })()`)
  if (document.readyState === 'loading') {
    await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
  }
  return window
}

test('only the exact owner gets integrated window controls and scripted clicks do not dispatch actions', async t => {
  const window = await page(t)
  const { document } = window
  assert.equal(document.documentElement.dataset.desktopChrome, 'integrated')
  const buttons = Array.from(document.querySelectorAll('.desktop-window-controls button'))
  assert.deepEqual(buttons.map(button => button.dataset.windowAction), ['minimize', 'maximize', 'close'])
  assert.ok(buttons.every(button => button.getAttribute('aria-label')))
  assert.match(document.title, /^ivoraige:window:ready:/)
  for (const button of buttons) button.click()
  assert.match(document.title, /^ivoraige:window:ready:/)
  const unrelated = await page(t, 'http://127.0.0.1:43622')
  assert.equal(unrelated.document.querySelector('.desktop-window-controls'), null)
  assert.equal(unrelated.document.title, 'ivoraige')
})

test('controls stay inside the active settings modal and return to the canvas on close', async t => {
  const { document } = await page(t)
  const controls = document.querySelector('.desktop-window-controls')
  const drag = document.querySelector('.desktop-window-drag')
  const dialog = document.querySelector('dialog')
  assert.equal(controls.parentElement, document.body)
  dialog.open = true
  await Promise.resolve()
  assert.equal(controls.parentElement, dialog)
  assert.equal(drag.parentElement, dialog)
  dialog.open = false
  await Promise.resolve()
  assert.equal(controls.parentElement, document.body)
  dialog.open = true
  await Promise.resolve()
  assert.equal(controls.parentElement, dialog)
  dialog.remove()
  await Promise.resolve()
  assert.equal(controls.parentElement, document.body)
})

test('caption control names follow the document language on the same buttons', async t => {
  const { document } = await page(t)
  const close = document.querySelector('[data-window-action="close"]')
  assert.equal(close.getAttribute('aria-label'), 'Close window')
  document.documentElement.lang = 'zh-CN'
  await Promise.resolve()
  assert.equal(close.getAttribute('aria-label'), '关闭窗口')
  assert.equal(close.title, '关闭窗口')
  assert.equal(document.querySelector('[data-window-action="close"]'), close)
})

test('macOS final quit checks guard both editors and restore input after cancel', async t => {
  const query = await readFile(new URL('../desktop/src/quit-editor.js', import.meta.url), 'utf8')
  const inspect = (view, freeze) => view.eval(query.replace('FREEZE', String(freeze)))
  const first = await page(t)
  const second = await page(t)
  const dialog = first.document.querySelector('dialog')
  dialog.open = true
  const field = dialog.appendChild(first.document.createElement('textarea'))
  field.value = 'draft'
  field.focus()
  // JSDOM does not implement the user-agent inert property.
  for (const root of [first.document.documentElement, dialog, second.document.documentElement]) root.inert = false
  first.addEventListener('beforeunload', event => event.preventDefault())
  second.addEventListener('beforeunload', event => { event.detail.busy = true })
  assert.equal(inspect(first, false).dirty, true)
  assert.equal(dialog.inert, false, 'the host decision must leave the draft editable')
  assert.equal(inspect(first, true).dirty, true)
  assert.equal(inspect(second, true).busy, true)
  assert.ok(first.document.documentElement.inert && dialog.inert)
  assert.equal(inspect(first, true).dirty, true)
  field.blur()
  for (const view of [first, second]) {
    view.dispatchEvent(new view.Event('ivoraige:resume-editing'))
    assert.equal(view.document.documentElement.inert, false)
  }
  assert.equal(dialog.inert, false)
  assert.equal(first.document.activeElement, field)
  assert.equal(field.value, 'draft')
})

test('caption load is distinct from a paired workbench and later session loss', async t => {
  const { document } = await page(t)
  assert.match(document.title, /^ivoraige:window:ready:/)
  document.documentElement.dataset.workbenchState = 'paired'
  await Promise.resolve()
  assert.match(document.title, /^ivoraige:window:paired:/)
  document.documentElement.dataset.workbenchState = 'unpaired'
  await Promise.resolve()
  assert.match(document.title, /^ivoraige:window:unpaired:/)
})

test('maintenance asks a mounted editor silently and preserves every veto', async t => {
  const script = await readFile(new URL('../desktop/src/maintenance.js', import.meta.url), 'utf8')
  const view = await page(t)
  const { document } = view
  const probe = () => view.eval(script)
  const prompts = []
  view.confirm = view.alert = message => prompts.push(message)
  const field = document.body.appendChild(document.createElement('textarea'))
  field.value = 'unsaved text'
  field.focus()
  document.documentElement.dataset.workbenchState = 'paired'
  assert.equal(probe(), false, 'React has not installed its guard yet')
  view.addEventListener('beforeunload', event => {
    if (event.detail.maintenance) event.detail.guarded = true
  })
  assert.equal(probe(), true)
  view.addEventListener('beforeunload', event => event.preventDefault(), { once: true })
  assert.equal(probe(), false, 'a pending edit vetoes the whole request')
  view.addEventListener('beforeunload', event => { event.detail.busy = true }, { once: true })
  assert.equal(probe(), false, 'an in-flight save is never discarded')
  const dialog = document.querySelector('dialog')
  dialog.open = true
  assert.equal(probe(), false)
  dialog.open = false
  assert.equal(probe(), true)
  document.documentElement.dataset.workbenchState = 'unpaired'
  assert.equal(probe(), false)
  assert.equal(document.activeElement, field)
  assert.equal(field.value, 'unsaved text')
  assert.deepEqual(prompts, [])
})
