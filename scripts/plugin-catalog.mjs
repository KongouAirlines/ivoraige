// SPDX-License-Identifier: MIT
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { packPluginAdapter } from './build-plugin-delivery.mjs'

const packages = [
  ['plugins/babeldoc/package.json', false],
  ['plugins/mineru/package.json', false],
  ['src/bundles/sources/package.json', true],
]

export async function buildPluginCatalog(root) {
  const entries = []
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  for (const [file, bundled] of packages) {
    const pkg = JSON.parse(await readFile(join(root, file), 'utf8'))
    const catalog = pkg.ivoraige?.catalog
    if (!pkg.name || !pkg.version || !catalog ||
        ['id', 'label', 'category', 'description'].some(key =>
          typeof catalog[key] !== 'string' || !catalog[key].trim()) ||
        (catalog.preferredForImport !== undefined && typeof catalog.preferredForImport !== 'boolean') ||
        (pkg.ivoraige?.component !== undefined && bundled))
      throw new Error(`Invalid plugin catalog declaration: ${file}`)
    const preparation = pkg.ivoraige.preparation
    let recipe
    if (preparation) {
      const lock = JSON.parse(await readFile(join(root, dirname(file), preparation.lock), 'utf8'))
      const { id } = catalog
      if (id !== pkg.ivoraige.component?.id || lock.engine[id] !== pkg.ivoraige.component.version)
        throw new Error('Plugin engine and download lock differ: ' + id)
      const bytes = [lock.python, ...lock.packages, ...lock.models].reduce((sum, row) => sum + row.size, 0)
      // Generate the pin from the same allowlisted archive as the release.
      // Nothing from the downloaded adapter runs before matching this digest.
      recipe = { platform: lock.platform, tag: 'v' + version, adapter: await packPluginAdapter({ id }),
        download: { bytes, sources: preparation.sources, termsUrl: lock.rights.termsUrl,
          modelsUrl: lock.rights.modelsUrl } }
    }
    entries.push({ id: catalog.id, name: pkg.name, adapterVersion: pkg.version,
      label: catalog.label, category: catalog.category, description: catalog.description,
      ...(catalog.preferredForImport && { preferredForImport: true }),
      ...(bundled && { bundled: true }),
      ...(recipe && { recipe }),
      ...(pkg.ivoraige?.component && { component: pkg.ivoraige.component }),
    })
  }
  if (new Set(entries.map(entry => entry.id)).size !== entries.length)
    throw new Error('Plugin catalog ids must be unique')
  // The CLI source tree ships unchanged across npm, portable and managed
  // updates. Keep the signed Windows component layout readable by older hosts.
  await writeFile(join(root, 'src', 'bundles', 'catalog.generated.json'), JSON.stringify(entries, null, 2) + '\n')
}
