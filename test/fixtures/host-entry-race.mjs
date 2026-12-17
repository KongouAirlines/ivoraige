import { once } from 'node:events'

// Align the starts before the real entry modules execute. Use the inherited
// test IPC channel, leaving stdout and the entry arguments untouched.
const release = once(process, 'message')
process.send('ready')
const [command] = await release
if (command !== 'run') throw new Error('Unexpected entry-race command')
process.disconnect()
