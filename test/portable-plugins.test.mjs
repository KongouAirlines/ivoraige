import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { readPortablePluginFiles, stagePortablePlugins } from '../scripts/portable-plugins.mjs'

test('portable plugin staging copies the real manifest files and excludes local files and bytecode', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ivoraige-portable-plugins-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const repo = resolve(import.meta.dirname, '..')
  const source = join(temp, 'source')
  const staged = join(temp, 'stage')
  for (const name of ['babeldoc', 'mineru']) {
    const original = join(repo, 'plugins', name)
    const copy = join(source, 'plugins', name)
    const manifest = JSON.parse(await readFile(join(original, 'package.json'), 'utf8'))
    await mkdir(join(copy, '__pycache__'), { recursive: true })
    for (const file of ['package.json', ...manifest.files]) {
      await writeFile(join(copy, file), await readFile(join(original, file)))
    }
    await writeFile(join(copy, '__pycache__', 'runner.cpython-313.pyc'), 'local Python cache')
    await writeFile(join(copy, 'local-notes.txt'), 'unlisted file')
  }
  await stagePortablePlugins(source, staged)
  assert.deepEqual((await readdir(join(staged, 'plugins'))).sort(), ['babeldoc', 'mineru'])
  for (const name of ['babeldoc', 'mineru']) {
    const original = join(repo, 'plugins', name)
    const manifest = JSON.parse(await readFile(join(original, 'package.json'), 'utf8'))
    assert.deepEqual((await readdir(join(staged, 'plugins', name))).sort(), ['package.json', ...manifest.files].sort())
    for (const file of ['package.json', ...manifest.files]) {
      assert.deepEqual(await readFile(join(staged, 'plugins', name, file)), await readFile(join(original, file)))
    }
  }
})

test('portable plugin allowlists reject unsafe, duplicate and non-regular members', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'ivoraige-portable-plugin-members-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  for (const name of ['babeldoc', 'mineru']) {
    const dir = join(temp, 'plugins', name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ files: [] }))
  }
  const plugin = join(temp, 'plugins', 'babeldoc')
  const manifest = files => writeFile(join(plugin, 'package.json'), JSON.stringify({ files }))
  for (const name of ['../escape', 'dir/member', 'dir\\member', '*.py', 'CON.txt', 'runner.pyc']) {
    await manifest([name])
    await assert.rejects(readPortablePluginFiles(temp), /Unsafe portable plugin member/)
  }
  await manifest(['package.json'])
  await assert.rejects(readPortablePluginFiles(temp), /Duplicate portable plugin member/)
  await writeFile(join(plugin, 'test.txt'), 'one member')
  await manifest(['test.txt', 'TEST.TXT'])
  await assert.rejects(readPortablePluginFiles(temp), /Duplicate portable plugin member/)
  await mkdir(join(plugin, 'directory'))
  await manifest(['directory'])
  await assert.rejects(readPortablePluginFiles(temp), /must be a regular file/)
  await symlink(join(plugin, 'directory'), join(plugin, 'linked'), 'junction')
  await manifest(['linked'])
  await assert.rejects(readPortablePluginFiles(temp), /must be a regular file/)
})
