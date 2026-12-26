// Keep downloadable online bootstrap media separate from the full offline kit.
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { digestFile } from './release-signing.mjs'

export async function writeSetupArchives(kit, destination, source) {
  if (process.platform !== 'win32') throw new Error('Setup archives require Windows')
  const command = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  const artifacts = {}
  for (const [mode, members] of [
    ['offline', ['ivoraige-setup.exe', 'ivoraige-cli.exe', 'setup.json', 'tools', 'media', 'build-evidence.json']],
    ['online', ['ivoraige-setup.exe', 'ivoraige-cli.exe', 'setup.json', 'tools']],
  ]) {
    const file = 'ivoraige-' + source.version + '-setup-' + mode + '-win32-x64.zip'
    const archive = join(destination, file)
    execFileSync(command, ['-a', '-cf', archive, '-C', kit, ...members], { windowsHide: true, stdio: 'pipe' })
    artifacts[mode] = { file, ...await digestFile(archive) }
  }
  await writeFile(join(destination, 'build-evidence.json'), JSON.stringify({
    format: 'windows-setup-archives', source, artifacts,
  }, null, 2) + '\n', { flag: 'wx' })
  return artifacts
}
