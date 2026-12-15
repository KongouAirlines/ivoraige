import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

import { shellDomain } from './shell-domain.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const manifest = resolve(appRoot, 'desktop/Cargo.toml')
const args = process.argv.slice(2)
const useBinary = args[0] === '--binary'
if (useBinary && !args[1]) {
  console.error('--binary requires the path to the matching ivoraige desktop executable.')
  process.exit(1)
}
const dataIndex = args.indexOf('--data-dir')
const { key } = await shellDomain(dataIndex < 0 ? undefined : args[dataIndex + 1])
const command = useBinary ? resolve(args[1]) : 'cargo'
const result = spawnSync(command, useBinary ? args.slice(2) : ['run', '--locked', '--manifest-path', manifest, '--', ...args], {
  stdio: 'inherit',
  env: { ...process.env, IVORAIGE_DESKTOP_KEY: key, IVORAIGE_DESKTOP_NODE: process.execPath, IVORAIGE_DESKTOP_APP_ROOT: appRoot },
})
if (result.error) console.error(!useBinary && result.error.code === 'ENOENT'
  ? 'The desktop source launcher requires Cargo on PATH.' : result.error.message)
process.exitCode = result.status ?? 1
