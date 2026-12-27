// SPDX-License-Identifier: MIT
import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KernelError } from './errors.mjs'
import { installedWindowsApp } from './windows-installation.mjs'
import { defaultHostRegistryRoot } from './host-domain.mjs'

const root = resolve(import.meta.dirname, '..')
async function file(path, mode, nonempty = false) {
  if (!isAbsolute(path)) throw new Error('Invalid path')
  const info = await stat(path)
  if (!info.isFile() || (nonempty && info.size === 0)) throw new Error('Missing or empty entry')
  await access(path, mode)
}

// Shared by the installed settings window and the paired HTTP entry. Resolve
// files afresh on every copy. Never create a store, pair or start a host.
export async function mcpConfiguration(store, {
  folder = root, runtime = process.execPath, managedOnly = false, registryRoot = defaultHostRegistryRoot(),
} = {}) {
  try {
    if (!isAbsolute(store) || !isAbsolute(folder) || !isAbsolute(registryRoot)) throw new Error('Invalid location')
    const installation = await installedWindowsApp(folder, { fresh: true })
    if (managedOnly && !installation) throw new Error('Missing installation')
    const cli = join(folder, 'src', 'cli.mjs')
    await file(cli, constants.R_OK, !!installation)
    await file(join(folder, 'src', 'mcp.mjs'), constants.R_OK, !!installation)
    let command = runtime
    // A client started by a different application need not inherit the
    // host's registry environment, including a custom --registry-root.
    const args = ['mcp', '--stdio', '--store', store, '--registry-root', resolve(registryRoot)]
    if (installation) {
      await file(installation.runtime, constants.X_OK, true)
      command = installation.cli
    } else {
      args.unshift(cli)
    }
    await file(command, constants.X_OK, !!installation)
    return { mcpServers: { ivoraige: { command, args } } }
  } catch {
    throw new KernelError('COMPONENT_MISSING', 'Check the active program and CLI before copying the MCP configuration.')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = await mcpConfiguration(process.argv[2], { managedOnly: true })
    process.stdout.write(JSON.stringify(config))
  } catch { process.exitCode = 1 }
}
