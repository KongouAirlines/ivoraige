// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { pinnedClientPlugin } from '../scripts/web-client-build.mjs'
import { mockOwnerSession } from './fixtures/browser-owner.mjs'

const output = await build({
  stdin: { contents: `export { default as React } from 'react';
    export { createRoot } from 'react-dom/client';
    export { LocaleContext } from './interface-locale.jsx';
    export { bootstrapOwnerSession } from './host-session.mjs';
    export { ProjectPdfTools, parsePdfPages } from './project-pdf-tools.jsx'`,
  resolveDir: fileURLToPath(new URL('../web/', import.meta.url)) },
  bundle: true, write: false, outfile: 'project-pdf-tools-test.js',
  format: 'iife', globalName: 'PdfToolsFixture', platform: 'browser', target: 'es2022', plugins: [pinnedClientPlugin],
})
const bundle = output.outputFiles.find(file => file.path.endsWith('.js')).text
const base = '/api/projects/test%20project'
const path = base + '/documents/file%2Fid/pdf-tools'
const sourceDigest = 'a'.repeat(64)
async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    const thing = check()
    if (thing) return thing
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail(message)
}
async function fixture(t, { available = true } = {}) {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const { document: doc } = window
  const requests = []
  window.fetch = async (url, options = {}) => {
    requests.push({ url, method: options.method, body: options.body && JSON.parse(options.body) })
    if (options.method === 'POST') assert.equal(options.headers.get('X-Ivoraige-CSRF'), 'a'.repeat(43))
    if (url === base + '/pdf-tools') return Response.json({ tools: { bookmarks: true, searchable: true, languages: ['eng', 'chi_sim'], missing: [] } })
    if (url === path + '/inspect') return Response.json({ inspection: {
      pageCount: 10, pages: [{ page: 3, label: 'i', textLayer: 'no-text' }], sourceDigest,
    } })
    if (url === path + '/suggest-bookmarks') return Response.json({ suggestion: {
      sourceDigest, entries: [{ title: 'Chapter', level: 1, printedLabel: '1', page: null }],
    } })
    if (url === path && options.method === 'POST') return Response.json({ taskId: 'pdf-task', snapshotId: 'pdf-snapshot' })
    throw new Error('Unexpected request ' + url)
  }
  mockOwnerSession(window)
  window.eval(bundle)
  const { React, createRoot, LocaleContext, bootstrapOwnerSession, ProjectPdfTools, parsePdfPages } = window.PdfToolsFixture
  await bootstrapOwnerSession()
  const root = createRoot(doc.getElementById('root'))
  t.after(() => { root.unmount(); window.close() })
  root.render(React.createElement(LocaleContext.Provider, { value: {
    t: value => value, lang: 'en', number: value => String(value), errorMessage: error => error?.message ?? error ?? '',
  } }, React.createElement(ProjectPdfTools, { projectId: 'test project', docId: 'file/id', available })))
  const button = label => [...doc.querySelectorAll('button')].find(item => item.textContent === label)
  const field = label => [...doc.querySelectorAll('.project-pdf-field')].find(item => item.querySelector('span')?.textContent === label)
    ?.querySelector('input, select, textarea')
  const fill = (input, value) => {
    assert.ok(input, 'field is mounted')
    const proto = Object.getPrototypeOf(input)
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  }
  const open = async () => {
    const panel = await until(() => doc.querySelector('.project-pdf-tools'), 'PDF tools did not mount')
    assert.equal(requests.length, 0, 'closed panels do not probe or process files')
    panel.open = true
    panel.dispatchEvent(new window.Event('toggle'))
    return until(() => field('Operation'), 'PDF tools did not load')
  }
  return { window, doc, requests, button, field, fill, open, parsePdfPages }
}

test('project PDF panel is absent for unavailable capability and ranges stay physical and bounded', async t => {
  const f = await fixture(t, { available: false })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(!f.doc.querySelector('.project-pdf-tools'))
  assert.deepEqual(f.requests, [])
  const parse = (value, limit, max) => {
    const result = f.parsePdfPages(value, limit, max)
    return result ? Array.from(result) : result
  }
  assert.deepEqual(parse('2, 4–6，4'), [2, 4, 5, 6])
  assert.equal(parse('4-3'), null)
  assert.equal(parse('iv'), null)
  assert.equal(parse('1-41', 40), null)
  assert.equal(parse('41', 40, 40), null)
  assert.equal(parse(''), undefined)
})

test('bookmark candidates require an explicit physical page and queue an append-only copy', async t => {
  const f = await fixture(t)
  await f.open()
  f.fill(f.field('Table of contents text'), 'Chapter ...... 1')
  f.button('Suggest bookmarks').click()
  await until(() => f.field('Physical page'), 'editable bookmark not shown')
  assert.equal(f.field('Physical page').value, '')
  assert.equal(f.button('Save bookmark copy').disabled, true)
  f.fill(f.field('Physical page'), '3')
  await until(() => !f.button('Save bookmark copy').disabled, 'corrected bookmark not ready')
  f.button('Save bookmark copy').click()
  const link = await until(() => f.doc.querySelector('a[href$="/tasks/pdf-task"]'), 'scoped task link did not render')
  assert.equal(link.getAttribute('href'), '#/projects/test%20project/tasks/pdf-task')
  assert.deepEqual(f.requests.filter(row => row.method === 'POST'), [
    { url: path + '/suggest-bookmarks', method: 'POST', body: { tocText: 'Chapter ...... 1' } },
    { url: path, method: 'POST', body: { tool: 'bookmarks', sourceDigest,
      entries: [{ title: 'Chapter', level: 1, page: 3 }], replace: false } },
  ])
})

test('searchable-copy settings are local language and physical page choices, never translation settings', async t => {
  const f = await fixture(t)
  const operation = await f.open()
  f.fill(operation, 'searchable')
  f.fill(await until(() => f.field('Physical pages (empty: all)'), 'OCR page selection not shown'), '2, 4–6')
  f.button('Create searchable copy').click()
  await until(() => f.doc.querySelector('a[href$="/tasks/pdf-task"]'), 'searchable copy did not queue')
  assert.deepEqual(f.requests.filter(row => row.method === 'POST').map(row => row.body),
    [{ tool: 'searchable', pages: [2, 4, 5, 6], languages: ['eng'] }])
})
