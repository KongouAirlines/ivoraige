// SPDX-License-Identifier: MIT
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

export async function nonemptyFile(path) {
  try {
    const file = await stat(path)
    return file.isFile() && file.size > 0
  } catch { return false }
}

// Keep in sync with the native tray. Reading the menu must not start Node.
export async function webDirectory(root, available = nonemptyFile) {
  const directory = join(root, 'dist', 'web')
  for (const name of ['index.html', 'app.js', 'app.css']) {
    if (!await available(join(directory, name))) return undefined
  }
  return directory
}
