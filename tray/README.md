# Windows tray

The notification icon runs independently of the desktop. Displaying it and refreshing the background service status need no Node process, WebView2 or hidden workbench. A notification or process exit can trigger a refresh. There is no periodic status poll. Explicit actions, saved startup choices and update checks can start other processes.

## Packaged launcher

ivoraige 0.1.0 is preparing for its first release. No public installer, npm package or update service is available. Use matching local builds for these checks.

| Build | Entry |
| --- | --- |
| Windows x64 installation with tray selected | Use the Start menu or `ivoraige.exe`. Use `ivoraige.exe --tray-only` for the icon without a workbench. With no workbench installed, `ivoraige.exe --settings` opens basic settings. |
| Portable ZIP | `ivoraige.cmd tray --binary FILE --data-dir DIR` |
| npm | `ivoraige tray --binary FILE --data-dir DIR` |

Only the last two examples need an external tray. Supply an absolute path to a trusted matching executable. The CLI tray command observes the background service by default. Add `--launch` to request graphical startup. See [external Windows entries](../docs/plan/0.1.x/host-control-guide.md#windows-desktop-preview).

On an installed copy, **修改或修复安装…** opens maintenance for that copy. To restore a removed tray, choose **Modify** in Windows Installed apps. For offline repair, use the matching full installer. See [maintenance and updates](../installer/README.md#change-or-repair-an-installation).

## Reading the Windows tray

Open the menu to see the last observation time. **刷新状态** requests a fresh reading for the selected data directory. Counts cover running and queued tasks. Unknown counts are not zero. The tray does not request a list of documents or show their names.

- **启动后台** starts the local service without a workbench. Open the desktop or browser separately if installed. Startup and sign-in choices are shared with Settings.
- A clock can mean the service is starting, stopping or busy. Wait for the transition before retrying. A red indicator calls for a fresh status check. If the service remains unknown after a reboot, **检查并启动后台** checks whether startup is safe. A busy store or an unverifiable registration can block it. Check the Windows account and data directory. Keep the registration and data intact.
- The HTTP MCP switch affects only the observed service instance. If a change is unconfirmed, refresh before trying again. Existing clients still need authorization.
- **退出托盘** removes the icon and leaves the service running. **停止后台** asks for confirmation. Save work and check active tasks before stopping it.

## Source build and launch

Use Windows x64 with MSVC C++20 and a Windows SDK including C++/WinRT. After `npm ci` and `npm run setup:dsh`, run these commands from the repository root in a disposable interactive session. Set `IVORAIGE_TEST_DATA` to a fresh, private absolute path.

```bat
npm run build
node scripts/build-windows-host.mjs --tray
node --import ./test/fixtures/host-test-env.mjs --test tray/bridge.test.mjs
node scripts/tray.mjs --tray-only --no-host --data-dir "%IVORAIGE_TEST_DATA%"
```

The source launcher defaults to graphical startup. Use `--desktop-binary FILE` with a matching desktop build, Web assets and WebView2 for desktop actions. To check just icon registration and removal, use `--smoke --data-dir DIR` with a fresh directory and an accessible Explorer notification area.

## Inspect and verify

Capture stdout from `dist\tray\ivoraige-tray.exe --probe-status DIR` for a read-only service check without an icon. A ready result includes the service generation, HTTP MCP state, running and queued counts and process ID. A timeout alone cannot establish that the service has stopped.

From the prepared source tree, build the test monitors and run the [observer checks](../docs/plan/0.1.x/evidence/tray-observer-0.1.x.md).

```bat
node scripts/build-windows-probe.mjs
node --import ./test/fixtures/host-test-env.mjs --test test/host-tray-windows.test.mjs
node test/native/tray-actions-windows.mjs
```

The action probe uses an isolated background service and a test driver. For cold and resident timings use `node test/native/tray-observation-windows.mjs` in a separate interactive session.

## Interactive status check

Use an isolated Windows desktop with Explorer. The probes open real menus and windows. Build the monitors above and the separate menu driver.

```bat
node scripts/build-windows-host.mjs --tray-driver
node test/native/tray-resident-windows.mjs
node test/native/tray-status-windows.mjs
dist\tray\driver.exe samples dist\tray\samples.png
```

The resident probe covers repeated refreshes, switching between service instances and quitting during a pending read. The status probe exercises notification-area recreation, task changes and HTTP MCP. The sample sheet is rendered offscreen. See the [Windows status record](../docs/plan/0.1.x/evidence/tray-status-0.1.x.md) for screen capture and Explorer coverage.

For close, reopen and exit choices during translation, use a working WebView2 runtime and a debug desktop build.

```bat
cargo build --locked --manifest-path desktop/Cargo.toml
node test/native/tray-lifecycle-windows.mjs
```

Finally, [exercise the installed copy](../installer/README.md#windows-sandbox-checks). Check that the workbench is usable after reopening from the icon and that unsaved work blocks maintenance.
