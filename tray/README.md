# Independent Windows tray slice (D05)

The Windows notification-area process is separate from the desktop application.
It does not load Tauri, Wry, WebView2, or a hidden browser window. The process has
one invisible Win32 message window for the notification area and Explorer restart;
the Node launcher exits. Short-lived Node helpers query the authenticated local owner on demand.
The tray can launch the host and workbench independently. A hidden or minimized
workbench retains its renderer. Closing the last window normally releases it.

## Source build and launch

On Windows, use the x64 Native Tools Command Prompt for Visual Studio (C++ tools
and Windows SDK). From the repository root:

```bat
if not exist dist\tray mkdir dist\tray
cl.exe /nologo /std:c++17 /utf-8 /EHsc /MT /W4 /DUNICODE /D_UNICODE tray\main.cpp /Fo:dist\tray\main.obj /link /SUBSYSTEM:WINDOWS /OUT:dist\tray\ivoraige-tray.exe Shell32.lib User32.lib
node --test tray/bridge.test.mjs
node scripts/tray.mjs --tray-only --no-host
```

First prepare the checkout with `npm ci`, `npm run setup:dsh` and `npm run build`
(see the [source prerequisites](../README.md)). To also use the desktop, install
Cargo and WebView2 and run these commands in the same x64 developer prompt.

```bat
cargo build --locked --manifest-path desktop/Cargo.toml
node scripts/tray.mjs --desktop-binary desktop/target/debug/ivoraige-desktop.exe
```

The default working data directory is the launcher's normal user directory.
Pass `--data-dir "absolute path"` to all entries to select a separate private
directory. Use `--binary` to select a tray executable outside `dist/tray`.
The source shell detects a matching desktop placed in `dist/native` or accepts
the explicit path above. Both window types currently need `dist/web/index.html`.
With just the built WebUI, browser launch is the default. Without either UI the
tray offers status and host control. A managed install can add a workbench
from its signed channel. Ordinary source checkouts have no configured feed.

- Graphical startup prefers desktop when available. Choose `--desktop`, `--web`
  or `--tray-only` for this launch. Opening either workbench needs an owner.
- Icon-only startup starts or reuses the owner by default. Add `--no-host` to
  avoid starting it, or `--host` to override a saved opt-out. Explicit menu
  commands can always start the host. CLI and stdio startup are independent.
- **启动** selects a single startup view. The host toggle appears only for
  tray-only startup. **窗口与退出** contains the desktop behavior preferences.
  Choices are scoped to the Windows user and canonical data path.
  Login launch is opt-in via the user's Startup folder. A registered shortcut
  does not guarantee Windows will run it. Remove the entry before moving a
  checkout. Overrides on a single launch are never written to the shortcut.
- **刷新状态** reads the current task counts and HTTP MCP state. Opening a
  workbench or settings does not enable MCP. Turning MCP off leaves the host,
  WebUI and external stdio callers in place.
- **退出托盘** reveals hidden views and removes the icon. **停止后台** requests
  window release before a generation-bound host shutdown and retains the tray.
  **退出 ivoraige** also exits the tray after confirmed registry release.
  **退出时仅关闭桌面** changes that last command to leave tray and host running.
  The tray does not terminate processes or close browser tabs.

## Managed application updates

An installation can provide `desktop-channel.json` beside its base
`package.json`. Set `manifest` to a fixed HTTPS URL and `publicKey` to the PEM
encoding of a trusted Ed25519 SPKI key. Provision this file with the trusted
bootstrap. Never take the key from a download, an imported store or a browser.
A normal checkout has no channel. No official package is published by this PR.

The **更新** menu and paired workbench share preferences. Reminders default on.
Automatic download, next-start installation and Windows notifications default
off. A manual install queues a verified package for the next safe cold start.
Finish active tasks and quit the application before reopening it. Starting
a second window, refreshing the browser or leaving the host running cannot
activate the update. The bootstrap, tray executable and Node runtime stay in
place. The selected application directory includes the host and chosen UI.

For a controlled release, assemble a clean app directory with the matching
package files, production dependencies, src, plugins, built dist, and license
files. A desktop bundle additionally needs the matching native binary in
`dist/native` and the desktop scripts. In an isolated signing environment, set
`IVORAIGE_RELEASE_KEY_FILE` to an Ed25519 private key file outside that tree.
Use only variants supported by the assembled application.

```text
node scripts/build-managed-update.mjs APP NEW_OUTPUT_DIR core web desktop
```

Review the generated archives before distributing them. The builder writes
versioned tarballs and a signed `current.json` envelope valid for 30 days.
The envelope holds a base64 payload and its base64 Ed25519 signature. Publish
the assets alongside the manifest on the same origin, without redirects.
Renew the signed metadata before expiry. The build command never uploads.

After a source build, `node test/native/managed-update.mjs` exercises packaging,
signature checks, deferred activation and startup of the resulting WebUI
in a disposable directory. See the [scope and evidence](../docs/plan/0.1.x/evidence/managed-update-0.1.x.md).

## Opt-in acceptance

Run in a disposable interactive Windows session with a private temp directory.
Build the debug desktop and tray as above. The test driver is a separate tool
that operates the native popup of the fixture PID. The test uses an isolated
WebView2 profile with a local debugging port and a loopback model fixture.

```bat
cl.exe /nologo /std:c++17 /utf-8 /EHsc /MT /W4 /DUNICODE /D_UNICODE test\native\tray-driver.cpp /Fo:dist\tray\driver.obj /link /OUT:dist\tray\driver.exe User32.lib
node test/native/tray-lifecycle-windows.mjs
```

The smaller `node scripts/tray.mjs --smoke --data-dir "<fresh directory>"`
checks just icon registration/removal. [Results and gaps](../docs/plan/0.1.x/evidence/tray-lifecycle-0.1.x.md)
separate observed process release from expected behavior on other platforms.
