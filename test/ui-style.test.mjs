// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import * as css from 'css-tree'
import { transformSync } from 'esbuild'
import { zh } from '../web/locales/zh.mjs'
import { workflowCopy } from '../web/project-workflow-copy.mjs'

const root = resolve(import.meta.dirname, '..')
const read = file => readFileSync(resolve(root, file), 'utf8')
const files = pattern => globSync(pattern, { cwd: root }).map(file => file.replaceAll('\\', '/')).sort()

function declarations(source) {
  const result = []
  const ast = css.parse(source, { positions: true, parseCustomProperty: true, onParseError(error) { throw error } })
  const conditions = []
  css.walk(ast, {
    enter(node) {
      if (node.type === 'Atrule') conditions.push(node.name + (node.prelude ? css.generate(node.prelude) : ''))
      if (node.type !== 'Declaration') return
      const selectors = this.rule?.prelude.children.toArray().map(item => css.generate(item)) ?? []
      result.push({ selectors, selector: selectors.join(','), property: node.property,
        value: css.generate(node.value), tree: node.value, conditions: [...conditions], line: node.loc.start.line })
    },
    leave(node) { if (node.type === 'Atrule') conditions.pop() },
  })
  return result
}

function literalColor(tree) {
  return css.find(tree, node => node.type === 'Hash' ||
    (node.type === 'Function' && /^(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color)$/i.test(node.name)) ||
    (node.type === 'Identifier' && !node.name.startsWith('--') && css.lexer.matchType('named-color', node.name).matched))
}

function styleIssues(file, source) {
  const problems = []
  for (const { selector, property, value, conditions, tree, line } of declarations(source)) {
    const location = file + ':' + line + ' ' + selector + ' ' + property
    const theme = ['web/app.css', 'web/watercolor.css'].includes(file) &&
      /^:root(?:\[data-theme="(?:day|night)"\])?$/.test(selector) && property.startsWith('--')
    if (!theme && ['--bg', '--bg-base', '--paper', '--bg-raised', '--soft', '--rail-ground'].includes(property))
      problems.push(location + ' — define shared surfaces only in the root theme')
    if (!theme && !property.includes('mask') && literalColor(tree))
      problems.push(location + ' — use a theme color')
    if (['font', 'font-family'].includes(property) && !conditions.includes('font-face') &&
        value !== 'inherit' && !/var\(--(?:ui|serif|mono|document-title|passage|context-passage)\)$/.test(value))
      problems.push(location + ' — use a shared type role')
    if (['outline', 'outline-width'].includes(property) && /^(none|0(?:px)?)$/.test(value) && selector.includes(':focus'))
      problems.push(location + ' — preserve keyboard focus')
  }
  return problems
}

test('all WebUI styles use theme colors and shared fonts, including nested and new component styles', () => {
  const paths = files('web/**/*.css')
  assert.ok(paths.includes('web/app.css'))
  assert.deepEqual(paths.flatMap(path => styleIssues(path, read(path))), [])
  assert.equal(styleIssues('web/example.css', '.page { --bg: var(--soft) }').length, 1)
  assert.equal(styleIssues('web/example.css', '@media (width < 500px) { .row { color: #123; font: 16px Arial } }').length, 2)
})

const bundle = declarations(read('dist/web/assets/tokens.css') + '\n' + read('dist/web/app.css'))
function rule(selector, property) {
  const result = bundle.findLast(item => item.selectors.includes(selector) && item.property === property)
  assert.ok(result, 'Missing shipped style for ' + selector + ' ' + property)
  return result
}
const token = (name, theme = ':root') => rule(theme, name).value
const night = ':root[data-theme="night"]'

test('the whole workspace shares the ivory canvas, with warm input surfaces and ivory ink at night', () => {
  const ivory = '#f5f1e5'
  assert.equal(token('--bg').toLowerCase(), ivory)
  assert.equal(token('--paper').toLowerCase(), '#fffcf3')
  assert.equal(token('--rail-ground').toLowerCase(), '#ede6d4')
  assert.equal(token('--bg', night).toLowerCase(), '#242721')
  assert.equal(token('--paper', night).toLowerCase(), '#2e322a')
  for (const ink of ['--text', '--rail-ink']) assert.equal(token(ink, night).toLowerCase(), ivory)
  assert.equal(token('--bg-base'), 'var(--bg)')
  assert.equal(token('--bg-raised'), 'var(--paper)')
  assert.equal(rule('body', 'background').value, 'var(--bg-base)')
  assert.equal(rule('.welcome-page', 'background').value, 'var(--bg)')
  assert.equal(rule('.globe-words', 'fill').value, 'var(--muted)')
  assert.equal(rule('.globe-words [data-accent="0"]', 'fill').value, 'var(--green)')
  assert.equal(rule('.globe-words [data-accent="1"]', 'fill').value, 'var(--focus)')
  assert.equal(rule('.settings-window', 'background').value, 'var(--paper)')
  assert.match(read('dist/web/index.html'), /name="theme-color" content="#f5f1e5"/i)
})

