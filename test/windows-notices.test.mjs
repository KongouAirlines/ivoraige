// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { windowsNotices, includedPackages } from '../scripts/windows-notices.mjs'

test('Windows notices include the selected normal tree and code generators only', () => {
  const crate = (name, version) => ({ name, version, id: name, license: 'MIT', source: 'registry+fixture' })
  const root = crate('app', '1.0.0'), slint = crate('slint', '1.19.1'), macro = crate('derive', '1.0.1')
  const metadata = { resolve: { root: root.id }, packages: [root, slint, macro, crate('unused-backend', '1.0.0')] }
  const tree = 'app v1.0.0 (local)\nslint v1.19.1\nderive v1.0.1 (proc-macro)\nslint v1.19.1 (*)'
  assert.deepEqual(includedPackages(metadata, tree), [macro, slint])
  assert.throws(() => includedPackages(metadata, tree + '\nmissing v1.0.0'), /Incomplete/)
  assert.throws(() => includedPackages(metadata, 'app v1.0.0 (local)'), /Incomplete/)
  const desktop = [crate('tauri', '3.0.0'), crate('wry', '1.0.0')]
  metadata.packages.push(...desktop)
  const window = 'app v1.0.0 (local)\ntauri v3.0.0\nwry v1.0.0'
  assert.deepEqual(includedPackages(metadata, window, 'desktop'), desktop)
  const verifier = crate('ed25519-dalek', '2.2.0')
  metadata.packages.push(verifier)
  const worker = 'app v1.0.0 (local)\ned25519-dalek v2.2.0'
  assert.deepEqual(includedPackages(metadata, worker, 'maintenance'), [verifier])
  assert.throws(() => includedPackages(metadata, worker + '\n' + tree, 'maintenance'), /unexpected/)
})

test('native notices preserve pinned credits, source notices and one copy of each text', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-notices-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const pkg = { name: 'taffy', version: '0.15.1', license: 'MIT', manifest_path: join(dir, 'Cargo.toml'),
    repository: 'https://github.com/DioxusLabs/taffy', targets: [{ kind: ['lib'], src_path: join(dir, 'lib.rs') }] }
  const revision = '0064bd54cbe38bf1d8bcd6ec6ab0704d45fb048a'
  await writeFile(join(dir, '.cargo_vcs_info.json'), JSON.stringify({ git: { sha1: revision } }))
  const fallback = windowsNotices([pkg])
  assert.ok(fallback.includes(pkg.repository + '/blob/' + revision + '/LICENSE'))
  assert.match(fallback, /Copyright \(c\) 2018 Visly Inc\./)
  assert.match(fallback, /Copyright \(c\) 2026 Taffy Authors/)
  assert.throws(() => windowsNotices([{ ...pkg, version: '0.15.2' }]), /Missing license/)
  await mkdir(join(dir, 'LICENSES'))
  await writeFile(join(dir, 'LICENSES/MIT.txt'), 'license fixture')
  await writeFile(join(dir, 'NOTICE'), 'notice fixture')
  await writeFile(join(dir, 'lib.rs'), '// Copyright 2026 fixture contributors\n')
  const crates = ['first', 'second'].map(name => ({ ...pkg, name }))
  const output = windowsNotices(crates)
  assert.equal(output.split('license fixture').length, 2)
  assert.match(output, /notice fixture/)
  assert.match(output, /Copyright 2026 fixture contributors/)
  assert.ok(!output.includes(dir))
  await writeFile(join(dir, 'LICENSES/MIT.txt'), '')
  assert.throws(() => windowsNotices(crates), /Empty notice/)
})
