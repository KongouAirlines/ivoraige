// Invoked only by an explicit native application Quit, never by closing a view.
import { defaultDataDirectory } from '../src/data-directory.mjs'
import { trayAction } from '../tray/bridge.mjs'

const [generation, option, directory, ...extra] = process.argv.slice(2)
if (extra.length || (option && (option !== '--data-dir' || !directory))) throw new Error('Invalid desktop stop request')
const result = await trayAction({ action: 'stop', generation, dataDir: directory ?? defaultDataDirectory() })
if (result !== 'released') {
  console.error('Desktop stop:', result)
  process.exitCode = 1
}
