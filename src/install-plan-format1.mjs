// SPDX-License-Identifier: MIT
// Compatibility for format 1 setup and updates until both switch to component manifests.
export const workbenches = ['core', 'web', 'desktop']
export const essentials = ['node.exe', 'NODE-LICENSE.txt', 'ivoraige-tray.exe']

export function planInstallation({ local = {}, remote = {}, variant, mineru = false, mcp = false, required = essentials }) {
  if (!workbenches.includes(variant) || typeof mineru !== 'boolean' || typeof mcp !== 'boolean')
    throw new Error('Invalid component selection')
  const names = [...required, variant, ...(mineru ? ['mineru'] : [])]
  // Combine sources only for the same release. Prefer a complete offline
  // selection over a newer release unless the operator selects that release.
  for (const version of new Set([local[variant]?.version, remote[variant]?.version])) {
    if (!version) continue
    const files = names.map(name => {
      const source = local[name]?.version === version ? 'local' : 'remote'
      const item = (source === 'local' ? local : remote)[name]
      if (item?.version === version) return { name, source, ...item }
    })
    if (files.every(Boolean)) {
      const sum = list => list.reduce((n, item) => n + item.bytes, 0)
      return { version, variant, mineru, mcp, files, bytes: sum(files),
        download: sum(files.filter(item => item.source === 'remote')) }
    }
  }
  return null
}

export function choices(sources) {
  return workbenches.flatMap(variant => {
    const base = planInstallation({ ...sources, variant })
    if (!base) return []
    const extra = planInstallation({ ...sources, variant, mineru: true })
    return [{ variant, version: base.version, bytes: base.bytes, download: base.download,
      mineru: extra?.version === base.version ? { bytes: extra.bytes, download: extra.download } : null }]
  }).sort((a, b) => Number(Boolean(a.download)) - Number(Boolean(b.download)))
}
