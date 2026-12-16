import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'win32') {
  // Native probes are test fixtures only. The desktop job needs no tray.
  const desktop = process.argv.includes('--desktop')
  if (!desktop) {
    const build = fileURLToPath(new URL('./build-windows-host.mjs', import.meta.url))
    execFileSync(process.execPath, [build, '--tray'], { windowsHide: true, stdio: 'inherit' })
  }
  const framework = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET')
  const compiler = ['Framework64', 'Framework']
    .map(name => join(framework, name, 'v4.0.30319', 'csc.exe')).find(existsSync)
  if (!compiler) throw new Error('The Windows test probe requires the .NET Framework C# compiler')
  const output = fileURLToPath(new URL('../dist/test/', import.meta.url))
  await mkdir(output, { recursive: true })
  const probes = desktop ? [['windows-desktop-probe.cs', 'windows-desktop-probe.exe']] : [
    ['windows-pipe-probe.cs', 'windows-probe.exe'],
    ['windows-tray-probe.cs', 'windows-tray-probe.exe'],
  ]
  for (const [fixture, executable] of probes) {
    const source = fileURLToPath(new URL('../test/fixtures/' + fixture, import.meta.url))
    execFileSync(compiler, ['/nologo', '/noconfig', '/target:exe', '/optimize+', '/reference:System.dll,System.Core.dll',
      '/out:' + join(output, executable), source], { windowsHide: true, stdio: 'inherit' })
  }
}
