// SPDX-License-Identifier: MIT
// Run under the installed private Node in an offline Windows Sandbox.
// All plugin and document operations use the installed console launcher.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { makePdf } from './pdf-component.mjs'

assert.equal(process.platform, 'win32')
assert.equal(process.env.USERNAME, 'WDAGUtilityAccount')
assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal))
assert.equal(process.argv.length, 4, 'Usage: node windows-plugin-delivery.mjs PLUGIN.tar NEW_RESULTS')
const manifestPath = resolve(process.argv[2])
const results = resolve(process.argv[3])
mkdirSync(results)
const version = dirname(dirname(process.execPath))
const install = dirname(dirname(version))
const cli = join(install, 'ivoraige-cli.exe')
const state = JSON.parse(readFileSync(join(install, 'maintenance/installation.json'), 'utf8'))
assert.equal(join(install, 'versions', state.active.id), version)
const data = join(process.env.LOCALAPPDATA, 'ivoraige-plugin-' + crypto.randomUUID())
mkdirSync(data)
const directory = join(data, 'settings'), storePath = join(data, 'store.sqlite')
process.env.PATH = join(process.env.SystemRoot, 'System32')
process.env.IVORAIGE_DATA_DIR = data
delete process.env.NODE_PATH
const report = { success: false, commands: 0, version: state.active.version }
function stage(value) {
  report.stage = value
  writeFileSync(join(results, 'delivery.json'), JSON.stringify(report, null, 2) + '\n')
}

const run = (...args) => runFor(storePath, ...args)
function runFor(store, ...args) {
  const child = spawnSync(cli, ['--json', '--store', store, '--settings-dir', directory, ...args], {
    cwd: data, windowsHide: true, encoding: 'utf8', timeout: 180_000 })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(args[0] + ' failed: ' + (child.stderr || child.stdout).slice(-800))
  report.commands++
  const lines = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
  if (args[0] === 'plugins' && args[1] !== 'list') {
    const [receipt, result] = lines
    assert.equal(result.task.taskId, receipt.taskId)
    assert.deepEqual(result.activationResult, { id: 'babeldoc', action: args[1], applied: true })
    return result
  }
  assert.equal(lines.length, 1)
  return lines[0]
}

const target = ['--target-lang', 'zh']
function render(docId, name, ...options) {
  const path = join(data, name + '.pdf')
  const result = run('export', docId, '--format', 'pdf', '--out', path, ...target, ...options)
  const task = run('task', result.taskId).task
  assert.equal(task.state, 'succeeded', JSON.stringify(task.error))
  assert.equal(readFileSync(path).subarray(0, 5).toString(), '%PDF-')
  report[name] = statSync(path).size
  return result.snapshotId
}

try {
  stage('package')
  for (const name of ['node', 'pnpm', 'python', 'python3']) {
    assert.equal(spawnSync('where.exe', [name], { cwd: data, windowsHide: true }).status, 1)
  }
  assert.ok(!existsSync(join(version, 'app/plugins/babeldoc')))
  const status = () => run('plugins', 'list').plugins.find(item => item.id === 'babeldoc')
  const change = (action, store = storePath) => runFor(store, 'plugins', action, 'babeldoc',
    ...(action === 'install' ? ['--file', manifestPath] : []))
  assert.equal((await status()).installed, false)
  await change('install')
  const initial = await status()
  assert.ok(initial.installed && initial.enabled && initial.managed && initial.active && initial.ready)
  report.plugin = initial

  stage('import')
  const pdf = join(data, 'sample.pdf')
  writeFileSync(pdf, makePdf())
  const doc = run('import', pdf, '--adapter', 'babeldoc', '--source-lang', 'en').document
  assert.equal(doc.sourceAdapterId, 'babeldoc')
  assert.equal(doc.sourceAdapterVersion, initial.adapterVersion)
  stage('accept')
  const units = run('units', doc.id, ...target).items.filter(unit => unit.translatable)
  assert.equal(units.length, 1)
  assert.equal(units[0].sourceText.trim(), 'The sample remained stable.')
  const revision = run('edit', units[0].id, ...target, '--text', '样本保持稳定。').revision
  run('accept', revision.id)
  stage('export')
  const snapshot = render(doc.id, 'first')
  assert.ok(snapshot)
  stage('disable')
  await change('disable')
  assert.equal((await status()).enabled, false)
  const text = join(data, 'sample.txt')
  writeFileSync(text, 'A plain text document.')
  assert.ok(run('import', text, '--source-lang', 'en').document.id)
  report.textWithoutPlugin = true
  stage('enable')
  await change('enable')
  assert.equal(render(doc.id, 'replay', '--snapshot', snapshot), snapshot)
  stage('shared-profile')
  const second = join(data, 'second library')
  mkdirSync(second)
  const other = join(second, 'store.sqlite')
  const peer = runFor(other, 'import', pdf, '--adapter', 'babeldoc', '--source-lang', 'en').document
  assert.ok(peer.id && existsSync(join(second, 'pdf')))
  stage('remove')
  await change('remove', other)
  assert.equal((await status()).installed, false)
  assert.equal(run('snapshots', doc.id, snapshot).snapshot.id, snapshot)
  report.historyAfterRemoval = true
  stage('reinstall')
  await change('install', other)
  assert.deepEqual(await status(), initial)
  assert.equal(render(doc.id, 'restored', '--snapshot', snapshot), snapshot)
  report.exactRestore = true
  const source = join(data, 'original.pdf')
  run('export', doc.id, '--format', 'pdf', '--out', source, '--content-mode', 'source')
  assert.deepEqual(readFileSync(source), readFileSync(pdf))
  report.originalPreserved = true
  const peerSource = join(second, 'original.pdf')
  runFor(other, 'export', peer.id, '--format', 'pdf', '--out', peerSource, '--content-mode', 'source')
  assert.deepEqual(readFileSync(peerSource), readFileSync(pdf))
  report.sharedProfile = true
  report.success = true
  stage('done')
} catch (error) {
  report.error = String(error.message).slice(0, 850)
  report.code = error.code
  stage(report.stage)
  process.exitCode = 1
}
