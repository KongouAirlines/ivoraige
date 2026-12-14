// Initial product catalog. Views consume descriptors, not engine-specific
// navigation. A catalog entry is not proof that the engine or package exists.
const entries = [
  { id: 'babeldoc', label: 'BabelDOC', category: 'PDF',
    description: '解析 PDF，并为译文保留原有版面。', localInstaller: true },
  { id: 'mineru', label: 'MinerU', category: 'PDF', preferredForImport: true,
    description: '提取文档结构、表格、图像和公式。' },
]

export async function pluginCatalog(components, installer) {
  // Detailed package verification belongs to the installer status operation;
  // do not hash or probe engines from a navigation refresh.
  const installed = await installer?.getInstalledPdf?.()
  return entries.map(({ localInstaller, ...descriptor }) => {
    const state = components[descriptor.id]
    const installMethods = localInstaller && installer ? ['local', ...(installer.releaseTag ? ['catalog'] : [])] : []
    return {
      ...descriptor, installed: Boolean(state || (localInstaller && installed)), enabled: Boolean(state),
      readiness: state?.state ?? (installed && localInstaller ? 'configured' : 'unavailable'),
      installable: installMethods.length > 0, installMethods,
      ...(state?.message ? { unavailableReason: state.message } :
        !state && !installMethods.includes('catalog') ? { unavailableReason: '尚无可用的公开安装包。' } : {}),
    }
  })
}
