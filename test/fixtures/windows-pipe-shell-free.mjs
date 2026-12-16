import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'

// Load the installed modules after blocking every JS subprocess entry point.
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[name] = () => assert.fail(`The Windows transport called child_process.${name}`)
}
syncBuiltinESMExports()
const { assertPrivateFile, createPrivateFile, ensurePrivateDirectory } = await import('../../src/host-permissions.mjs')
const { createWindowsPipeServer, connectWindowsPipe } = await import('../../src/host-windows-pipe.mjs')

const directory = join(process.cwd(), "control [] ' 目录")
const file = join(directory, "owner [] ' 登记")
await ensurePrivateDirectory(directory)
await createPrivateFile(file, 'ready')
await assertPrivateFile(file)
assert.equal(await readFile(file, 'utf8'), 'ready')

const address = `\\\\.\\pipe\\ivoraige-${randomBytes(16).toString('base64url')}`
const server = createWindowsPipeServer(socket => socket.once('data', () => socket.end('shell-free\n')))
server.listen(address, () => {})
await once(server, 'listening')
const client = connectWindowsPipe(address)
try {
  await once(client, 'connect')
  const reply = text(client)
  client.write('request\n')
  assert.equal(await reply, 'shell-free\n')
  console.log('literal-path-without-subprocesses')
} finally {
  client.destroy()
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}
