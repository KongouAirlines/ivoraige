import { once } from 'node:events'
import { createWindowsPipeServer } from '../../src/host-windows-pipe.mjs'

const server = createWindowsPipeServer(socket => {
  socket.once('data', () => socket.write('holding\n'))
})
server.listen(process.argv[2], () => {})
await once(server, 'listening')
console.log('ready')
