// SPDX-License-Identifier: MIT
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Keep the original bare package name for old profiles and for rollback.
// AppBoot resolves it in the installation before consulting user dependencies.
export async function stageSettingsBundle(root, application) {
  const name = 'ivoraige-model-settings'
  const source = join(root, 'bundles', name)
  const destination = join(application, 'node_modules', name)
  const pkg = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  await mkdir(destination, { recursive: true })
  for (const file of ['package.json', 'cordis.patch.yml'])
    await copyFile(join(source, file), join(destination, file))
  return pkg
}
