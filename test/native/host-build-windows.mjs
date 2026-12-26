// SPDX-License-Identifier: MIT
// Compare a second source location with the binaries already built for CI.
// Use the same compiler, SDK and verified Node assets in both locations.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse, resolve } from 'node:path'
import { hostNativeFiles } from '../../src/host-artifacts.mjs'

const root = resolve(import.meta.dirname, '../..')
const cache = 'evaluation/runs/tooling-0.1.x'
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex')

if (process.platform === 'win32') {
  const native = { cwd: root, stdio: 'inherit', windowsHide: true }
  execFileSync(process.execPath, ['scripts/build-windows-host.mjs', '--volume-root-test'], native)
  execFileSync(join(root, 'dist/test/windows-volume-root.exe'), [parse(process.env.SystemRoot).root, root], native)
  const other = await mkdtemp(join(tmpdir(), 'ivoraige build 0.1.x-'))
  try {
    for (const name of ['scripts/build-windows-host.mjs', 'src/host-artifacts.mjs', 'native/windows', 'tray/main.cpp', 'tray/icon.h'])
      await cp(join(root, name), join(other, name), { recursive: true })
    await mkdir(join(other, cache), { recursive: true })
    for (const name of await readdir(join(root, cache))) {
      if (name === 'node.lib' || /^node-v[\d.]+-headers\.tar\.gz$/.test(name))
        await cp(join(root, cache, name), join(other, cache, name))
    }
    const [addon] = hostNativeFiles()
    for (const [target, args] of [[addon, []], ['dist/tray/ivoraige-tray.exe', ['--tray']]]) {
      execFileSync(process.execPath, ['scripts/build-windows-host.mjs', ...args],
        { cwd: other, stdio: 'inherit', windowsHide: true })
      const digest = await hash(join(root, target))
      assert.equal(await hash(join(other, target)), digest, target + ' depends on its build path')
      console.log(target, digest)
    }
  } finally { await rm(other, { recursive: true, force: true, maxRetries: 3 }) }
}
