// SPDX-License-Identifier: MIT
// Run inside a core slot. The terminal is scripted, both clients use the
// installed modules and the tray client is a separate process on every open.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { terminal } from '../fixtures/setup-terminal.mjs'

const dataDir = process.argv[2]
assert.ok(dataDir && process.env.IVORAIGE_HOST_REGISTRY_ROOT)
const store = resolve(dataDir, 'store.sqlite')
const { launch } = await import(pathToFileURL(resolve('src/launch.mjs')))
const { runCli } = await import(pathToFileURL(resolve('src/cli.mjs')))
const open = () => launch({ dataDir, open: false, port: 0 })
const send = async input => {
  const result = promisify(execFile)(process.execPath, ['src/tray-setup.mjs', dataDir],
    { timeout: 30000, windowsHide: true })
  result.child.stdin.end(JSON.stringify(input))
  const { stdout, stderr } = await result
  assert.equal(stderr, '')
  return JSON.parse(stdout)
}
const cli = async (args, stdin, { stderr }) => {
  let stdout = ''
  const code = await runCli(['--store', store, ...args], { stdin, stderr, stdout: { write(data) { stdout += data } } })
  return { code, stdout }
}
let host = await open()
try {
  const settings = host.app.ctx.settings
  const mutate = settings.mutate
  settings.mutate = function (namespace, ...args) {
    if (namespace === 'ivoraige-model') throw new Error('interrupted model list write')
    return mutate.call(this, namespace, ...args)
  }
  const secret = 'never-echo-recovery-fixture'
  const failed = await terminal({ cli }, ['en', '', '', 'ollama', '', secret, 'y'])
  settings.mutate = mutate
  assert.equal(failed.code, 4)
  assert.equal(failed.stdout, '')
  assert.match(failed.log, /Connection saved/)
  assert.ok(!failed.log.includes(secret))
  const before = await host.app.settings.get()
  const [id] = Object.keys(before.routes)
  const short = id.replace(/^ivoraige-connection-/, '').slice(0, 8)
  assert.ok(failed.log.includes(short))
  assert.equal(before.credentials[id].configured, false)
  await host.close()
  host = await open()
  const { view } = await send({ action: 'load' })
  const repair = view.services.find(item => item.kind === 'repair')
  assert.ok(repair.shortLabel.includes(short))
  assert.match(repair.label, /127.0.0.1:11434/)
  assert.ok(!JSON.stringify(view).includes(secret))
  const save = { action: 'save', locale: view.locale, version: view.version, languages: view.languages,
    service: { key: repair.key, secret: '' } }
  assert.equal((await send(save)).status, 'invalid')
  assert.equal((await host.app.settings.get()).credentials[id].configured, false)
  assert.equal((await send({ ...save, confirmed: true })).status, 'saved')
  const after = await host.app.settings.get()
  assert.deepEqual(Object.keys(after.routes), [id])
  assert.equal(after.selected.provider, id)
  assert.equal(after.credentials[id].configured, true)
  assert.deepEqual(host.app.records.listTasks(), [])
  const { progress } = await host.app.operations.invoke('getFirstRun')
  assert.equal(progress.tray, 'complete')
  assert.equal(progress.cli, 'pending')
  console.log('Installed CLI interrupted after saving one connection, tray completed the same connection after restart')
} finally {
  await host.close()
}
