import { launch } from '../src/launch.mjs'
import { fstatSync } from 'node:fs'
import { shellDomain } from './shell-domain.mjs'

// Private child entry of the native window. Its stdout is an anonymous pipe.
try {
  const args = process.argv.slice(2)
  if (args.length && !(args.length === 2 && args[0] === '--data-dir' && args[1] && !args[1].startsWith('--')))
    throw new Error('Usage: npm run desktop -- [--data-dir DIRECTORY]')
  const output = fstatSync(1)
  if (process.stdout.isTTY || output.isFile() || output.isCharacterDevice() || output.isDirectory())
    throw new Error('Open the window with npm run desktop.')
  const { dataDir } = await shellDomain(args[1], process.env.IVORAIGE_DESKTOP_KEY)
  // A second opener checks the authenticated resident without starting one or
  // issuing an unused credential. Each generation can bind HTTP only once.
  if (process.env.IVORAIGE_DESKTOP_OBSERVE === '1') {
    const { observeHostSummary } = await import('../src/host-client.mjs')
    const { join } = await import('node:path')
    const state = await observeHostSummary({ store: join(dataDir, 'store.sqlite'), timeoutMs: 5000 })
    if (!['absent', 'ready'].includes(state.status)) throw new Error('Owner not ready')
    process.stdout.end(JSON.stringify(state.generation ?? null) + '\n')
  } else {
    const running = await launch({
      dataDir,
      pairWindow: (pairing, generation) => new Promise((resolve, reject) => {
        process.stdout.on('error', reject)
        process.stdout.end(JSON.stringify({ ...pairing, generation }) + '\n', resolve)
      }),
    })
    try { if (!running.reused) await running.whenClosed }
    finally { await running.close() }
  }
} catch (error) {
  if (process.env.IVORAIGE_DESKTOP_FEEDBACK === '1' && error.details?.reason === 'owner-permissions-unverified' &&
      !process.stdout.writableEnded) process.stdout.end('host-permissions\n')
  process.stderr.write('Desktop startup failed. Check the selected data directory and host status.\n')
  process.exitCode = 1
}
