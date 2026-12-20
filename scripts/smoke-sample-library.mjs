import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createApp } from '../src/app.mjs'
import { KernelError } from '../src/errors.mjs'
import { Service } from '../dist/dsh.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const unknownCheckout = reason => ({ commit: null, workingTreeChanges: null, kind: 'unknown', reason })
const gitFailure = (step, result) => ({ commit: null, workingTreeChanges: null, kind: 'error',
  reason: result.error?.code === 'ETIMEDOUT' ? 'git_timeout' : result.error ? 'git_spawn_failed'
    : result.signal ? 'git_signal' : 'git_command_failed', step,
  detail: result.error?.message ?? result.stderr?.trim() ?? `exit ${result.status}` })

function gitMetadataEnvironment(configFile) {
  const env = { ...process.env, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: configFile, GIT_CONFIG_SYSTEM: configFile }
  // These variables can redirect repository discovery, HEAD, or index status away
  // from the explicit -C directory. Global/system Git config can also change
  // status (for example, core.excludesFile). Preserve repository-local config.
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase() // Environment keys can be case-insensitive on Windows.
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CEILING_DIRECTORIES|CONFIG_PARAMETERS)$/.test(name) ||
        /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(name)) delete env[key]
  }
  return env
}

// The runner boundary permits deterministic spawn and timeout regressions without changing Git.
export function checkout(directory, { runner = spawnSync } = {}) {
  // Git for Windows cannot open Node's os.devNull (\\.\nul) as a config file.
  const configDir = mkdtempSync(join(tmpdir(), 'ivoraige-git-config-'))
  try {
    const configFile = join(configDir, 'empty.gitconfig')
    writeFileSync(configFile, '')
    return checkoutWithConfig(directory, runner, gitMetadataEnvironment(configFile))
  } finally { rmSync(configDir, { recursive: true, force: true }) }
}

function checkoutWithConfig(directory, runner, env) {
  const run = (step, args) => runner('git', ['-C', directory, ...args],
    { encoding: 'utf8', timeout: 5_000, maxBuffer: 1024 * 1024,
      env })
  const top = run('top', ['rev-parse', '--show-toplevel'])
  if (top.error || top.signal) return gitFailure('top', top)
  if (top.status !== 0) {
    if (top.status === 128 && /^fatal: not a git repository\b/.test(top.stderr?.trim() ?? ''))
      return unknownCheckout('not_repository')
    return gitFailure('top', top)
  }
  if (!top.stdout?.trim()) return gitFailure('top', { ...top, stderr: 'empty Git top-level path' })
  // An extracted source tree inside another repository does not inherit its commit.
  // Native canonicalization also resolves Windows short-name aliases (RUNNER~1).
  if (realpathSync.native(top.stdout.trim()) !== realpathSync.native(directory))
    return unknownCheckout('nested_source_tree')
  const head = run('head', ['rev-parse', 'HEAD'])
  if (head.error || head.signal) return gitFailure('head', head)
  if (head.status !== 0) return gitFailure('head', head)
  const status = run('status', ['status', '--porcelain', '--untracked-files=normal'])
  if (status.error || status.signal || status.status !== 0) return gitFailure('status', status)
  return { commit: head.stdout.trim(), workingTreeChanges: Boolean(status.stdout.trim()), kind: 'git' }
}

// -I ignores PYTHONPATH and the current directory. Resolve both module files from the
// explicitly supplied source tree before running the CLI, so a global install cannot pass.
const boundSamplelib = String.raw`
import importlib.util
import json
from pathlib import Path
import runpy
import sys

root = Path(sys.argv[1]).resolve(strict=True)
source = root / 'src'
package = (source / 'samplelib' / '__init__.py').resolve()
cli = (source / 'samplelib' / 'cli.py').resolve()
for target in (package, cli):
    if not target.is_relative_to(source):
        raise RuntimeError(f'samplelib module escapes supplied root: {target}')
    if not target.is_file():
        raise RuntimeError(f'missing samplelib module in supplied root: {target}')
sys.path.insert(0, str(source))
for name, expected in (('samplelib', package), ('samplelib.cli', cli)):
    spec = importlib.util.find_spec(name)
    actual = Path(spec.origin).resolve() if spec and spec.origin else None
    if actual != expected:
        raise RuntimeError(f'{name} origin mismatch: expected {expected}, got {actual}')
Path(sys.argv[2]).write_text(json.dumps({'packageFile': str(package), 'moduleFile': str(cli)}) + '\n')
sys.argv = [str(cli), *sys.argv[3:]]
runpy.run_module('samplelib.cli', run_name='__main__')
`

