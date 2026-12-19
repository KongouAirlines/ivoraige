import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import { unzipSync } from 'fflate'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const html = await readFile(new URL('../dist/web/index.html', import.meta.url), 'utf8')
const bundle = await readFile(new URL('../dist/web/app.js', import.meta.url), 'utf8')
const projectFixture = { id: 'p-one', title: 'Fixture project', updatedAt: '2026-12-01T09:00:00Z' }
const task = { id: 'import.notes', kind: 'import', label: 'notes.txt', state: 'running' }

async function until(read) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail('Expected UI state was not reached')
}

function mount(t, hash, record, { saved, domain = 'test-domain', view = '', projects = [], canImport = true } = {}) {
  const dom = new JSDOM(html, {
    url: 'http://localhost/' + view + hash, runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { window } = dom
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  window.EventSource = class { addEventListener() {} close() {} }
  if (saved) window.localStorage.setItem('ivoraige.focused-task.' + domain, saved)
  const imports = []
  window.fetch = async (url, options = {}) => {
    let value
    const path = String(url).split('?')[0]
    if (path === '/api/documents/import') {
      imports.push(JSON.parse(options.body))
      value = { taskId: record.id }
    } else if (path === '/api/capabilities') {
      value = { features: ['documents', 'tasks', 'workbench', ...(projects.length ? ['projects'] : [])],
        operations: [{ id: 'importDocument', available: canImport }], inputFormats: ['txt'], settingsPages: [] }
    } else if (path === '/api/tasks/' + record.id || path === `/api/projects/${record.projectId}/tasks/${record.id}`) value = { task: record }
    else if (projects.some(project => path === `/api/projects/${project.id}`))
      value = { project: projects.find(project => path === `/api/projects/${project.id}`) }
    else if (record.projectId && path === `/api/projects/${record.projectId}/tasks`) value = { items: [record], nextCursor: null }
    else value = { items: path === '/api/tasks' ? [record] : path === '/api/projects' ? projects : [], nextCursor: null }
    return { ok: true, status: 200, json: async () => value }
  }
  mockOwnerSession(window)
  window.eval(bundle)
  return { window, doc: window.document, imports }
}

test('the shared welcome page loads the design kit and binds native controls in both themes', async t => {
  const { window, doc } = mount(t, '#/', task, { projects: [projectFixture] })
  const styles = [...doc.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href'))
  assert.deepEqual(styles, ['/assets/tokens.css', '/assets/controls.css', '/app.css'])
  const archive = await readFile(new URL('../docs/assets/0.1.x/ui/ivoraige-svg-kit.zip', import.meta.url))
  const kit = unzipSync(archive, { filter: entry => ['ui/tokens.css', 'ui/controls.css'].includes(entry.name) })
  for (const name of ['tokens.css', 'controls.css']) {
    const served = await readFile(new URL('../dist/web/assets/' + name, import.meta.url))
    assert.deepEqual(served, Buffer.from(kit['ui/' + name]))
  }
  const css = await readFile(new URL('../dist/web/app.css', import.meta.url), 'utf8')
  const notices = await readFile(new URL('../dist/web/THIRD_PARTY_LICENSES.txt', import.meta.url), 'utf8')
  const faces = [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(match => match[1])
  for (const [font, file, license] of [
    ['Inter', 'InterVariable.woff2', 'Inter-LICENSE.txt'],
    ['IBM Plex Mono', 'IBMPlexMono-Regular.woff2', 'IBMPlexMono-LICENSE.txt'],
  ]) {
    const face = faces.find(rule => rule.includes('./assets/fonts/' + file))
    assert.match(face ?? '', new RegExp(`font-family:\\s*["']?${font}["']?\\s*;`))
    const asset = new URL('../dist/web/assets/fonts/' + file, import.meta.url)
    assert.equal((await readFile(asset)).subarray(0, 4).toString(), 'wOF2')
    assert.ok(notices.includes((await readFile(new URL(license, asset), 'utf8')).trim()))
  }
  const drop = await until(() => doc.querySelector('[data-ui="drop"]'))
  assert.ok(drop.querySelector('button[data-ui="primary"]'))
  assert.ok(doc.querySelector('.sidebar .workspace-nav'))
  assert.equal(doc.querySelector('.welcome-intro, .welcome-masthead, .welcome-page select'), null)
  const globe = doc.querySelector('.language-globe')
  assert.equal(globe.getAttribute('data-mode'), 'animated')
  assert.equal(globe.querySelector('[data-accent="0"]').textContent.trim(), 'Hello')
  assert.equal(globe.querySelector('[data-accent="1"]').textContent.trim(), '你好')
  assert.ok(doc.querySelector('a[data-ui="navigation"].selected[aria-current="page"]'))
  assert.equal(doc.documentElement.dataset.theme, 'day')
  doc.querySelector('.sidebar a[href="#/settings"]').click()
  const settings = await until(() => doc.querySelector('.appearance-settings'))
  const selects = settings.querySelectorAll('select')
  const change = (select, value) => { select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true })) }
  change(selects[0], 'dark')
  change(selects[1], 'static')
  await until(() => globe.getAttribute('data-mode') === 'static')
  change(selects[1], 'off')
  await until(() => doc.documentElement.dataset.theme === 'night' && !doc.querySelector('.language-globe'))
  assert.equal(window.localStorage.getItem('ivoraige.theme'), 'dark')
  assert.equal(window.localStorage.getItem('ivoraige.language-globe'), 'off')

})

test('home globe separates a drag from a tap, rotates from the keyboard and follows appearance changes', async t => {
  const { window, doc } = mount(t, '#/', task)
  const svg = await until(() => doc.querySelector('.language-globe'))
  await until(() => window.localStorage.getItem('ivoraige.language-globe') === 'animated')
  Object.defineProperty(svg, 'clientWidth', { value: 400 })
  const mode = newValue => window.dispatchEvent(new window.StorageEvent('storage',
    { key: 'ivoraige.language-globe', newValue }))
  mode('static')
  await until(() => svg.getAttribute('data-mode') === 'static')
  const pointer = (node, type, x) => {
    const event = new window.MouseEvent('pointer' + type, { bubbles: true, clientX: x, clientY: 90 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    node.dispatchEvent(event)
  }
  const en = svg.querySelector('text[lang="en"]')
  const pose = () => en.getAttribute('transform')
  const initial = pose()
  pointer(en, 'down', 20)
  pointer(svg, 'move', 85)
  pointer(svg, 'up', 85)
  assert.notEqual(pose(), initial)
  assert.ok(svg.querySelector('[data-accent="1"]'))
  svg.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home' }))
  assert.equal(pose(), initial)
  pointer(en, 'down', 20)
  pointer(svg, 'up', 20)
  await until(() => !svg.querySelector('[data-accent="1"]'))
  assert.equal(en.getAttribute('data-accent'), '0')
  const focused = pose()
  svg.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  assert.notEqual(pose(), focused)
  mode('off')
  await until(() => !doc.querySelector('.language-globe'))
  assert.ok(doc.querySelector('.welcome-shortcuts a[href="#/translate"]'))
})

test('task bookmarks take precedence and recovery is scoped to the paired data domain', async t => {
  const failed = { ...task, state: 'failed', docId: 'uncommitted' }
  const legacy = mount(t, '#/tasks', failed, { saved: task.id })
  await until(() => legacy.doc.querySelector('.task-card'))
  assert.equal(legacy.window.location.hash, '#/tasks')
  assert.equal(legacy.doc.querySelector('.task-card a[href^="#/workbench/"]'), null)
  assert.doesNotMatch(legacy.doc.querySelector('.task-card').textContent, /正在解析源文件|恢复/)
  const other = mount(t, '', task, { saved: task.id, domain: 'different-domain' })
  await until(() => other.doc.querySelector('.welcome-page'))
  assert.equal(other.window.location.hash, '')
  assert.equal(other.imports.length, 0)
})


test('the desktop view keeps the same left rail, uses project task paths, and hides unavailable import', async t => {
  const project = { id: 'p-one', title: 'My project', updatedAt: '2026-12-01T09:00:00Z' }
  const { window, doc } = mount(t, '#/', { ...task, projectId: project.id },
    { view: '?view=desktop', projects: [project], canImport: false })
  await until(() => doc.querySelector('.welcome-page a[href="#/projects/p-one"]'))
  assert.ok(doc.querySelector('.sidebar .workspace-nav'))
  assert.ok(doc.querySelector('.welcome-page a[href="#/translate"]'))
  assert.ok(doc.querySelector('.welcome-page a[href="#/projects/p-one/tasks/import.notes"]'))
  assert.equal(doc.querySelector('.welcome-upload'), null)
  doc.querySelector('.welcome-page a[href="#/projects?new=1"]').click()
  await until(() => doc.activeElement?.id === 'project-title')
  assert.equal(window.location.hash, '#/projects?new=1')
})

test('homepage waits for the explicit project destination before sending an import', async t => {
  const project = { id: 'p-one', title: 'My project', updatedAt: '2026-12-01T09:00:00Z' }
  const { window, doc, imports } = mount(t, '#/', { ...task, projectId: project.id }, { projects: [project] })
  await until(() => doc.querySelector('.welcome-page a[href="#/projects/p-one"]'))
  const input = doc.querySelector('input[type=file]')
  Object.defineProperty(input, 'files', { value: [new window.File(['Notes.'], 'notes.txt')] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
  const destination = await until(() => [...doc.querySelectorAll('.upload-options select')]
    .find(select => select.querySelector('option[value="p-one"]')))
  assert.equal(doc.querySelector('.upload-confirm button').disabled, true)
  assert.equal(destination.querySelector('option[value=""]').disabled, true)
  destination.value = 'p-one'
  destination.dispatchEvent(new window.Event('change', { bubbles: true }))
  assert.deepEqual(imports, [])
  await until(() => !doc.querySelector('.upload-confirm button').disabled)
  doc.querySelector('.upload-confirm button').click()
  await until(() => window.location.hash === '#/projects/p-one/tasks/import.notes' && doc.querySelector('.task-card'))
  assert.equal(imports.length, 1)
  assert.equal(imports[0].projectId, 'p-one')
  assert.equal(imports[0].background, true)
  const savedLocation = window.localStorage.getItem('ivoraige.focused-task.test-domain.location')
  assert.equal(savedLocation, '/projects/p-one/tasks/import.notes')
  const finished = mount(t, '#' + savedLocation, { ...task, projectId: project.id,
    state: 'succeeded', result: { document: { id: 'real-document' } } }, { projects: [project] })
  await until(() => finished.doc.querySelector('.task-card a[href="#/projects/p-one/documents/real-document"]'))
  assert.equal(finished.imports.length, 0)
})


test('the desktop settings presentation uses the paired owner without mounting a workbench', async t => {
  const main = mount(t, '#/', task, { view: '?view=desktop' })
  const trigger = await until(() => main.doc.querySelector('.sidebar a[title="设置"]'))
  assert.equal(trigger.getAttribute('href'), '/?view=desktop-settings')
  assert.equal(trigger.target, '_blank')
  const settings = mount(t, '#owner=' + 'z'.repeat(43), task, {
    saved: task.id, view: '?view=desktop-settings',
  })
  await until(() => settings.doc.querySelector('main.standalone-settings .appearance-settings'))
  assert.equal(settings.doc.querySelector('.app-shell, .task-detail, .welcome-page, dialog[open]'), null)
  assert.equal(settings.window.location.hash, '#/settings/appearance')
  assert.equal(settings.imports.length, 0)
})
