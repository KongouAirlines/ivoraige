import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { shellDomain, shellExecutable } from './shell-domain.mjs'

const root = resolve(import.meta.dirname, '..')

export async function runTray(args, { source = false, stdout = process.stdout, signal } = {}) {
  const usage = (source ? 'Usage: node scripts/tray.mjs [--binary <tray.exe>]' : 'Usage: ivoraige tray --binary <tray.exe>') +
    ' [--data-dir <directory>] [--desktop-binary <desktop.exe>] [--smoke] [--launch] [--desktop|--web|--tray-only] [--host|--no-host] (Windows x64)'
  if (args.length === 1 && args[0] === '--help') { stdout.write(usage + '\n'); return 0 }
  const options = Object.create(null)
  for (let index = 0; index < args.length; ) {
    const name = args[index++]
    if (['--smoke', '--launch', '--desktop', '--web', '--tray-only', '--host', '--no-host'].includes(name) && !options[name]) { options[name] = true; continue }
    const value = args[index++]
    if (!['--binary', '--data-dir', '--desktop-binary'].includes(name) || name in options ||
        !value || value.startsWith('--')) throw new Error(usage)
    options[name] = value
  }
  if (options['--smoke'] && !options['--data-dir']) throw new Error('--smoke requires an explicit isolated --data-dir.')
  const binary = await shellExecutable(options['--binary'] ?? (source ? join(root, 'dist/tray/ivoraige-tray.exe') : undefined))
  const { dataDir, key } = await shellDomain(options['--data-dir'], undefined, binary)
  const desktop = options['--desktop-binary'] ? await shellExecutable(options['--desktop-binary'], '--desktop-binary') : ''
  const views = ['--desktop', '--web', '--tray-only'].filter(name => options[name])
  const host = options['--host'] ? 'on' : options['--no-host'] ? 'off' : 'default'
  const web = ['index.html', 'app.js'].every(file => existsSync(join(root, 'dist/web', file)))
  // Only an explicit view request needs to look up a managed selection.
  let selected
  if ((options['--web'] || options['--desktop']) && existsSync(join(root, 'desktop-channel.json'))) {
    const { openUpdates } = await import('../src/shell-updates.mjs')
    const variant = existsSync(join(root, 'dist/native/ivoraige-desktop.exe')) ? 'desktop' : web ? 'web' : 'core'
    const channel = await openUpdates({ base: root, dataDir, variant })
    selected = (await channel.run('status')).variant
  }
  if (views.length > 1 || (options['--host'] && options['--no-host']) ||
      (options['--desktop'] && (selected ? selected !== 'desktop' : !desktop || !web)) ||
      (options['--web'] && (selected ? selected === 'core' : !web))) throw new Error(usage)
  // The explicit CLI observer stays passive. Graphical and login launches apply preferences.
  const mode = source || options['--launch'] || views.length || host !== 'default' ? 'launch' : 'run'
  const nativeArgs = [process.execPath, join(root, 'tray/bridge.mjs'), dataDir, desktop, key,
    options['--smoke'] ? 'smoke' : mode]
  if (!options['--smoke'] && mode === 'launch') nativeArgs.push(views[0] ?? '', host)
  const env = { ...process.env, IVORAIGE_APP_ROOT: root }
  // A later desktop launch reselects its own directory and matching package.
  delete env.IVORAIGE_DESKTOP_KEY
  delete env.IVORAIGE_DESKTOP_APP_ROOT
  delete env.IVORAIGE_DESKTOP_NODE
  signal?.throwIfAborted()
  if (options['--smoke']) {
    const result = spawnSync(binary, nativeArgs, { cwd: root, env, stdio: 'inherit', windowsHide: true })
    if (result.error) throw result.error
    return result.status ?? 1
  }
  await new Promise((ready, reject) => {
    const child = spawn(binary, nativeArgs, { cwd: root, env, stdio: 'ignore', windowsHide: true, detached: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); ready() })
  })
  return 0
}

if (import.meta.main) {
  try { process.exitCode = await runTray(process.argv.slice(2), { source: existsSync(join(root, 'tray/main.cpp')) }) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