// This is a synthetic integration smoke, not a sample catalog or observation exporter.
// It deliberately uses a real temporary store, manual revisions, task exports and restart.
// The original Markdown check also runs against the accepted-only samplelib.
// The opt-in TXT cases exercise real admission, retry and direct-task binding.
const txtCases = [
  { name: 'accepted', mode: 'accepted-translation', expected: ['revision', 'skip', 'skip'] },
  { name: 'current-fallback', mode: 'current-translation', expected: ['accepted', 'not-needed', 'request-envelope'] },
  { name: 'direct-fallback', mode: 'direct-translation', expected: ['revision', 'not-needed', 'request-envelope'] },
  { name: 'current-retried', mode: 'current-translation', expected: ['accepted', 'not-needed', 'draft'] },
  { name: 'direct-success', mode: 'direct-translation', expected: ['revision', 'not-needed', 'revision'] },
]

async function exerciseModes(app, exported, calls) {
  const targetLang = 'zh-CN'
  const { id: projectId } = await app.records.createProject('Export contracts')
  const { document } = await app.records.importDocument({
    format: 'txt', content: 'Open the window.\n\n7.25\n\nLeave by the east gate.',
  }, { projectId, sourceId: 'original:samplelib-modes-0.1.x', language: 'en' })
  const units = app.records.listUnits(document.id, { targetLang })
  assert.equal(units.length, 3)
  const revision = await app.records.writeRevision(units[0].id, { targetLang, text: '请开窗。', baseRevisionId: null })
  await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
  await exported(document, 'txt-source', { contentMode: 'source' })

  let reject = false
  class OfflineFixture extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    async translate({ basis }) {
      calls.push(basis.sourceText)
      assert.ok([units[0].sourceText, units[2].sourceText].includes(basis.sourceText))
      if (reject && basis.sourceText === units[2].sourceText)
        throw new KernelError('UPSTREAM_FAILURE', 'Controlled rejection',
          { stage: 'model', diagnostic: 'request-envelope' })
      return { text: basis.sourceText === units[2].sourceText ? '请从东门离开。' : '请把窗户打开。', modelId: 'offline-fixture' }
    }
  }
  await app.ctx.plugin(OfflineFixture)
  async function translate(settings) {
    const { taskId } = await app.tasks.submit(document.id, { targetLang, ...settings })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return taskId
  }

  let previous
  for (const { name, mode, expected } of txtCases) {
    reject = expected.includes('request-envelope')
    const settings = { contentMode: mode, targetLang }
    if (mode === 'accepted-translation') settings.onMissingAccepted = 'skip'
    if (mode === 'current-translation') {
      const before = calls.length
      const taskId = await translate({ mode: 'careful', fillMissing: true, ...(previous ? { retryFailedFrom: previous } : {}) })
      if (previous) assert.deepEqual(calls.slice(before), [units[2].sourceText])
      previous = taskId
    }
    if (mode === 'direct-translation') settings.translationTaskId = await translate({ mode: 'direct' })
    const data = JSON.parse(await exported(document, 'txt-' + name, settings))
    assert.equal(data.translationTaskId, settings.translationTaskId)
    assert.equal(data.contentMode, mode)
    assert.deepEqual(data.units.map(({ decision: d }) => d.status ?? d.reason ?? d.type), expected)
  }
}

