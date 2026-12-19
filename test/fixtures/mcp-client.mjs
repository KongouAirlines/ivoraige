// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

// Only the test registry selection comes from the harness. Exercise the
// exact command and argument boundaries supplied to the user.
export async function connectMcp(configuration, cwd) {
  const server = configuration.mcpServers.ivoraige
  assert.deepEqual(Object.keys(server).sort(), ['args', 'command'])
  const client = new Client({ name: 'ivoraige-setup-probe', version: '1' })
  const transport = new StdioClientTransport({ ...server, cwd, stderr: 'pipe',
    env: { IVORAIGE_HOST_REGISTRY_ROOT: process.env.IVORAIGE_HOST_REGISTRY_ROOT } })
  const call = (name, input = {}) => client.callTool({ name: 'ivoraige_' + name, arguments: input })
  try {
    await client.connect(transport)
    const names = new Set((await client.listTools()).tools.map(tool => tool.name))
    const read = async (name, input) => {
      assert.ok(names.has('ivoraige_' + name), name)
      const response = await call(name, input)
      assert.ok(!response.isError, response.content[0].text)
      return response.structuredContent
    }
    const capabilities = await read('capabilities')
    return { names, capabilities, read, call, close: () => client.close() }
  } catch (error) {
    await transport.close()
    throw error
  }
}
