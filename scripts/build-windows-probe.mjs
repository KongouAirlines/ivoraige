import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'win32') {
  const framework = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET')
  const compiler = ['Framework64', 'Framework']
    .map(name => join(framework, name, 'v4.0.30319', 'csc.exe')).find(existsSync)
  if (!compiler) throw new Error('The Windows test probe requires the .NET Framework C# compiler')
  const source = fileURLToPath(new URL('../test/fixtures/windows-pipe-probe.cs', import.meta.url))
  const output = fileURLToPath(new URL('../dist/test/windows-probe.exe', import.meta.url))
  await mkdir(dirname(output), { recursive: true })
  execFileSync(compiler, ['/nologo', '/noconfig', '/target:exe', '/optimize+', '/reference:System.dll,System.Core.dll',
    `/out:${output}`, source], { windowsHide: true, stdio: 'inherit' })
}
