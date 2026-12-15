import { spawn, spawnSync } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { shellDomain } from './shell-domain.mjs'

const root = resolve(import.meta.dirname, '..')
const usage = 'Usage: node scripts/tray.mjs [--binary <tray.exe>] [--data-dir <directory>] [--desktop-binary <desktop.exe>] [--tray-only|--web|--desktop] [--no-host|--host] [--smoke]'

async function executable(path, label) {
  if (!/\.exe$/i.test(path) || !(await stat(path).catch(() => null))?.isFile())
    throw new Error(`${label} executable not found. Build it separately and pass its .exe path.`)
  return realpath(path)
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return 0 }
  if (process.platform !== 'win32') throw new Error('The independent tray is currently a Windows-only component.')
  const options = Object.create(null)
  for (let index = 0; index < args.length; ) {
    const name = args[index++]
    if (['--smoke', '--tray-only', '--web', '--desktop', '--no-host', '--host'].includes(name) && !options[name]) { options[name] = true; continue }
    const value = args[index++]
    if (!['--binary', '--data-dir', '--desktop-binary'].includes(name) || name in options ||
        !value || value.startsWith('--')) throw new Error(usage)
    options[name] = value
  }
  if (options['--smoke'] && !options['--data-dir']) throw new Error('--smoke requires an explicit isolated --data-dir.')
  const binary = await executable(resolve(options['--binary'] ?? join(root, 'dist/tray/ivoraige-tray.exe')), 'Tray')
  const { dataDir, key } = await shellDomain(options['--data-dir'])
  const web = await stat(join(root, 'dist', 'web', 'index.html')).then(s => s.isFile(), () => false)
  const installed = join(root, 'dist', 'native', 'ivoraige-desktop.exe')
  const configured = options['--desktop-binary']
  // The current native shell also serves the local web build.
  const desktop = !web ? '' : configured ? await executable(resolve(configured), 'Desktop')
    : await stat(installed).then(s => s.isFile() ? installed : '', () => '')
  let installedView
  if ((options['--desktop'] && !desktop) || (options['--web'] && !web)) {
    if (await stat(join(root, 'desktop-channel.json')).then(s => s.isFile(), () => false)) {
      const { openUpdates } = await import('../src/shell-updates.mjs')
      const channel = await openUpdates({ base: root, dataDir, variant: desktop ? 'desktop' : web ? 'web' : 'core' })
      installedView = (await channel.run('status')).variant
    }
  }
  const initial = ['--web', '--desktop', '--tray-only'].filter(name => options[name])
  if (initial.length > 1 || (options['--no-host'] && options['--host']) ||
      (options['--desktop'] && !desktop && installedView !== 'desktop') ||
      (options['--web'] && !web && !['desktop', 'web'].includes(installedView))) throw new Error(usage)
  const nativeArgs = [process.execPath, join(root, 'tray/bridge.mjs'), dataDir, desktop, key,
    options['--smoke'] ? 'smoke' : 'run', web ? 'web' : 'none', initial[0] ?? '',
    options['--no-host'] ? 'off' : options['--host'] ? 'on' : 'default']
  if (options['--smoke']) {
    const result = spawnSync(binary, nativeArgs, { cwd: root, stdio: 'inherit', windowsHide: true })
    if (result.error) throw result.error
    return result.status ?? 1
  }
  await new Promise((ready, reject) => {
    const child = spawn(binary, nativeArgs, { cwd: root, stdio: 'ignore', windowsHide: true, detached: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); ready() })
  })
  return 0
}

try { process.exitCode = await main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
