// SPDX-License-Identifier: MIT
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const packages = [
  ['plugins/babeldoc/package.json', false],
  ['plugins/mineru/package.json', false],
  ['src/bundles/sources/package.json', true],
]

export async function buildPluginCatalog(root) {
  const entries = []
  for (const [file, bundled] of packages) {
    const pkg = JSON.parse(await readFile(join(root, file), 'utf8'))
    const catalog = pkg.ivoraige?.catalog
    if (!pkg.name || !pkg.version || !catalog ||
        ['id', 'label', 'category', 'description'].some(key =>
          typeof catalog[key] !== 'string' || !catalog[key].trim()) ||
        (catalog.preferredForImport !== undefined && typeof catalog.preferredForImport !== 'boolean') ||
        (pkg.ivoraige?.component !== undefined && bundled))
      throw new Error(`Invalid plugin catalog declaration: ${file}`)
    entries.push({ id: catalog.id, name: pkg.name, adapterVersion: pkg.version,
      label: catalog.label, category: catalog.category, description: catalog.description,
      ...(catalog.preferredForImport && { preferredForImport: true }),
      ...(bundled && { bundled: true }),
      ...(pkg.ivoraige?.component && { component: pkg.ivoraige.component }),
    })
  }
  if (new Set(entries.map(entry => entry.id)).size !== entries.length)
    throw new Error('Plugin catalog ids must be unique')
  // The CLI source tree ships unchanged across npm, portable and managed
  // updates. Keep the signed Windows component layout readable by older hosts.
  await writeFile(join(root, 'src', 'bundles', 'catalog.generated.json'), JSON.stringify(entries, null, 2) + '\n')
}
