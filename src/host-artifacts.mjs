// SPDX-License-Identifier: MIT
export function hostNativeFiles({ platform = process.platform, arch = process.arch } = {}) {
  if (platform !== 'win32') return []
  if (arch !== 'x64') throw new Error(`Windows native host supports x64 only (got ${arch})`)
  return ['dist/host/win32-x64/ivoraige.node']
}

// All variants load these modules, including core without dist/web.
export function applicationEntryFiles() {
  return ['src/cli.mjs', 'src/launch.mjs', 'src/web-launch.mjs', 'src/web-assets.mjs']
}

export function shellLauncherFiles() {
  return [
    'scripts/desktop.mjs',
    'scripts/desktop-owner.mjs',
    'scripts/desktop-stop.mjs',
    'scripts/tray.mjs',
    'scripts/shell-domain.mjs',
    'tray/bridge.mjs',
  ]
}

export function isShellBuildArtifact(file) {
  if (/(?:^|\/)ivoraige-(?:tray|desktop)(?:\.exe|\.app)?(?:\/|$)/i.test(file)) return true
  // Production dependencies can contain their own executable (such as esbuild).
  if (/^node_modules(?:\/|$)/i.test(file)) return false
  return /^(?:desktop|native)(?:\/|$)|^dist\/(?:native|tray|test)(?:\/|$)|(?:^|\/)Cargo\.(?:toml|lock)$|\.(?:exe|obj|pdb|lib|bat|rs|vcxproj|cs|ps1|psm1|psd1)$/i.test(file)
}