export async function createFrozenFixture(directory, { allModes = false } = {}) {
  directory = resolve(directory)
  const ivoraige = checkout(root)
  await mkdir(dirname(directory), { recursive: true })
  // A prior run must never be mistaken for this run or overwritten.
  await mkdir(directory)
  const options = { store: join(directory, 'records.sqlite'), exportDir: join(directory, 'exports') }
  let app
  try {
    app = await createApp(options)
    assert.equal(app.ctx.get('llm'), undefined)
    assert.equal(app.ctx.get('ivoraige.translationModel'), undefined)
    const content = '# Contract example\n\nThis original sentence is deliberately retained.\n\n```js\nconst answer = 42\n```\n'
    const { document } = await app.records.importDocument({ format: 'md', content },
      { sourceId: 'original:samplelib-contract-0.1.x', language: 'en' })
    const units = app.records.listUnits(document.id, { targetLang: 'zh-CN' })
    assert.equal(units.length, 3)
    const revision = await app.records.writeRevision(units[0].id,
      { targetLang: 'zh-CN', text: '契约示例', baseRevisionId: null })
    await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })

    const saved = [], calls = []
    async function exported(doc, name, settings) {
      const before = calls.length
      const submitted = await app.tasks.exportDocument(doc.id, { ...settings, outputs: [{ format: 'json' }] })
      const task = await app.tasks.wait(submitted.taskId)
      assert.equal(task.state, 'succeeded', task.error?.message)
      assert.equal(task.stats.llmCalls, 0)
      assert.equal(calls.length, before)
      assert.equal(task.artifacts[0].snapshotId, settings.snapshotId ?? submitted.snapshotId)
      const bytes = await readFile(task.artifacts[0].path)
      await writeFile(join(directory, name + '.json'), bytes, { flag: 'wx' })
      if (!settings.snapshotId) {
        const { contentMode, targetLang } = settings
        saved.push({ doc, name, bytes, replay: { contentMode, targetLang, snapshotId: submitted.snapshotId } })
      }
      return bytes
    }

    await exported(document, 'source', { contentMode: 'source' })
    const translated = await exported(document, 'translated',
      { contentMode: 'accepted-translation', targetLang: 'zh-CN', onMissingAccepted: 'skip' })
    assert.deepEqual(JSON.parse(translated).units.map(unit => unit.decision.type),
      ['revision', 'skip', 'keepOriginal'])
    if (allModes) await exerciseModes(app, exported, calls)
    await app.dispose()
    app = await createApp(options)
    assert.equal(app.ctx.get('llm'), undefined)
    assert.equal(app.ctx.get('ivoraige.translationModel'), undefined)
    for (const { doc, name, bytes, replay } of saved)
      assert.deepEqual(await exported(doc, name + '-replay', replay), bytes)
    const summary = { ivoraige, node: process.version,
      input: allModes ? 'original synthetic Markdown and TXT' : 'original synthetic Markdown', units: 3,
      decisions: { revision: 1, skip: 1, keepOriginal: 1 },
      ...(allModes ? { offlineFixtureCalls: calls.length, replayedSnapshots: saved.length } : {}),
      llmCalls: 0, restartReplay: 'byte-identical', pdf: 'not_run', ocr: 'not_run',
      translationQuality: 'not_assessed', visualQuality: 'not_assessed' }
    await writeFile(join(directory, 'kernel-check.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' })
    return summary
  } finally { await app?.dispose() }
}

export function parseArguments(args) {
  const options = {}
  const usage = 'Expected --samplelib-root PATH --python PYTHON --output NEW_DIRECTORY [--modes all]'
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]
    const value = args[index + 1]
    if (!['--samplelib-root', '--python', '--output', '--modes'].includes(key) ||
        !value || value.startsWith('--') || Object.hasOwn(options, key))
      throw new Error(usage)
    options[key] = value
  }
  if (!options['--samplelib-root'] || !options['--python'] || !options['--output'] ||
      (options['--modes'] && options['--modes'] !== 'all')) throw new Error(usage)
  return { samplelibRoot: resolve(options['--samplelib-root']), python: options['--python'],
    output: resolve(options['--output']), allModes: options['--modes'] === 'all' }
}

