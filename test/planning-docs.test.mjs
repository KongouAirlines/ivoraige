// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPlanningDocs } from '../scripts/check-planning-docs.mjs'

const plan = 'docs/plan/0.1.x/'
const rollout = plan + 'rollout.md'
const work = plan + 'work-packages.md'
const detail = plan + 'packages/example.md'
const cases = plan + 'validation/example.md'
const followup = 'docs/plan/follow-ups/package-check.md'
const files = {
  [rollout]: '| 11 插件 | [条目](work-packages.md#工作包) |\n| 15 测试 | `[示例](none.md)` |',
  [work]: '# 工作包\n| P01 | [详情](packages/example.md#p01) |',
  [detail]: '## P01\n<a id="activation"></a>',
  [cases]: '### V03 启动\n### P01',
  [followup]: '# 核对\n- ID: package-check\n- 状态: 待评估\n- 实施分支／PR: —',
}

function check(overrides) {
  const current = { ...files, ...overrides }
  checkPlanningDocs(Object.keys(overrides), {
    files: new Set(Object.keys(current)), read: file => current[file], previous: file => files[file],
  })
}

test('planning links resolve headings and preserve explicit anchors', () => {
  check(files)
  assert.throws(() => check({ [work]: files[work].replace('example.md', 'missing.md') }), /missing target/)
  assert.throws(() => check({ [rollout]: files[rollout].replace('#工作包', '#旧标题') }), /broken anchor/)
  assert.throws(() => check({ [detail]: '## P01' }), /missing anchor #activation/)
})

test('work can move in the schedule without losing its identity or validation', () => {
  check({ [rollout]: files[rollout].split('\n').reverse().join('\n') })
  assert.throws(() => check({ [rollout]: files[rollout].replace('15', '11') }), /duplicate ID 11/)
  assert.throws(() => check({ [cases]: '### P01' }), /missing ID V03/)
  assert.throws(() => check({ [detail]: '<a id="activation"></a>' }), /missing heading P01/)
  assert.throws(() => check({ [followup]: files[followup].replace('package-check', 'other') }), /ID must match/)
})
