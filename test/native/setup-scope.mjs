// SPDX-License-Identifier: MIT
// Local simulation only. The child receives a synthetic ProgramFiles tree,
// two separate profile paths, no elevation and no access to real login items.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { manageSetup } from '../../src/install-slots.mjs'

assert.equal(process.platform, 'win32')
const kit = resolve(process.argv[2])
const work = await mkdtemp(join(tmpdir(), 'ivoraige-scope-'))
const programs = join(work, 'Program Files')
const destination = join(programs, 'ivoraige')
const args = { action: 'install', scope: 'machine', destination,
  bundle: join(kit, 'media'), selection: { variant: 'core', mcp: false, mineru: false } }
const profile = name => join(work, name)
const spec = join(work, 'request.json')
function run(name, exe, params) {
  return execFileSync(exe, params, { cwd: work, encoding: 'utf8', timeout: 300000,
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ProgramFiles: programs, SystemRoot: process.env.SystemRoot,
      PATH: join(process.env.SystemRoot, 'System32'), USERNAME: name,
      LOCALAPPDATA: profile(name), USERPROFILE: profile(name), TEMP: work, TMP: work,
      IVORAIGE_HOST_REGISTRY_ROOT: join(profile(name), 'registry') } })
}
try {
  for (const name of ['A', 'B']) await mkdir(join(profile(name), 'registry'), { recursive: true })
  await mkdir(programs)
  const cancel = join(work, 'cancel')
  await writeFile(cancel, 'cancel')
  await assert.rejects(manageSetup({ ...args, scope: 'user', dataDir: profile('A'), cancel }, kit), /Cancelled/)
  await assert.rejects(readFile(join(destination, 'installation.json')), { code: 'ENOENT' })
  await writeFile(spec, JSON.stringify(args))
  const { installed } = JSON.parse(run('A', join(kit, 'ivoraige-setup.exe'), ['--request', spec]))
  assert.equal(installed.scope, 'machine')
  assert.equal(installed.dataDir, undefined)
  assert.equal(installed.key, undefined)
  const app = join(destination, installed.active.id, 'app')
  const config = JSON.parse(await readFile(join(app, 'desktop-channel.json')))
  assert.equal(config.dataDir, undefined)
  const entry = join(destination, 'ivoraige-setup.exe')
  for (const name of ['A', 'B']) {
    run(name, entry, ['--smoke'])
    const selected = run(name, join(app, '../node.exe'), ['--input-type=module', '-e',
      "import { defaultDataDirectory } from './src/data-directory.mjs'; console.log(defaultDataDirectory())"
        .replace('./src/data-directory.mjs', pathToFileURL(join(app, 'src/data-directory.mjs')).href)])
    assert.equal(selected.trim(), join(profile(name), 'ivoraige'))
    await writeFile(spec, JSON.stringify({ ...args, action: 'modify' }))
    assert.throws(() => run(name, entry, ['--request', spec]), error => /cross-session/.test(error.stderr))
    const record = JSON.parse(await readFile(join(destination, 'installation.json')))
    assert.deepEqual(record, installed)
  }
  console.log('Synthetic ProgramFiles, two profiles, cancellation and shared maintenance refusal passed')
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 5 })
}
