import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const manifest = fileURLToPath(new URL('../desktop/Cargo.toml', import.meta.url))
const result = spawnSync('cargo', ['run', '--locked', '--manifest-path', manifest, '--', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, IVORAIGE_DESKTOP_NODE: process.execPath },
})
if (result.error) console.error(result.error.code === 'ENOENT'
  ? 'The desktop source launcher requires Cargo on PATH.' : result.error.message)
process.exitCode = result.status ?? 1
