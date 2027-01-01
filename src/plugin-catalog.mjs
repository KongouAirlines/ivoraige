// Product entries describe sources that can be discovered without starting
// them. The profile owns installed/enabled. The parser alone owns active/ready.
import { pluginSelection, readPluginManifest } from './plugin-ownership.mjs'
import entries from './bundles/catalog.generated.json' with { type: 'json' }
import { sourceBundle } from './plugin-location.mjs'

// A program template can be present even if the user disabled the adapter
// in their Cordis patch. An embedded host can also register it directly.
function bundledPlugin(descriptor, parser) {
  const active = parser?.adapters.has(descriptor.id) ?? false
  const layers = parser?.ctx.get('profileContext')?.startedBundles
  const installed = active || Boolean(layers?.includes(sourceBundle))
  return {
    ...descriptor, installed, enabled: active, managed: false, active, ready: active,
    readiness: active ? 'ready' : 'unavailable',
    ...(active && { activeSource: 'bundled' }),
    ...(!installed && { unavailableCode: 'missing-template' }),
    installable: false, installMethods: [], actions: [], pendingRestart: false,
  }
}

// A live host holds a shared profile lease. Even when the installer is
// absent, a disabled package is still installed in that profile.
const selections = new WeakMap()
export async function pluginCatalog(components, installer, parser) {
  const owner = parser?.ctx.get('profileContext') ?? installer
  const directory = owner?.dir ?? installer?.settingsDir
  if (directory && !selections.has(owner)) selections.set(owner, readPluginManifest(directory))
  const profile = (await selections.get(owner)) ?? {}
  return entries.map(({ component, recipe, name, adapterVersion, ...descriptor }) => {
    // Modes belong to the running adapter, including when an older copy is installed.
    const modes = parser?.adapters.get(descriptor.id)?.parseModes
    if (modes) descriptor.parseModes = modes.map(({ id, label }) => ({ id, label }))
    if (descriptor.bundled) return bundledPlugin(descriptor, parser)
    const supported = !recipe || recipe.platform === process.platform + '-' + process.arch
    const localInstaller = Boolean(component && supported)
    const { id } = descriptor
    const status = components[id]
    const active = parser ? parser.adapters.has(id) : Boolean(status)
    const choice = pluginSelection(profile, name)
    const selected = Boolean(choice.dependency)
    const delivery = selected && choice.delivery
    const managed = Boolean(delivery)
    const enabled = selected ? choice.enabled : active
    const ready = status?.state === 'ready'
    const explicit = active && !selected && localInstaller && installer?.explicitSource
    const external = selected && !managed
    const installMethods = localInstaller && installer && !external && !explicit
      ? ['local', ...(recipe || installer.pluginRelease || installer.releaseTag ? ['catalog'] : [])] : []
    const pending = installer?.pendingPlugin
    const taskId = installer?.pluginTaskId
    const lastError = installer?.pluginError
    const actions = []
    if (!pending && !taskId) {
      if (installMethods.length) actions.push('install')
      if (managed && installer) {
        if (enabled || supported) actions.push(enabled ? 'disable' : 'enable')
        if (supported && delivery.previous) actions.push('restore')
        actions.push('remove')
      }
    }
    const unavailableCode = enabled && !active ? 'activation'
      : status?.state === 'unavailable' ? 'runtime'
        : explicit ? 'configured' : external ? 'external'
          : !active && !selected && !installMethods.length ? 'no-package' : null
    return {
      ...descriptor, installed: selected || active, enabled, managed, active, ready,
      readiness: status?.state ?? (active ? 'unchecked' : 'unavailable'),
      ...(managed && { version: delivery.version, adapterVersion: delivery.adapterVersion }),
      ...(managed && installMethods.length && recipe && delivery.deliveryId !== recipe.adapter.sha256 &&
        { availableVersion: component.version }),
      ...(managed && delivery.previous && { previousVersion: delivery.previous.version }),
      ...(active && { activeSource: selected ? 'profile' : explicit ? 'explicit' : 'legacy',
        ...(status?.engineVersion && { activeVersion: status.engineVersion }) }),
      installable: installMethods.length > 0, installMethods, actions,
      ...(recipe && installMethods.length > 0 && { download: recipe.download }),
      pendingRestart: pending?.id === id,
      ...(pending?.id === id && { pending: { action: pending.action, taskId: pending.taskId } }),
      ...(taskId && installer.tasks.get(taskId)?.pluginId === id && { taskId }),
      ...(lastError?.id === id && { lastError: { action: lastError.action, code: lastError.code } }),
      ...(unavailableCode && { unavailableCode }),
    }
  })
}
