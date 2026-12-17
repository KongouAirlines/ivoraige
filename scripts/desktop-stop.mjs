import { join } from 'node:path'
import { isHostUuid, stopHostGeneration } from '../src/host-shell.mjs'
import { shellDomain } from './shell-domain.mjs'

// Private action of the window that received this generation when it paired.
// Ordinary window closure never invokes this entry.
const [expectedGeneration, ...args] = process.argv.slice(2)
if (!isHostUuid(expectedGeneration) ||
    (args.length && !(args.length === 2 && args[0] === '--data-dir' && args[1] && !args[1].startsWith('--')))) {
  process.exitCode = 2
} else {
  let status
  try {
    const { dataDir } = await shellDomain(args[1], process.env.IVORAIGE_DESKTOP_KEY)
    status = await stopHostGeneration({ store: join(dataDir, 'store.sqlite'), expectedGeneration })
  } catch { /* Keep private paths and session details out of the shell. */ }
  if (status !== 'stopped') {
    process.stderr.write('Could not confirm a clean exit for this session. Check host status.\n')
    process.exitCode = 3
  }
}