async function auditPair(samplelibRoot, python, output, name) {
  const prefix = name ? 'samplelib-txt-' + name : 'samplelib'
  const file = suffix => join(output, prefix + suffix)
  const reportPath = file('-report.json')
  const result = spawnSync(python, ['-I', '-B', '-c', boundSamplelib, samplelibRoot,
    file('-module.json'), '--root', samplelibRoot, 'ivoraige-exports',
    '--source-export', join(output, name ? 'txt-source.json' : 'source.json'),
    '--translation-export', join(output, name ? 'txt-' + name + '.json' : 'translated.json'),
    '--output', reportPath], { cwd: samplelibRoot,
    encoding: 'utf8', shell: false, timeout: 30_000, maxBuffer: 1024 * 1024 })
  await writeFile(file('.stdout.log'), result.stdout ?? '', { flag: 'wx' })
  await writeFile(file('.stderr.log'), result.stderr ?? '', { flag: 'wx' })
  const execution = { exitCode: result.status, signal: result.signal,
    error: result.error ? { code: result.error.code, message: result.error.message } : null }
  await writeFile(file('-execution.json'), JSON.stringify(execution, null, 2) + '\n', { flag: 'wx' })
  if (result.error || result.signal || result.status !== 0)
    throw new Error(`samplelib ivoraige-exports failed (${result.error?.code ?? result.signal ?? `exit ${result.status}`}). Inspect ${prefix}-execution.json and retained stdout/stderr in the run directory.`)
  const report = JSON.parse(await readFile(reportPath, 'utf8'))
  assert.equal(report.scope, 'ivoraige_frozen_export_integrity')
  assert.equal(report.status, 'pass')
  assert.equal(report.counts?.source_units, 3)
  return report
}

function checkMode(report, { name, mode, expected }) {
  const count = label => expected.filter(value => value === label).length
  const fallbacks = count('request-envelope')
  const skip = count('skip')
  const keepOriginal = count('not-needed') + fallbacks
  assert.equal(report.translation_mode, mode, name + ' requires mode-aware samplelib')
  assert.equal(report.translation_completeness, 'not_assessed')
  assert.equal(report.capture_summary_status, 'not_available')
  assert.equal(report.counts.export_units, 3)
  assert.equal(report.explicit_skips, skip > 0)
  assert.equal(report.explicit_fallbacks, fallbacks > 0)
  assert.equal(report.counts.fallbacks, fallbacks)
  assert.deepEqual(report.counts.decisions, { revision: 3 - skip - keepOriginal, skip, keepOriginal })
  assert.deepEqual(report.counts.revision_statuses,
    { draft: count('draft'), accepted: count('accepted'), unspecified: count('revision') })
  assert.deepEqual(report.counts.keep_original_reasons, {
    'not-needed': count('not-needed'), 'request-envelope': fallbacks, 'context-echo': 0,
    'placeholder-mismatch': 0, 'model-failure': 0, unspecified: 0,
  })
  return { name, mode, decisions: report.counts.decisions, fallbacks,
    revisionStatuses: report.counts.revision_statuses, keepOriginalReasons: report.counts.keep_original_reasons }
}

export async function smokeSampleLibrary({ samplelibRoot, python, output, allModes = false }) {
  samplelibRoot = resolve(samplelibRoot)
  output = resolve(output)
  const samplelib = checkout(samplelibRoot)
  const summary = await createFrozenFixture(output, { allModes })
  const report = await auditPair(samplelibRoot, python, output)
  assert.equal(report.explicit_skips, true)
  assert.deepEqual(report.counts?.decisions, summary.decisions)
  if (allModes) {
    summary.txt = []
    for (const spec of txtCases)
      summary.txt.push(checkMode(await auditPair(samplelibRoot, python, output, spec.name), spec))
  }
  const complete = { ...summary, samplelib, samplelibAfter: checkout(samplelibRoot),
    samplelibModule: JSON.parse(await readFile(join(output, 'samplelib-module.json'), 'utf8')),
    integrity: 'pass' }
  await writeFile(join(output, 'summary.json'), JSON.stringify(complete, null, 2) + '\n', { flag: 'wx' })
  return complete
}

if (process.argv[1] && realpathSync.native(resolve(process.argv[1])) ===
    realpathSync.native(fileURLToPath(import.meta.url))) {
  try { console.log(JSON.stringify(await smokeSampleLibrary(parseArguments(process.argv.slice(2))), null, 2)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
