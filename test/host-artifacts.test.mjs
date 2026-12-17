import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { hostNativeFiles, isShellBuildArtifact, shellLauncherFiles } from '../src/host-artifacts.mjs'

test('native host assets match the Windows x64 package allowlist', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const windows = hostNativeFiles({ platform: 'win32', arch: 'x64' })
  assert.deepEqual(windows, ['dist/host/win32-x64/ivoraige.node'])
  assert.deepEqual(manifest.files.filter(file => file.startsWith('dist/host/')), windows)
  assert.ok(manifest.files.includes('src/'))
})

test('launcher paths are individually allowlisted and contain only shipped JavaScript', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const launchers = shellLauncherFiles()
  assert.deepEqual(manifest.files.filter(file => /^(?:scripts|tray|desktop)(?:\/|$)/.test(file)), launchers)
  assert.equal(new Set(launchers).size, launchers.length)
  for (const file of launchers) assert.match(file, /^(?:scripts|tray)\/[^/]+\.mjs$/)
  launchers.pop()
  assert.equal(shellLauncherFiles().length, launchers.length + 1)
})

test('runtime packages exclude retired helpers and permit dependency-owned files', () => {
  for (const file of ['src/windows/HostPipe.cs', 'src/old.PS1', 'scripts/legacy.psm1', 'dist/probe.psd1'])
    assert.equal(isShellBuildArtifact(file), true, file)
  assert.equal(isShellBuildArtifact('node_modules/example/postinstall.ps1'), false)
  assert.equal(isShellBuildArtifact('src/host-windows-pipe.mjs'), false)
})

test('native host assets distinguish unsupported Windows architectures from POSIX packages', () => {
  for (const platform of ['darwin', 'linux']) {
    for (const arch of ['x64', 'arm64']) {
      assert.deepEqual(hostNativeFiles({ platform, arch }), [])
    }
  }
  for (const arch of ['arm64', 'ia32']) {
    assert.throws(() => hostNativeFiles({ platform: 'win32', arch }), /Windows native host supports x64 only/)
  }
  assert.deepEqual(hostNativeFiles(), hostNativeFiles({ platform: process.platform, arch: process.arch }))
})
