// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import { aimAt, angleTo, globeLayout, greetings } from '../web/globe-layout.mjs'
import { translationLanguages } from '../src/translation-languages.mjs'

const codes = translationLanguages.map(([code]) => code)
const widths = greetings.map(({ text }) => Array.from(text).reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 1 : .6), 0))

test('the tilted globe rotates to the requested greeting through the short arc', () => {
  assert.equal(new Set(greetings.map(({ code }) => code)).size, greetings.length)
  for (const code of codes) {
    const selected = [code]
    const point = globeLayout(aimAt(selected), selected, widths, false).find(p => p.code === code)
    assert.equal(point.role, 0)
    assert.equal(point.opacity, 1)
    assert.ok(Math.hypot(point.x, point.y) < 1e-6)
  }
  assert.ok(Math.abs(angleTo(Math.PI - .01, -Math.PI + .01) - .02) < 1e-6)
})

test('both roles remain readable through rotation, different fonts, narrow windows and swaps', () => {
  for (const a of codes) for (const b of codes) {
    if (a === b) continue
    const selected = [a, b], aim = aimAt(selected)
    assert.deepEqual(aim, aimAt([b, a]))
    for (const compact of [true, false]) for (let n = 0; n < 20; n++) {
      const pose = { yaw: aim.yaw + n * Math.PI / 10, pitch: n ? Math.sin(n) * 1.54 : aim.pitch }
      const items = globeLayout(pose, selected, widths.map(x => x * (compact ? 1.3 : 1)), compact, codes)
      const visible = items.filter(item => item.opacity)
      assert.ok(visible.length > 8)
      assert.deepEqual(visible.filter(p => p.role >= 0).sort((x, y) => x.role - y.role).map(p => p.code), selected)
      for (const p of visible) {
        if (p.role >= 0) assert.equal(selected[p.role], p.code)
        assert.ok(Math.abs(p.x) + p.width / 2 <= 270 && Math.abs(p.y) + p.size / 2 <= 270)
        assert.ok(visible.every(q => p === q || Math.abs(p.x - q.x) >= (p.width + q.width) / 2 ||
          Math.abs(p.y - q.y) >= (p.size + q.size) / 2))
      }
    }
  }
})
