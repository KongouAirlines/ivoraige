import { parentPort, workerData } from 'node:worker_threads'
import { createWindowsPipeServer } from '../../src/host-windows-pipe.mjs'

const server = createWindowsPipeServer(socket => {
  socket.on('error', () => {})
  socket.write(Buffer.alloc(1024 * 1024))
  parentPort.postMessage('pending')
})
server.on('error', error => { throw error })
server.listen(workerData, () => parentPort.postMessage('ready'))