test('direct results and segment review use one reading scale and require both viewport and column space', () => {
  assert.equal(token('--document-title'), '500 clamp(2rem,3vw,3.125rem)/1.14 var(--serif)')
  assert.equal(token('--passage'), '400 1.3125rem/1.63 var(--serif)')
  for (const selector of ['.workbench-head h1', '.direct-document-identity h1'])
    assert.equal(rule(selector, 'font').value, 'var(--document-title)')
  for (const selector of ['.direct-result-table pre', '.ordinary-pane textarea', '.editor-section :is(.source-text,[data-ui="editor"])'])
    assert.equal(rule(selector, 'font').value, 'var(--passage)')
  for (const selector of ['.direct-result-table article', '.bilingual-row']) {
    const columns = rule(selector, 'grid-template-columns')
    assert.equal(columns.value, 'repeat(2,minmax(0,1fr))')
    assert.deepEqual(columns.conditions, ['media(min-width:761px)', 'container(min-width:460px)'])
  }
  assert.equal(rule('.context-toggle', 'position').value, 'relative', 'keep the watercolor layer inside the narrow button')
  assert.equal(rule('.context-toggle', 'inset').value, 'auto')
  assert.equal(token('--ui-control'), '44px')
  assert.equal(token('--ui-ring'), '2px')
  assert.equal(token('--ui-ring-gap'), '3px')
})

function luminance(color) {
  assert.match(color, /^#[\da-f]{6}$/i)
  const [r, g, b] = color.slice(1).match(/../g).map(hex => parseInt(hex, 16) / 255)
    .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
  return .2126 * r + .7152 * g + .0722 * b
}

test('day and night text and focus colors stay legible on paper, navigation and controls', () => {
  for (const theme of [':root', night]) {
    const check = (ground, ink) => {
      const bg = luminance(token(ground, theme)), fg = luminance(token(ink, theme))
      const ratio = (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05)
      assert.ok(ratio >= (ink === '--focus' ? 3 : 4.5), [theme, ink, ground, ratio].join(' '))
    }
    for (const ground of ['--bg', '--paper', '--soft'])
      for (const ink of ['--text', '--muted', '--green', '--focus']) check(ground, ink)
    for (const ink of ['--rail-ink', '--rail-muted', '--focus']) check('--rail-ground', ink)
    check('--green', '--button-text')
  }
})

// These three pre-existing settings pages still contain untranslated labels.
// New components start at zero. Lower the limits when migrating those pages.
const existingLabels = { 'web/model-settings.jsx': 24, 'web/pdf-settings.jsx': 14, 'web/plugin-catalog.jsx': 11 }
const fixedLabels = {
  'web/document-upload.jsx': ['English'],
  'web/general-settings.jsx': ['简体中文', 'English'],
  'web/app.jsx': ['ACTIVITY'],
  'web/project-document-review.jsx': ['SOURCE', 'TRANSLATION', 'REVISION HISTORY', 'POSITION', 'NEIGHBORS', 'EXPORT', 'ARTIFACTS'],
}
function componentIssues(file, source) {
  const problems = []
  const { code } = transformSync(source, { loader: file.endsWith('.tsx') ? 'tsx' : 'jsx', jsx: 'preserve', charset: 'utf8' })
  for (const [, tag, attrs] of code.matchAll(/<(button|input|textarea|select)\b((?:=>|[^>])*)>/g)) {
    if (/\bdata-ui=/.test(attrs) || (tag === 'input' && /\btype="(checkbox|radio|file|hidden)"/.test(attrs))) continue
    problems.push(file + ' — use a shared control for ' + tag)
  }
  if (/\bstyle=\{\{[^}]*\b(?:color|background(?:Color)?|font(?:Family|Size)?):/.test(code))
    problems.push(file + ' — move visual styles into the theme')
  const labels = [
    ...code.matchAll(/\b(?:aria-label|title|placeholder)="([A-Za-z\p{Script=Han}][^"]*)"/gu),
    ...code.matchAll(/>\s*([A-Za-z\p{Script=Han}][\p{L} \t–…,!.?/＆·-]*)\s*<\//gu),
  ].map(m => m[1]).filter(label => !fixedLabels[file]?.includes(label))
  if (labels.length > (existingLabels[file] ?? 0)) problems.push(file + ' — localize labels: ' + labels.join(', '))
  const translate = source.includes('workflowCopy(') ? workflowCopy({ lang: 'zh-CN', t: key => zh[key] }) : key => zh[key]
  for (const [, key] of code.matchAll(/\bt\("([^"\\\n]+)"\s*[,)]/g))
    if (!translate(key)) problems.push(file + ' — missing Chinese message: ' + key)
  return problems
}

test('new JSX surfaces use shared controls and localizable labels with Chinese messages', () => {
  const paths = files('web/**/*.{jsx,tsx}')
  assert.ok(paths.includes('web/project-document-review.jsx'))
  assert.deepEqual(paths.flatMap(path => componentIssues(path, read(path))), [])
  assert.equal(componentIssues('web/example.jsx', '<button style={{color:"red"}}>Save</button>').length, 3)
})
