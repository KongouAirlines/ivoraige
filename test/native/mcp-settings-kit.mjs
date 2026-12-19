// SPDX-License-Identifier: MIT
// Use the installed generator and executable verbatim from another directory.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { connectMcp } from '../fixtures/mcp-client.mjs'

const dataDir = process.env.IVORAIGE_DATA_DIR
assert.ok(dataDir && process.env.IVORAIGE_HOST_REGISTRY_ROOT)
const store = join(dataDir, 'store.sqlite')
const { stdout, stderr } = await promisify(execFile)(process.execPath,
  ['src/mcp-configuration.mjs', store], { windowsHide: true, timeout: 30000 })
assert.equal(stderr, '')
const configuration = JSON.parse(stdout)
assert.deepEqual(configuration, { mcpServers: { ivoraige: {
  command: resolve('../../ivoraige-cli.exe'),
  args: ['mcp', '--stdio', '--store', store, '--registry-root', process.env.IVORAIGE_HOST_REGISTRY_ROOT],
} } })
const { launch } = await import(pathToFileURL(resolve('src/launch.mjs')))
const { readSetup } = await import(pathToFileURL(resolve('src/setup-service.mjs')))
const host = await launch({ dataDir, open: false, port: 0 })
try {
  const { locale, languages, progress } = await readSetup((...args) => host.app.operations.invoke(...args))
  assert.equal(locale, 'zh')
  assert.deepEqual(languages, { source: 'en', target: 'zh-CN' })
  assert.equal(progress.tray, 'complete')
  assert.equal(progress.translated, true)
  assert.equal(progress.setup, 'welcome')
  assert.equal(progress.tour, 'pending')
  assert.equal(progress.cli, 'pending')
  const client = await connectMcp(configuration, dataDir)
  try {
    const { settings } = await client.read('settings_get')
    assert.equal(settings.selected.model, 'test')
    assert.doesNotMatch(JSON.stringify(settings), /local-fixture/)
  } finally { await client.close() }
} finally { await host.close() }
console.log('Installed MCP stdio connection and shared settings passed')
