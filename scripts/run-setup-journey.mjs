// Stage a verified offline ZIP for an interactive Windows Sandbox, or
// evaluate the observations from one run. Never launch setup on the host.
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { digestFile } from './release-signing.mjs'
import { assessSetupJourney } from './setup-journey.mjs'

const probes = ['start-setup-journey.ps1', 'setup-journey-windows.ps1', 'setup-journey-windows.cs', 'windows-workbench.ps1']

function escapeXml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export async function stageJourney(archive, destination) {
  if (!/-setup-offline-win32-x64\.zip$/i.test(archive)) throw new Error('Expected an offline Windows setup ZIP')
  const root = resolve(destination)
  // Never map an existing directory or the source tree into the guest.
  await mkdir(root)
  const input = join(root, 'input')
  const results = join(root, 'results')
  await mkdir(input)
  await mkdir(results)
  const staged = join(input, 'offline.zip')
  await copyFile(archive, staged)
  for (const name of probes) await copyFile(join(import.meta.dirname, '../test/native', name), join(input, name))
  const identity = await digestFile(staged)
  await writeFile(join(root, 'archive.json'), JSON.stringify(identity) + '\n')
  const config = join(root, 'offline.wsb')
  await writeFile(config, `<Configuration>
  <Networking>Disable</Networking>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <PrinterRedirection>Disable</PrinterRedirection>
  <MappedFolders>
    <MappedFolder><HostFolder>${escapeXml(input)}</HostFolder><SandboxFolder>C:\\Input</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>${escapeXml(results)}</HostFolder><SandboxFolder>C:\\Results</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\\Input\\start-setup-journey.ps1</Command></LogonCommand>
</Configuration>
`)
  return { config, ...identity }
}

async function observation(path) {
  try {
    const file = await lstat(path)
    if (file.isFile() && file.size < 64 * 1024) return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
  } catch (error) {
    // The guest might still be starting or partway through a progress write.
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  return null
}

export async function reportJourney(root) {
  const { bytes, sha256 } = JSON.parse(await readFile(join(root, 'archive.json'), 'utf8'))
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(sha256))
    throw new Error('Missing offline archive identity')
  const guest = await observation(join(root, 'results/guest.json'))
  const result = assessSetupJourney(await observation(join(root, 'results/journey.json')))
  const phase = ['extracting', 'interacting', 'finished'].includes(guest?.phase) ? guest.phase : null
  const build = Number.isSafeInteger(guest?.build) ? guest.build : null
  const probeExit = Number.isInteger(guest?.probeExit) ? guest.probeExit : null
  if (phase !== 'finished' || probeExit !== 0 || !build) {
    result.passed = false
    result.signals.push('probe-incomplete')
    if (!result.reason || result.reason === 'unconfirmed') result.reason = 'probe-incomplete'
  }
  return { archive: { bytes, sha256 }, build, phase, probeExit, ...result }
}

if (import.meta.main) {
  const [action, ...args] = process.argv.slice(2)
  if (action === 'stage' && args.length === 2) {
    console.log(JSON.stringify(await stageJourney(...args), null, 2))
  } else if (action === 'report' && args.length === 1) {
    const result = await reportJourney(args[0])
    console.log(JSON.stringify(result, null, 2))
    if (!result.passed) process.exitCode = 1
  } else {
    throw new Error('Usage: run-setup-journey.mjs stage OFFLINE_ZIP NEW_DIRECTORY | report DIRECTORY')
  }
}
