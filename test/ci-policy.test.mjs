import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'

const workflow = parse(await readFile(new URL('../.github/workflows/kernel-smoke.yml', import.meta.url), 'utf8'))

test('CI validates PRs and integration candidates without duplicating every feature push', () => {
  assert.deepEqual(workflow.on.push.branches, ['main', 'release/**'])
  assert.deepEqual(workflow.on.push.tags, ['v*'])
  assert.ok(Object.hasOwn(workflow.on, 'pull_request'))
  assert.deepEqual(workflow.on.merge_group.types, ['checks_requested'])
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'))
  assert.equal(workflow.on.pull_request?.branches, undefined, 'stacked PRs need non-main bases')
  assert.equal(workflow.concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}")
  assert.match(workflow.concurrency.group, /pull_request.number \|\| github.run_id/)
})

test('CI retains native three-platform regression and isolated installation coverage', async () => {
  const job = workflow.jobs['package-smoke']
  assert.deepEqual(job.strategy.matrix.os, ['ubuntu-latest', 'windows-latest', 'macos-latest'])
  assert.equal(job.strategy['fail-fast'], false)
  assert.equal(job['timeout-minutes'], 25)
  const steps = job.steps.filter(step => step.run)
  for (const step of steps) assert.ok(step['timeout-minutes'] > 0 && step['timeout-minutes'] <= 10)
  assert.equal(steps.filter(step => step.run === 'npm run build').length, 1)
  assert.equal(steps.filter(step => step.run === 'npm run test:ci').length, 1)
  assert.equal(steps.filter(step => step.run === 'npm run smoke:package').length, 1)
  for (const command of [
    'python -m unittest discover -s test -p audit_pdf_closure_test.py',
    'python -m unittest discover -s sidecars/babeldoc -p test_server.py',
    'python -m unittest discover -s test -p "build_*_test.py"',
    'python -m unittest discover -s test -p audit_release_archives_test.py',
  ]) assert.equal(steps.filter(step => step.run === command).length, 1)
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.match(pkg.scripts['test:ci'], /--test-timeout=120000/)
  for (const name of ['test', 'test:ci']) {
    assert.match(pkg.scripts[name], /test\/\*\.test\.mjs/)
    assert.match(pkg.scripts[name], /tray\/bridge\.test\.mjs/)
  }
})

test('native-only acceptance retains its own probes on PRs and release candidates', async () => {
  const plans = [
    ['windows-desktop-welcome', 'webview2-welcome', 'test/native/owner-window-windows.mjs',
      ['desktop/**', 'src/**', 'test/native/**', 'scripts/smoke-package-process.mjs']],
    ['windows-desktop-welcome', 'webview2-welcome', 'test/native/windows-installed-entries.mjs', ['installer/**']],
    ['windows-tray', 'tray', 'scripts/tray.mjs --smoke',
      ['tray/**', 'scripts/tray.mjs', 'scripts/shell-domain.mjs', 'src/data-directory.mjs', 'src/host-notification.mjs']],
    ['macos-desktop-quit', 'quit-control', 'macos-quit-appkit', ['desktop/**', 'scripts/desktop-stop.mjs']],
  ]
  for (const [file, job, probe, requiredPaths] of plans) {
    const native = parse(await readFile(new URL(`../.github/workflows/${file}.yml`, import.meta.url), 'utf8'))
    for (const path of requiredPaths) assert.ok(native.on.pull_request.paths.includes(path),
      `${file} must run when ${path} changes`)
    assert.ok(native.on.push.branches.includes('release/**'))
    assert.ok(native.on.push.tags.includes('v*'))
    assert.ok(Object.hasOwn(native.on, 'merge_group'))
    assert.ok(Object.hasOwn(native.on, 'workflow_dispatch'))
    assert.ok(native.jobs[job].steps.some(step => step.run?.includes(probe)))
    assert.equal(native.jobs[job].steps.some(step => step.run?.includes('tray/bridge.test.mjs')), false,
      'tray bridge unit tests already run in the standard cross-platform suite')
  }
})
