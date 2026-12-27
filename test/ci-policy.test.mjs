import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { classifyChanges } from '../scripts/ci-scope.mjs'

const workflow = parse(await readFile(new URL('../.github/workflows/kernel-smoke.yml', import.meta.url), 'utf8'))
const { scope, 'package-smoke': build } = workflow.jobs

test('reviewable PRs, main and integration candidates reach the right CI entry', () => {
  assert.deepEqual(workflow.on.pull_request, { types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] })
  assert.deepEqual(workflow.on.push, { branches: ['main', 'release/**'], tags: ['v*'] })
  assert.ok(workflow.on.merge_group.types.includes('checks_requested'))
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'))
  assert.equal(workflow.concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}")
  for (const job of [scope, build]) {
    assert.match(job.if, /pull_request\.draft != true/)
    assert.match(job.if, /vars\.IVORAIGE_CI_FULL/)
  }
  assert.equal(build.needs, 'scope')
  assert.match(build.if, /!cancelled\(\).*outputs\.mode != 'planning'/)
  assert.equal(scope.steps.find(step => step.uses?.startsWith('actions/checkout')).with['fetch-depth'], 0)
})

test('the workflow consumes the scope decision and defaults to all platforms without it', () => {
  const full = classifyChanges([])
  assert.match(build.strategy.matrix.os, /fromJSON\(needs\.scope\.outputs\.platforms \|\|/)
  assert.ok(build.strategy.matrix.os.includes(JSON.stringify(full.platforms)))
  const checks = {
    installer: 'windows-installed-entries.mjs', tray: 'tray-actions-windows.mjs',
    desktop: 'owner-window-windows.mjs', mac: 'macos-quit-appkit',
    python: 'unittest discover', smoke: 'npm run smoke:package',
  }
  for (const [key, command] of Object.entries(checks)) {
    assert.ok(full[key] && scope.outputs[key], key)
    const step = build.steps.find(step => step.run?.includes(command))
    assert.ok(step?.if?.includes("needs.scope.outputs." + key + " != 'false'"), command)
  }
  for (const step of build.steps.filter(step => step.uses?.startsWith('actions/upload-artifact')))
    assert.doesNotMatch(step.if, /pull_request|merge_group/)
})
