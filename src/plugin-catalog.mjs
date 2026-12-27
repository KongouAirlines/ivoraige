// Product entries describe sources that can be discovered without starting
// them. The profile owns installed/enabled. The parser alone owns active/ready.
import { pluginSelection, readPluginManifest } from './plugin-ownership.mjs'

const entries = [
  { id: 'babeldoc', label: 'BabelDOC', category: 'PDF', name: '@ivoraige/babeldoc-source',
    description: '解析 PDF，并为译文保留原有版面。', localInstaller: true },
  { id: 'mineru', label: 'MinerU', category: 'PDF', preferredForImport: true, name: '@ivoraige/mineru-source',
    description: '提取文档结构、表格、图像和公式。' },
]

export async function pluginCatalog(components, installer) {
  // A live host holds a profile reader. No manifest walk, network, archive
  // hashing, engine startup or engine-specific component inspection here.
  const profile = installer?.settingsDir
    ? await (installer.profileView ??= readPluginManifest(installer.settingsDir)) : {}
  return entries.map(({ localInstaller, name, ...descriptor }) => {
    const { id } = descriptor
    const status = components[id]
    const active = Boolean(status)
    const choice = pluginSelection(profile, name)
    const selected = Boolean(choice.dependency)
    const delivery = selected && choice.delivery
    const managed = Boolean(delivery)
    const enabled = selected ? choice.enabled : active
    const ready = status?.state === 'ready'
    const explicit = active && !selected && localInstaller && installer?.explicitSource
    const external = selected && !managed
    const installMethods = localInstaller && installer && !external && !explicit
      ? ['local', ...(installer.pluginRelease || installer.releaseTag ? ['catalog'] : [])] : []
    const pending = installer?.pendingPlugin
    const taskId = installer?.pluginTaskId
    const lastError = installer?.pluginError
    const actions = []
    if (!pending && !taskId) {
      if (installMethods.length) actions.push('install')
      if (managed && localInstaller) actions.push(enabled ? 'disable' : 'enable', 'remove')
    }
    const unavailableCode = enabled && !active ? 'activation'
      : status?.state === 'unavailable' ? 'runtime'
        : explicit ? 'configured' : external ? 'external'
          : !active && !selected && !installMethods.length ? 'no-package' : null
    return {
      ...descriptor, installed: selected || active, enabled, managed, active, ready,
      readiness: status?.state ?? 'unavailable',
      ...(managed && { version: delivery.version, adapterVersion: delivery.adapterVersion }),
      ...(active && { activeSource: selected ? 'profile' : explicit ? 'explicit' : 'legacy',
        ...(status.engineVersion && { activeVersion: status.engineVersion }) }),
      installable: installMethods.length > 0, installMethods, actions,
      pendingRestart: pending?.id === id,
      ...(pending?.id === id && { pending: { action: pending.action, taskId: pending.taskId } }),
      ...(taskId && installer.tasks.get(taskId)?.pluginId === id && { taskId }),
      ...(lastError?.id === id && { lastError: { action: lastError.action, code: lastError.code } }),
      ...(unavailableCode && { unavailableCode }),
    }
  })
}
