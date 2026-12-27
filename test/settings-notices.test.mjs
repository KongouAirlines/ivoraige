// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { settingsNotices, settingsPackages } from '../scripts/settings-notices.mjs'

test('Windows settings include the selected normal tree and code generators only', () => {
  const crate = (name, version) => ({ name, version, id: name, license: 'MIT', source: 'registry+fixture' })
  const root = crate('app', '1.0.0'), slint = crate('slint', '1.19.1'), macro = crate('derive', '1.0.1')
  const metadata = { resolve: { root: root.id }, packages: [root, slint, macro, crate('unused-backend', '1.0.0')] }
  const tree = 'app v1.0.0 (local)\nslint v1.19.1\nderive v1.0.1 (proc-macro)\nslint v1.19.1 (*)'
  assert.deepEqual(settingsPackages(metadata, tree), [macro, slint])
  assert.throws(() => settingsPackages(metadata, tree + '\nmissing v1.0.0'), /Incomplete/)
  assert.throws(() => settingsPackages(metadata, 'app v1.0.0 (local)'), /Incomplete/)
  const verifier = crate('ed25519-dalek', '2.2.0')
  metadata.packages.push(verifier)
  const worker = 'app v1.0.0 (local)\ned25519-dalek v2.2.0'
  assert.deepEqual(settingsPackages(metadata, worker, 'maintenance'), [verifier])
  assert.throws(() => settingsPackages(metadata, worker + '\n' + tree, 'maintenance'), /unexpected/)
})

test('settings notices preserve pinned credits, source notices and one copy of each text', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-notices-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const pkg = { name: 'taffy', version: '0.15.1', license: 'MIT', manifest_path: join(dir, 'Cargo.toml'),
    repository: 'https://github.com/DioxusLabs/taffy', targets: [{ kind: ['lib'], src_path: join(dir, 'lib.rs') }] }
  const revision = '0064bd54cbe38bf1d8bcd6ec6ab0704d45fb048a'
  await writeFile(join(dir, '.cargo_vcs_info.json'), JSON.stringify({ git: { sha1: revision } }))
  const fallback = settingsNotices([pkg])
  assert.ok(fallback.includes(pkg.repository + '/blob/' + revision + '/LICENSE'))
  assert.match(fallback, /Copyright \(c\) 2018 Visly Inc\./)
  assert.match(fallback, /Copyright \(c\) 2026 Taffy Authors/)
  assert.throws(() => settingsNotices([{ ...pkg, version: '0.15.2' }]), /Missing license/)
  await mkdir(join(dir, 'LICENSES'))
  await writeFile(join(dir, 'LICENSES/MIT.txt'), 'license fixture')
  await writeFile(join(dir, 'NOTICE'), 'notice fixture')
  await writeFile(join(dir, 'lib.rs'), '// Copyright 2026 fixture contributors\n')
  const crates = ['first', 'second'].map(name => ({ ...pkg, name }))
  const output = settingsNotices(crates)
  assert.equal(output.split('license fixture').length, 2)
  assert.match(output, /notice fixture/)
  assert.match(output, /Copyright 2026 fixture contributors/)
  assert.ok(!output.includes(dir))
  await writeFile(join(dir, 'LICENSES/MIT.txt'), '')
  assert.throws(() => settingsNotices(crates), /Empty notice/)
})
