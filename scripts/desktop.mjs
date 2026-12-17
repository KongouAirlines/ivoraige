import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { shellDomain } from './shell-domain.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const manifest = resolve(appRoot, 'desktop/Cargo.toml')
const usage = 'Usage: node scripts/desktop.mjs [--binary <desktop.exe>] [--settings] [--data-dir <directory>]'

async function main(args) {
  const options = Object.create(null)
  for (let index = 0; index < args.length;) {
    const name = args[index++]
    if (name === '--settings' && !options[name]) {
      options[name] = true
      continue
    }
    const value = args[index++]
    if (!['--binary', '--data-dir'].includes(name) || name in options) throw new Error(usage)
    if (!value || value.startsWith('--')) throw new Error(name === '--binary'
      ? '--binary requires the path to the matching ivoraige desktop executable.' : usage)
    options[name] = value
  }

  const { dataDir, key } = await shellDomain(options['--data-dir'])
  const useBinary = options['--binary'] !== undefined
  const command = useBinary ? resolve(options['--binary']) : 'cargo'
  // The native entry recognizes --settings only as the first argument.
  const nativeArgs = [...(options['--settings'] ? ['--settings'] : []), '--data-dir', dataDir]
  const result = spawnSync(command, useBinary ? nativeArgs : ['run', '--locked', '--manifest-path', manifest, '--', ...nativeArgs], {
    stdio: 'inherit',
    env: { ...process.env, IVORAIGE_DESKTOP_KEY: key, IVORAIGE_DESKTOP_NODE: process.execPath, IVORAIGE_DESKTOP_APP_ROOT: appRoot },
  })
  if (result.error) console.error(!useBinary && result.error.code === 'ENOENT'
    ? 'The desktop source launcher requires Cargo on PATH.' : result.error.message)
  return result.status ?? 1
}

try { process.exitCode = await main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
