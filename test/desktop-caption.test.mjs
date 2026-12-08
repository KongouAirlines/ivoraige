import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../desktop/src/caption.js', import.meta.url), 'utf8')

function documentFixture({ origin = 'http://127.0.0.1:9090', frame = false } = {}) {
  const window = {}
  window.top = frame ? {} : window
  const titles = []
  let mutate
  let forcedChanged
  const forced = { matches: false, addEventListener: (_, action) => { forcedChanged = action } }
  const document = {
    readyState: 'complete', documentElement: { dataset: { theme: 'day' } },
    set title(title) { titles.push(title) },
  }
  runInNewContext(source, {
    document, window, location: { origin }, ownerOrigin: 'http://127.0.0.1:9090',
    matchMedia: () => forced,
    MutationObserver: class { constructor(action) { mutate = action } observe() {} },
  })
  return { titles, setTheme(theme) { document.documentElement.dataset.theme = theme; mutate?.() },
    forceColors(enabled) { forced.matches = enabled; forcedChanged?.() } }
}

test('the native caption follows the rendered theme and yields to forced colors', () => {
  const page = documentFixture()
  page.setTheme('night')
  page.setTheme('night')
  page.forceColors(true)
  page.setTheme('day')
  page.forceColors(false)
  assert.deepEqual(page.titles, ['ivoraige:caption:day', 'ivoraige:caption:night',
    'ivoraige:caption:system', 'ivoraige:caption:day'])
})

test('the caption hook ignores another owner, child frames, and unknown theme values', () => {
  assert.deepEqual(documentFixture({ origin: 'http://127.0.0.1:9091' }).titles, [])
  assert.deepEqual(documentFixture({ frame: true }).titles, [])
  const page = documentFixture()
  page.setTheme('custom')
  assert.deepEqual(page.titles, ['ivoraige:caption:day'])
})
