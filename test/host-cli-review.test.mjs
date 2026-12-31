import './fixtures/host-test-env.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runCli } from '../src/cli.mjs'

function capture() {
  const calls = []
  const app = { reused: true, cli: { invoke: async (operation, input) => {
    calls.push({ operation, input })
    return { apiVersion: '2.0', ok: true }
  } } }
  const stream = { write() {} }
  return { app, calls, stream }
}

test('CLI resolves owner-side filesystem arguments from caller cwd', async () => {
  const originalCwd = process.cwd()
  // chdir/getcwd resolves system aliases such as macOS /var -> /private/var.
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'ivoraige-cli-cwd-')))
  const { app, calls, stream } = capture()
  try {
    process.chdir(cwd)
    assert.notEqual(cwd, originalCwd)
    assert.equal(await runCli(['import', '--path', 'input.txt', '--source-lang', 'en'],
      { app, stdout: stream, stderr: stream }), 0)
    assert.equal(calls.at(-1).input.path, resolve(cwd, 'input.txt'))
    assert.equal(calls.at(-1).input.sourceId, 'path:input.txt')
    assert.equal(await runCli(['import', 'positional.txt', '--source-lang', 'en'],
      { app, stdout: stream, stderr: stream }), 0)
    assert.equal(calls.at(-1).input.path, resolve(cwd, 'positional.txt'))
    assert.equal(calls.at(-1).input.sourceId, 'path:positional.txt')
    assert.equal(await runCli(['export', 'doc', '--format', 'md', '--target-lang', 'zh-CN', '--out', 'out.md'],
      { app, stdout: stream, stderr: stream }), 0)
    assert.equal(calls.at(-1).input.outputs[0].out, resolve(cwd, 'out.md'))
    assert.equal(await runCli(['components', 'local', '--path', 'manifest.json', '--no-wait'],
      { app, stdout: stream, stderr: stream }), 0)
    assert.equal(calls.at(-1).input.path, resolve(cwd, 'manifest.json'))
    assert.equal(await runCli(['plugins', 'install', 'babeldoc', '--file', 'local plugin.tar', '--no-wait'],
      { app, stdout: stream, stderr: stream }), 0)
    assert.deepEqual(calls.at(-1), { operation: 'pluginChange',
      input: { action: 'install', id: 'babeldoc', path: resolve(cwd, 'local plugin.tar') } })
    assert.equal(await runCli(['plugins', 'install', 'mineru', '--confirm', '--no-wait'],
      { app, stdout: stream, stderr: stream }), 0)
    assert.deepEqual(calls.at(-1).input, { action: 'install', id: 'mineru', confirm: true })
  } finally {
    process.chdir(originalCwd)
    await rm(cwd, { recursive: true, force: true })
  }
})

test('plugins leave a prepared change for the resident owner without closing it', async () => {
  const replies = []
  const app = { reused: true, cli: { invoke: async (name, params) => {
    if (name === 'pluginChange') {
      assert.deepEqual(params, { id: 'babeldoc', action: 'disable' })
      return { taskId: 'pending' }
    }
    assert.equal(name, 'componentTask')
    return { task: { taskId: params.taskId, state: 'completed', restartRequired: true } }
  } } }
  assert.equal(await runCli(['plugins', 'disable', 'babeldoc', '--json'],
    { app, stdout: { write: line => replies.push(JSON.parse(line)) } }), 0)
  assert.deepEqual(replies.at(-1), { task: { taskId: 'pending', state: 'completed', restartRequired: true } })
})

test('--url requires an explicitly selected store', async () => {
  let output = ''
  const code = await runCli(['--url', 'http://127.0.0.1:8787', 'documents'],
    { stdout: { write() {} }, stderr: { write(value) { output += value } } })
  assert.notEqual(code, 0)
  assert.match(output, /--url requires an explicit --store/)
})

test('--url without a resident owner reports the selected-store requirement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-cli-url-'))
  let output = ''
  const stdout = { write() {} }
  const stderr = { write(value) { output += value } }
  try {
    const code = await runCli(['--store', join(directory, 'store.sqlite'), '--url', 'http://127.0.0.1:8787', 'documents'],
      { stdout, stderr })
    assert.notEqual(code, 0)
    assert.match(output, /--url requires a resident owner for the selected --store/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('relative CLI import retains its pre-upgrade identity and deduplicates', async t => {
  const { createApp } = await import('../src/app.mjs')
  const { writeFile } = await import('node:fs/promises')
  const cwd = process.cwd()
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-cli-identity-'))
  const app = await createApp({ store: join(dir, 'store.sqlite') })
  t.after(async () => { process.chdir(cwd); await app.dispose(); await rm(dir, { recursive: true, force: true }) })
  process.chdir(dir)
  await writeFile('a.txt', 'A stable document.')
  // Simulate the identity used by the pre-upgrade CLI.
  const first = await app.operations.invoke('importDocument', { path: 'a.txt', language: 'en', origin: 'cli' })
  let output = ''
  const stream = { write: value => { output += value } }
  assert.equal(await runCli(['import', '--path', 'a.txt', '--source-lang', 'en', '--json'],
    { app, stdout: stream, stderr: stream }), 0, output)
  const next = JSON.parse(output)
  assert.equal(next.document.sourceId, 'path:a.txt')
  assert.equal(next.document.id, first.document.id)
  assert.equal(next.deduplicated, true)
})

test('owner CLI dispatch respects disabled, removed and closed entry lifecycle', async t => {
  const { createApp } = await import('../src/app.mjs')
  const { ownerCli } = await import('../src/cli-entry.mjs')
  const absent = await createApp({ entries: { cli: false } })
  const app = await createApp({})
  t.after(async () => { await app.dispose(); await absent.dispose() })
  await assert.rejects(ownerCli(absent, 'capabilities', {}), { code: 'COMPONENT_MISSING' })
  assert.ok(await ownerCli(app, 'capabilities', {}))
  app.cli.close()
  await assert.rejects(ownerCli(app, 'capabilities', {}), { code: 'COMPONENT_MISSING' })
})

test('CLI identity explicitly supplied by the caller is not replaced', async () => {
  const { app, calls, stream } = capture()
  assert.equal(await runCli(['import', '--path', 'input.txt', '--source-id', 'stable-id', '--source-lang', 'en'],
    { app, stdout: stream, stderr: stream }), 0)
  assert.equal(calls.at(-1).input.sourceId, 'stable-id')
})

test('self-owned generic task rejection recommends store-selected owner without URL fallback', async t => {
  const { createApp } = await import('../src/app.mjs')
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-cli-task-guidance-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = join(directory, 'store.sqlite')
  let stdout = '', stderr = ''
  const code = await runCli(['--store', store, '--json', 'call', 'importDocument', '--set',
    JSON.stringify({ path: join(directory, 'must-not-be-read.txt'), language: 'en' })], {
    stdout: { write: value => { stdout += value } },
    stderr: { write: value => { stderr += value } },
  })
  assert.equal(code, 2)
  assert.equal(JSON.parse(stdout).error.code, 'INVALID_ARGUMENT')
  assert.match(stderr, /waiting CLI alias or a resident owner selected by --store/)
  assert.doesNotMatch(stderr, /--url/)
  const app = await createApp({ store, settingsDir: join(directory, 'settings'),
    components: { directory: join(directory, 'components') } })
  try { assert.deepEqual(app.records.listTasks(), []) }
  finally { await app.dispose() }
})
