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

// Minimum members of each Windows x64 application archive, independent of the build host.
// The CLI archive also includes the complete source and production dependency trees.
export function windowsComponentFiles() {
  const cli = [
    'package.json', 'package-lock.json', 'LICENSE', 'COPYING', 'COPYING.LESSER',
    'src/app.mjs', 'src/mcp.mjs', 'src/windows-installation.mjs', 'src/windows-launch.mjs',
    'src/windows-maintenance.mjs',
    ...applicationEntryFiles(), ...shellLauncherFiles(),
    'dist/dsh.mjs', 'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt',
    ...hostNativeFiles({ platform: 'win32', arch: 'x64' }),
  ]
  return {
    runtime: ['runtime/node.exe', 'runtime/NODE-LICENSE.txt'],
    cli: cli.map(file => 'app/' + file),
    pages: ['app/dist/web/index.html', 'app/dist/web/app.js', 'app/dist/web/app.css'],
    desktop: ['app/dist/native/ivoraige-desktop.exe', 'app/dist/native/DESKTOP-NOTICES.txt'],
    tray: ['app/dist/tray/ivoraige-tray.exe', 'app/dist/tray/ivoraige-settings.exe',
      'app/dist/tray/LicenseRef-Slint-Royalty-free-2.0.md', 'app/dist/tray/SETTINGS-NOTICES.txt'],
  }
}
