import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { isSea } from 'node:sea'
import { runCli } from './cli.mjs'
import { launch } from './web-launch.mjs'

export { createBrowserPairingPage, launch, openBrowser } from './web-launch.mjs'

export async function runLauncher(argv = process.argv.slice(2)) {
  if (argv.length && !['--no-open', '--data-dir', '--port', '--web', '--web-settings'].includes(argv[0])) return runCli(argv)
  const options = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--web' || arg === '--web-settings') {
      options.shell = true
      options.settingsOnly = arg === '--web-settings'
    } else if (arg === '--no-open') options.open = false
    else if (arg === '--data-dir' && argv[index + 1]) options.dataDir = argv[++index]
    else if (arg === '--port' && argv[index + 1]) options.port = Number(argv[++index])
    else throw new Error(`Unknown launcher option: ${arg}`)
  }
  const running = await launch(options)
  process.stdout.write(`${running.url}\n`)
  if (running.reused) return 0
  let onSignal
  try { await Promise.race([running.whenClosed, new Promise(done => {
    onSignal = done; process.once('SIGINT', done); process.once('SIGTERM', done)
  })]) }
  finally {
    if (onSignal) { process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal) }
    await running.close()
  }
  return 0
}

const direct = isSea() || (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
if (direct) {
  try { process.exitCode = await runLauncher() }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
