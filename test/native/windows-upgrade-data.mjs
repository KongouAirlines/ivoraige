// SPDX-License-Identifier: MIT
// Run one stage at a time with the active installation's Node in a fresh, offline Sandbox.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces, userInfo } from 'node:os'
import { join, resolve } from 'node:path'

const [stage, install, folder] = process.argv.slice(2)
assert.ok(['create', 'check', 'edit', 'replay'].includes(stage) && install && folder,
  'Usage: node windows-upgrade-data.mjs create|check|edit|replay INSTALL_ROOT FIXTURE_DIR')
assert.equal(process.platform, 'win32')
assert.equal(userInfo().username, 'WDAGUtilityAccount')
assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal))
assert.ok(!process.env.IVORAIGE_DATA_DIR && !process.env.IVORAIGE_STORE, 'Use the default guest library')
const store = join(process.env.LOCALAPPDATA, 'ivoraige', 'store.sqlite')
assert.equal(existsSync(store), stage !== 'create', 'Expected a fresh library only at creation')
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const { active, installId } = read(join(install, 'maintenance', 'installation.json'))
assert.equal(process.execPath.toLowerCase(), resolve(install, 'versions', active.id, 'runtime', 'node.exe').toLowerCase())
const target = ['--target-lang', 'zh-CN']
function run(...args) {
  const child = spawnSync(resolve(install, 'ivoraige-cli.exe'), ['--json', ...args],
    { cwd: folder, windowsHide: true, encoding: 'utf8', timeout: 60_000 })
  if (child.error) throw child.error
  assert.equal(child.status, 0, args[0] + ' failed: ' + child.stderr.trim())
  return JSON.parse(child.stdout)
}
const call = (name, input) => run('call', name, '--set', JSON.stringify(input))

function seed() {
  mkdirSync(folder)
  const file = resolve(folder, 'sample.md')
  writeFileSync(file, '# Upgrade sample\n\n```txt\nkeep me\n```\n')
  const docId = run('import', file, '--source-lang', 'en', '--source-id', 'sample:upgrade').document.id
  const unitId = run('units', docId, ...target).items[0].id
  const projectId = call('createProject', { title: 'Upgrade sample' }).project.id
  call('addProjectDocument', { projectId, docId })
  const { libraryId } = call('saveProjectTermLibrary', { name: 'Upgrade terms', entries: [
    { source: 'sample', target: '样本', sourceLanguage: 'en', targetLanguage: 'zh-CN', category: 'general', status: 'confirmed' },
  ] }).library
  call('updateProjectTerms', { projectId, expectedSelectionId: null, libraryIds: [libraryId] })
  return { docId, unitId, projectId, libraryId }
}

function exported({ snapshotId, revisionId, text, taskId }) {
  const { task } = run('task', taskId)
  assert.equal(task.state, 'succeeded')
  assert.equal(task.stats.llmCalls, 0)
  const bytes = readFileSync(task.artifacts[0].path)
  const output = JSON.parse(bytes)
  assert.equal(output.snapshotId, snapshotId)
  assert.equal(output.units[0].decision.revisionId, revisionId)
  assert.equal(output.units[0].text, text)
  return { sha256: createHash('sha256').update(bytes).digest('hex'), llmCalls: task.stats.llmCalls }
}

const first = stage === 'create' ? seed() : read(join(folder, 'create.json'))
const current = stage === 'replay' ? read(join(folder, 'edit.json')) : first
const { docId, unitId, projectId, libraryId } = first

if (stage !== 'create') {
  assert.equal(installId, first.installId, 'Use the same installation throughout the upgrade')
  if (stage === 'edit') assert.notEqual(active.version, first.version, 'Install the next build before editing')
  else assert.equal(active.version, first.version, 'Reopen the original build for this check')
  assert.equal(run('documents', docId).document.projectId, projectId)
  assert.equal(run('unit', unitId, ...target).unit.acceptedRevisionId, current.revisionId)
  assert.deepEqual(call('getProjectTerms', { projectId }).terms.libraryIds, [libraryId])
  assert.equal(call('getProjectTermLibrary', { libraryId }).library.entries[0].target, '样本')
}
const result = { stage, version: active.version, installId, docId, unitId, projectId, libraryId }
if (stage === 'create' || stage === 'edit') {
  const previous = first.revisionId
  const text = stage === 'create' ? '升级样本' : '修订后的升级样本'
  const { revision } = run('edit', unitId, ...target, '--text', text,
    ...(previous ? ['--base-revision', previous] : []))
  run('accept', revision.id, ...(previous ? ['--expected-accepted', previous] : []))
  const { taskId, snapshotId } = run('export', docId, ...target, '--format', 'json')
  Object.assign(result, { revisionId: revision.id, text, snapshotId, taskId })
  Object.assign(result, exported(result))
  writeFileSync(join(folder, stage + '.json'), JSON.stringify(result) + '\n', { flag: 'wx' })
} else {
  result.verified = []
  for (const saved of stage === 'check' ? [first] : [first, current]) {
    const { snapshotId, sha256 } = saved
    const original = exported(saved)
    assert.equal(original.sha256, sha256)
    if (stage === 'replay') {
      const { taskId } = run('export', docId, ...target, '--format', 'json', '--snapshot', snapshotId)
      assert.deepEqual(exported({ ...saved, taskId }), original)
    }
    result.verified.push({ snapshotId, ...original })
  }
}
console.log(JSON.stringify(result))
