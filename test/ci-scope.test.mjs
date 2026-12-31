// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyChanges } from '../scripts/ci-scope.mjs'

const dir = 'docs/plan/0.1.x/'
const plan = dir + 'rollout.md'
const modified = path => ({ path, status: 'M', oldMode: '100644', newMode: '100644' })
const added = path => ({ ...modified(path), status: 'A', oldMode: '000000' })
const removed = path => ({ ...modified(path), status: 'D', newMode: '000000' })
const linux = 'ubuntu-latest', win = 'windows-latest', mac = 'macos-latest'
const all = { mode: 'full', platforms: [linux, win, mac],
  desktop: true, tray: true, mac: true, installer: true, python: true, smoke: true }
const light = { mode: 'planning', platforms: [],
  desktop: false, tray: false, mac: false, installer: false, python: false, smoke: false }
const scoped = (platforms, jobs = {}) => ({ ...light, mode: 'scoped', platforms, ...jobs })

test('only ordinary additions and edits of planning pages qualify', () => {
  const docs = [modified(plan), added(dir + 'validation/ui.md'), modified(dir + 'packages/pdf.md'),
    added('docs/plan/follow-ups/issue-1.md'), modified(dir + 'README.md'), modified(dir + 'installation.md')]
  assert.deepEqual(classifyChanges(docs), light)
  for (const change of [
    modified('README.md'), modified(dir + 'host-control-guide.md'), modified('docs/plan/0.1.0/installation-guide.md'),
    modified(dir + 'evidence/a.md'), added('docs/plan/follow-ups/README.md'), added('docs/requirements/a.md'),
    added('docs/assets/0.1.x/ui/a.png'), added(dir + 'validation/sub/a.md'), added('test/fixtures/a.md'),
    removed(dir + 'validation.md'), { ...added(dir + 'validation.md'), newMode: '120000' },
    { ...modified(dir + 'validation.md'), status: 'T', oldMode: '120000' },
  ]) assert.deepEqual(classifyChanges([...docs, change]), scoped([linux]), change.path)
})

test('unknown, incomplete, large and CI or dependency changes run everything', () => {
  for (const changes of [
    [], [{ path: plan }], [modified(plan), modified(plan)], [{ ...modified(plan), status: 'R' }],
    Array.from({ length: 301 }, (_, i) => added(dir + 'packages/item-' + i + '.md')),
  ]) assert.deepEqual(classifyChanges(changes), all)
  for (const path of ['unknown/file', '.node-version', '.github/workflows/kernel-smoke.yml', '.github/actions/x/action.yml',
    'scripts/ci-scope.mjs', 'test/ci-policy.test.mjs', 'package.json', 'package-lock.json', plan + '\n'])
    assert.deepEqual(classifyChanges([modified(plan), modified(path)]), all, path)
})

test('platforms and probes follow the affected runtime, including both sides of moves', () => {
  const cases = [
    [['src/parse.mjs', 'src/cli-text.mjs', 'src/mcp-tools.mjs', 'src/resource-access.mjs', 'src/entry-events.mjs',
      'test/host-contract.test.mjs', 'test/release-signing.test.mjs', 'test/runtime-settings.test.mjs', 'web/document-terms.jsx'], scoped([linux])],
    [['web/app.jsx', 'web/host-session.mjs'], scoped([linux, win], { desktop: true })],
    [['src/app.mjs'], scoped([linux], { smoke: true })],
    [['src/bundles/sources/cordis.patch.yml', 'bundles/ivoraige-model-settings/package.json',
      'scripts/program-bundles.mjs'], scoped([linux, win], { smoke: true })],
    [['src/host-permissions.mjs'], scoped(all.platforms)],
    [['test/host-permissions.test.mjs'], scoped(all.platforms)],
    [['test/host-observation.test.mjs'], scoped([linux, win])],
    [['test/resource-retention.test.mjs', 'test/release-media.test.mjs'], scoped([linux, win])],
    [['installer/windows/setup.iss', 'src/windows-maintenance.mjs', 'README.md'], scoped([win], { installer: true })],
    [['tray/main.cpp', 'test/native/tray-pairing-windows.mjs'], scoped([win], { tray: true })],
    [['test/native/host-build-windows.mjs'], scoped([win], { tray: true })],
    [['src/windows-installation.mjs'], scoped([win], { tray: true, installer: true })],
    [['desktop/src/main.rs'], scoped([win, mac], { desktop: true, mac: true })],
    [['desktop/src/mac_quit.rs'], scoped([mac], { mac: true })],
    [['src/host-client.mjs'], scoped(all.platforms, { desktop: true, tray: true, mac: true })],
    [['src/host-transport.mjs'], scoped(all.platforms, { desktop: true, tray: true, mac: true })],
    [['src/store-lock.mjs', 'test/portable-plugins.test.mjs'], scoped(all.platforms)],
    [['scripts/build-release.mjs'], scoped(all.platforms, { python: true, smoke: true })],
    [['scripts/setup-dsh.mjs', 'src/plugin-install.mjs'], scoped(all.platforms, { smoke: true })],
    [['sidecars/babeldoc/server.py'], scoped([linux, win], { python: true })],
    [['test/build_babeldoc_runtime_test.py'], scoped([linux, win], { python: true })],
    [['scripts/pdf-runtime.mjs'], scoped([linux, win], { python: true })],
    [['scripts/setup-pdf.mjs'], scoped([win], { python: true })],
  ]
  for (const [paths, expected] of cases)
    assert.deepEqual(classifyChanges([modified(plan), ...paths.map(modified)]), expected, paths.join(', '))
  assert.deepEqual(classifyChanges([removed('desktop/src/mac_quit.rs'), added('tray/main.cpp')]),
    scoped([win, mac], { tray: true, mac: true }))
})

test('Git and CLI compare both PR and candidate, falling back on stale or incomplete evidence', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ivoraige-ci-scope-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  const env = { ...clean, GIT_CONFIG_GLOBAL: join(cwd, 'empty-config'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' }
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }).trim()
  // One planning page added on a branch. Reuse its tree for a two-parent
  // PR candidate and then the main push, without a remote or a checkout.
  git('init', '-q', '--object-format=sha1')
  const base = git('commit-tree', git('write-tree'), '-m', 'base')
  mkdirSync(join(cwd, dir), { recursive: true })
  writeFileSync(join(cwd, plan), '# Plan\n')
  git('add', plan)
  const tree = git('write-tree')
  const head = git('commit-tree', tree, '-p', base, '-m', 'head')
  const merge = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'merge')
  git('update-ref', 'HEAD', merge)

  function run(name, options, expected, status = 0) {
    const output = join(cwd, name)
    const child = spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/ci-scope.mjs')], {
      cwd, windowsHide: true, encoding: 'utf8', env: { ...env, EVENT_NAME: 'pull_request', BASE_SHA: base,
        HEAD_SHA: head, GITHUB_SHA: merge, GITHUB_OUTPUT: output, ...options },
    })
    assert.equal(child.status, status, child.stderr)
    const lines = readFileSync(output, 'utf8').trimEnd().split('\n')
    assert.deepEqual(Object.fromEntries(lines.map(line => {
      const [key, value] = line.split('=')
      return [key, key === 'mode' ? value : JSON.parse(value)]
    })), expected)
  }
  run('pr', {}, light)
  run('main', { EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', HEAD_SHA: merge }, light)
  run('stale', { GITHUB_SHA: head }, all)
  writeFileSync(join(cwd, plan), '[broken](missing.md)')
  run('broken', {}, light, 1)
})
