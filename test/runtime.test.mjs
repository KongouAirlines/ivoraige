import './fixtures/host-test-env.mjs'
import test from 'node:test'
import { parse } from 'yaml'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSupportedNode, SUPPORTED_NODE_RANGE } from '../src/runtime.mjs'
import { nodeSha256Required, nodeVersionRequired } from '../scripts/windows-node.mjs'
import packageInfo from '../package.json' with { type: 'json' }
import lockInfo from '../package-lock.json' with { type: 'json' }

test('development, CI and portable defaults stay on the validated Node 26 release', async () => {
  const version = (await readFile(new URL('../.node-version', import.meta.url), 'utf8')).trim()
  assert.equal(version, '26.15.1')
  const workflow = await readFile(new URL('../.github/workflows/kernel-smoke.yml', import.meta.url), 'utf8')
  const setup = parse(workflow).jobs['package-smoke'].steps.find(step => step.uses?.startsWith('actions/setup-node@'))
  assert.equal(setup.with['node-version'], version)
  assert.equal(nodeVersionRequired, version)
  assert.equal(nodeSha256Required, 'b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e')
  for (const script of ['build-distribution', 'build-managed-update']) {
    const source = await readFile(new URL(`../scripts/${script}.mjs`, import.meta.url), 'utf8')
    assert.ok(source.includes("from './windows-node.mjs'"), script)
  }
  const smoke = await readFile(new URL('../scripts/smoke-distribution.mjs', import.meta.url), 'utf8')
  assert.ok(smoke.includes(`'${version}'`) && smoke.includes(nodeSha256Required))
  const license = await readFile(new URL(`../scripts/NODE-LICENSE-v${version}.txt`, import.meta.url), 'utf8')
  assert.match(license, /Node.js is licensed for use/)
})

test('the runtime policy excludes unpatched and unvalidated Node release lines', () => {
  assert.equal(SUPPORTED_NODE_RANGE, '>=24.24.0 <25 || >=26.15.1 <27')
  assert.equal(lockInfo.packages[''].engines.node, packageInfo.engines.node)
  for (const version of ['24.24.0', '24.24.1', '26.15.1', '26.15.2']) {
    assert.doesNotThrow(() => assertSupportedNode(version), version)
  }
  for (const version of ['22.23.4', '24.23.0', '25.0.0', '26.7.0', '26.15.0',
    '27.0.0', '26.15.1-rc.1', 'invalid']) {
    assert.throws(() => assertSupportedNode(version), { code: 'ERR_UNSUPPORTED_NODE_VERSION' }, version)
  }
})

function rejectedEntry(args, directory) {
  // Simulate only the reported version on a patched executable. No old binary
  // or vulnerability payload is needed to verify the startup boundary.
  const preload = 'data:text/javascript,' + encodeURIComponent(
    "Object.defineProperty(process.versions, 'node', { value: '26.7.0' })")
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', preload, ...args], {
      cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, IVORAIGE_DATA_DIR: join(directory, 'data') },
    })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`Unsupported runtime entry did not exit: ${stderr}`))
    }, 10_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr })
    })
  })
}

test('CLI, remote CLI, MCP, launcher and API reject an unpatched runtime before I/O', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-runtime-policy-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let requests = 0
  const server = createServer((_req, res) => {
    requests++
    res.end('{}')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  const url = `http://127.0.0.1:${server.address().port}`
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const launcher = fileURLToPath(new URL('../src/launch.mjs', import.meta.url))
  const app = new URL('../src/app.mjs', import.meta.url).href
  const entries = [
    ['CLI', [cli, 'serve', '--store', join(directory, 'local', 'store.sqlite')]],
    ['remote CLI', [cli, '--url', url, 'documents']],
    ['MCP', [cli, 'mcp', '--stdio', '--store', join(directory, 'mcp', 'store.sqlite')]],
    ['launcher', [launcher, '--no-open', '--data-dir', join(directory, 'launcher')]],
    ['API', ['--input-type=module', '--eval',
      `import { createApp } from ${JSON.stringify(app)}; await createApp({ store: ${JSON.stringify(join(directory, 'api', 'store.sqlite'))} })`]],
  ]
  for (const [name, args] of entries) {
    const result = await rejectedEntry(args, directory)
    assert.notEqual(result.code, 0, name)
    assert.equal(result.signal, null, name)
    assert.equal(result.stdout, '', `${name} must keep protocol stdout empty`)
    assert.match(result.stderr, /Unsupported Node\.js 26\.7\.0/, name)
    assert.match(result.stderr, /ERR_UNSUPPORTED_NODE_VERSION/, name)
  }
  assert.equal(requests, 0, 'No remote request may precede the runtime check')
  assert.deepEqual(await readdir(directory), [], 'No data directory or store may precede the runtime check')
})
