// Assemble a Windows release candidate, never create a tag or publish anything.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { releaseInfo } from './release-docs.mjs'
import { setupSigning } from './release-signing.mjs'
import { clearReleaseWeb } from './release-web-output.mjs'

const root = resolve(import.meta.dirname, '..')
const { values } = parseArgs({ options: {
  channel: { type: 'string' }, desktop: { type: 'boolean' }, mineru: { type: 'boolean' },
  registry: { type: 'boolean' },
} })
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('Assemble the full release candidate on Windows x64')
const nodeVersion = (await readFile(join(root, '.node-version'), 'utf8')).trim()
if (process.versions.node !== nodeVersion)
  throw new Error('Use the official Node.js ' + nodeVersion + ' x64 runtime for release builds')
const source = await releaseInfo(root)
if (source.sourceTree !== 'clean') throw new Error('Release candidate requires a clean checkout')
// Fail before building if signing or the selected URL is unusable.
await setupSigning({ production: true, channel: values.channel })
const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
const buildEnv = { ...process.env }
for (const name of ['IVORAIGE_RELEASE_KEY_FILE', 'IVORAIGE_RELEASE_PUBLIC_KEY_FILE']) delete buildEnv[name]
const run = (program, args, env = buildEnv) => execFileSync(program, args, {
  cwd: root, stdio: 'inherit', windowsHide: true, env,
})
const runScript = (name, ...args) => run(process.execPath, [join(root, 'scripts', name), ...args])
// A fresh checkout with pinned source and locked dependencies is the build input.
await clearReleaseWeb(root)
runScript('setup-dsh.mjs')
runScript('build-windows-host.mjs')
runScript('build.mjs')
runScript('build-web.mjs')
runScript('build-windows-host.mjs', '--tray')
run(process.execPath, [join(root, 'scripts/build-distribution.mjs')], { ...buildEnv, npm_execpath: npmCli })
const runs = join(root, 'evaluation/runs')
await mkdir(runs, { recursive: true })
const output = await mkdtemp(join(runs, 'release-npm-' + source.version + '-'))
run(process.execPath, [join(root, 'scripts/pack-npm.mjs'), output, ...(values.registry ? ['--registry'] : [])],
  { ...buildEnv, npm_execpath: npmCli })
const args = ['--production', '--channel', values.channel]
if (values.desktop) {
  // Set an explicit target directory to ensure the path below identifies this build.
  const target = join(root, 'desktop/target')
  run('cargo', ['build', '--locked', '--release', '--manifest-path', join(root, 'desktop/Cargo.toml')],
    { ...buildEnv, CARGO_TARGET_DIR: target })
  args.push('--desktop', join(target, 'release', 'ivoraige-desktop.exe'))
}
if (values.mineru) args.push('--mineru')
run(process.execPath, [join(root, 'scripts/build-setup.mjs'), ...args],
  { ...process.env, IVORAIGE_RELEASE_STAGE_SOURCE: source.sourceCommit })
console.log('Candidate source:', source.sourceCommit)
console.log('Npm candidate:', output)
console.log('Portable candidate:', join(root, 'evaluation/runs', 'distribution-' + source.version))
console.log('Use the printed setup Ready path. No publish or tag operation was run.')
