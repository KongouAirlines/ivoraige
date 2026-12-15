import { launch } from '../src/launch.mjs'
import { fstatSync } from 'node:fs'

// Private child entry of the native window. Its stdout is an anonymous pipe.
try {
  const args = process.argv.slice(2)
  if (args.length && !(args.length === 2 && args[0] === '--data-dir' && args[1]))
    throw new Error('Usage: npm run desktop -- [--data-dir DIRECTORY]')
  if (process.stdout.isTTY || fstatSync(1).isFile()) throw new Error('Open the window with npm run desktop.')
  const running = await launch({
    dataDir: args[1],
    pairWindow: (pairing, generation) => new Promise((resolve, reject) => {
      process.stdout.on('error', reject)
      process.stdout.end(JSON.stringify({ ...pairing, generation }) + '\n', resolve)
    }),
  })
  try { if (!running.reused) await running.whenClosed }
  finally { await running.close() }
} catch (error) {
  process.stderr.write(`Desktop startup failed: ${error.message}\n`)
  process.exitCode = 1
}
