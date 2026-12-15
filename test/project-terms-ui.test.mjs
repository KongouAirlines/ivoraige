import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'

const bundle = await build({ stdin: { contents: `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { LocaleContext } from './web/interface-locale.jsx'
  import { workbenchLocale } from './web/locale.mjs'
  import { ProjectTermsPanel } from './web/project-terms.jsx'
  import { bootstrapOwnerSession } from './web/host-session.mjs'
  bootstrapOwnerSession().then(() => createRoot(document.getElementById('root')).render(React.createElement(LocaleContext.Provider,
    { value: workbenchLocale('en', ['en']) }, React.createElement(ProjectTermsPanel, {
      projectId: 'project.a', documents: [{ id: 'doc.a', title: 'Book A', sourceId: 'source.book-a', language: 'en' }],
      onDirtyChange: value => window.dirty = value,
    }))))
  `, loader: 'jsx', resolveDir: resolve(import.meta.dirname, '..') },
  bundle: true, format: 'iife', target: 'es2022', platform: 'browser', write: false,
  loader: { '.css': 'empty' }, plugins: [pinnedClientPlugin],
})
const browserSource = bundle.outputFiles[0].text

async function until(read, message) {
  for (let i = 0; i < 150; i++) {
    const value = read()
    if (value) return value
    await delay(10)
  }
  assert.fail(message)
}

const button = (doc, name) => [...doc.querySelectorAll('button')].find(item => item.textContent.trim() === name)
const checkbox = (doc, name) => [...doc.querySelectorAll('label')].find(el => el.textContent.trim() === name)
  ?.querySelector('input[type=checkbox]')
const field = (doc, name) => [...doc.querySelectorAll('label')].find(el =>
  [...el.childNodes].some(node => node.textContent.trim() === name))?.querySelector('input:not([type=checkbox]), textarea, select')

function input(window, element, value) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
function select(window, element, value) {
  element.value = value
  element.dispatchEvent(new window.Event('change', { bubbles: true }))
}
const openManager = doc => { doc.querySelector('.project-terms-manager').open = true }

function browser(t) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  t.after(() => window.close())
  const doc = window.document
  const requests = []
  window.confirm = () => true
  let terms = { projectId: 'project.a', selectionId: 'selection.1', libraryIds: ['library.a'] }
  let version = 1
  const stored = new Map([
    ['library.a', { libraryId: 'library.a', revisionId: 'rev.a', name: 'Library A', entries: [] }],
    ['library.b', { libraryId: 'library.b', revisionId: 'rev.b', name: 'Library B', entries: [] }],
  ])
  const response = (body, code = 200) => ({ ok: code === 200, status: code, json: async () => body })
  const fail = () => response({ error: { code: 'CONFLICT', message: 'stale version' } }, 409)
  window.fetch = async (url, options = {}) => {
    const path = String(url)
    const method = options.method ?? 'GET'
    const data = options.body ? JSON.parse(options.body) : null
    const { headers } = options
    requests.push({ method, path, data, headers })
    if (path === '/api/projects/project.a/terms' && method === 'PATCH') {
      if (data.expectedSelectionId !== terms.selectionId) return fail()
      terms = { projectId: terms.projectId, selectionId: 'selection.' + ++version, libraryIds: data.libraryIds }
      return response({ terms })
    }
    if (path === '/api/projects/project.a/terms') return response({ terms })
    if (path === '/api/term-libraries' && method === 'POST') {
      const library = { ...data, libraryId: 'library.new', revisionId: 'rev.new', entries: data.entries.map((entry, i) => ({ ...entry, id: 'term.' + i })) }
      stored.set(library.libraryId, library)
      return response({ library })
    }
    if (path === '/api/term-libraries') return response({ libraries: [...stored.values()].map(({ name, libraryId }) => ({ name, libraryId })) })
    if (path.startsWith('/api/term-libraries/')) {
      const libraryId = path.slice(path.lastIndexOf('/') + 1)
      const library = stored.get(libraryId)
      if (method === 'PATCH') {
        const { expectedRevisionId, ...draft } = data
        if (expectedRevisionId !== library.revisionId) return fail()
        const next = { ...library, ...draft, revisionId: 'rev.' + ++version }
        stored.set(libraryId, next)
        return response({ library: next })
      }
      return response({ library })
    }
    if (path === '/api/projects/project.a/term-candidates') return response({ entries: [{
      source: 'H field', target: '磁场强度', sourceLanguage: data.sourceLanguage, targetLanguage: data.targetLanguage,
      category: 'specialized', status: 'candidate', scope: { projectId: 'project.a', sourceId: data.sourceId },
      evidence: { sourceId: data.sourceId, excerpt: data.text, line: 1 },
    }] })
    throw new Error('Unexpected request: ' + path)
  }
  mockOwnerSession(window, { languages: ['en'] })
  window.eval(browserSource)
  return { window, doc, requests,
    externalSelection() { terms = { ...terms, selectionId: 'new-owner-selection', libraryIds: ['library.b'] } },
    externalEdit() { stored.set('library.a', { ...stored.get('library.a'), revisionId: 'new-owner-rev', name: 'New owner name' }) },
  }
}

test('project term libraries keep multi-selection order and reject a stale window without clobbering it', async t => {
  const { window, doc, requests, externalSelection } = browser(t)
  await until(() => checkbox(doc, 'Library A'), 'library list was not shown')
  assert.equal(checkbox(doc, 'Library A').checked, true)
  assert.equal(checkbox(doc, 'Library B').checked, false)
  checkbox(doc, 'Library B').click()
  await until(() => window.dirty, 'local selection was not marked dirty')
  doc.querySelector('[aria-label="Move up: Library B"]').click()
  await until(() => doc.querySelector('.project-terms-library-order label').textContent.trim() === 'Library B',
    'library priority did not move')
  button(doc, 'Save selected libraries').click()
  await until(() => doc.body.textContent.includes('Library selection saved.'), 'selection did not save')
  assert.deepEqual(requests.find(item => item.method === 'PATCH').data, {
    expectedSelectionId: 'selection.1', libraryIds: ['library.b', 'library.a'],
  })

  await until(() => !doc.querySelector('.project-terms fieldset').disabled, 'selection refresh did not finish')
  checkbox(doc, 'Library B').click()
  await until(() => window.dirty && !button(doc, 'Save selected libraries').disabled, 'second selection was not editable')
  externalSelection()
  button(doc, 'Save selected libraries').click()
  await until(() => doc.querySelector('[role=alert]')?.textContent.includes('project selection changed'), 'no visible conflict')
  assert.equal(checkbox(doc, 'Library A').checked, true, 'local edit must remain')
  assert.equal(checkbox(doc, 'Library B').checked, false, 'stale edits are not replaced implicitly')
  button(doc, 'Reload selected libraries').click()
  await until(() => !doc.querySelector('.project-terms fieldset').disabled &&
    checkbox(doc, 'Library A')?.checked === false && checkbox(doc, 'Library B')?.checked === true,
  'explicit reload did not complete with the new selection')
})

test('bilingual candidates retain source scope and require review before use; save does not attach', async t => {
  const { window, doc, requests } = browser(t)
  await until(() => field(doc, 'Library name'), 'library editor was not loaded')
  openManager(doc)
  doc.querySelector('.project-terms-builder').open = true
  select(window, field(doc, 'Project source'), 'doc.a')
  input(window, field(doc, 'Bilingual glossary rows'), 'H field\t磁场强度')
  button(doc, 'Collect candidates').click()
  await until(() => checkbox(doc, 'Confirmed'), 'candidate did not reach the editor')
  assert.equal(checkbox(doc, 'Confirmed').checked, false)
  assert.deepEqual(requests.find(item => item.path.endsWith('/term-candidates')).data, {
    sourceId: 'source.book-a', sourceLanguage: 'en', targetLanguage: 'zh-CN', text: 'H field\t磁场强度',
  })
  assert.equal(requests.filter(item => item.method === 'POST').length, 1, 'candidate extraction must not save or translate')
  assert.match(doc.querySelector('.project-terms-evidence').textContent, /磁场强度/)
  input(window, field(doc, 'Library name'), 'My glossary')
  checkbox(doc, 'Confirmed').click()
  button(doc, 'Save library').click()
  await until(() => doc.body.textContent.includes('Library saved.'), 'library did not save')
  const { entries } = requests.find(item => item.path === '/api/term-libraries' && item.method === 'POST').data
  assert.deepEqual(entries[0].scope, { sourceId: 'source.book-a', projectId: 'project.a' })
  assert.equal(entries[0].status, 'confirmed')
  assert.equal(requests.filter(item => item.method === 'PATCH').length, 0, 'save is not attach')
  await until(() => checkbox(doc, 'My glossary'), 'new library missing from selection')
  assert.equal(checkbox(doc, 'My glossary').checked, false)
  const writes = requests.filter(item => item.method !== 'GET')
  assert.deepEqual(writes.map(item => item.path), ['/api/projects/project.a/term-candidates', '/api/term-libraries'])
  assert.ok(writes.every(item => item.headers.get('X-Ivoraige-CSRF') === 'a'.repeat(43)))
})

test('loading global library versions uses an expected revision; stale save retains edits until explicit reload', async t => {
  const { window, doc, requests, externalEdit } = browser(t)
  await until(() => field(doc, 'Term library'), 'manager did not load')
  openManager(doc)
  select(window, field(doc, 'Term library'), 'library.a')
  await until(() => field(doc, 'Library name').value === 'Library A', 'selected library did not load')
  input(window, field(doc, 'Library name'), 'My stale edit')
  externalEdit()
  button(doc, 'Save library').click()
  await until(() => doc.querySelector('[role=alert]')?.textContent.includes('library changed'), 'optimistic conflict missing')
  assert.equal(field(doc, 'Library name').value, 'My stale edit')
  assert.equal(requests.find(item => item.method === 'PATCH').data.expectedRevisionId, 'rev.a')
  assert.equal(button(doc, 'Save library').disabled, true)
  button(doc, 'Reload library').click()
  await until(() => field(doc, 'Library name').value === 'New owner name', 'explicit reload did not use latest version')
  assert.equal(button(doc, 'Save library').disabled, true)
})
