# Independent Windows tray slice (D05)

The Windows notification-area process is separate from the desktop application.
It does not load Tauri, Wry, WebView2, or a hidden browser window. The process has
one invisible Win32 message window for the notification area and Explorer restart.
The Node source launcher exits. On initial display and refresh a native worker
authenticates the selected publication, reads one limited summary and verifies
the binding again. It never launches Node, a command interpreter or an Owner.
The worker checks the registration, generation, SID, pipe PID and current process
handle. Closing the tray cancels pending reads and waits for I/O completion.
An optional local event and process termination can wake the worker. The event
carries no commands or data. There is no periodic idle query.

Use a matching launcher and tray executable. On Windows, the single-instance
lock and the refresh event use the same per-directory case rules as the owner.
A source launcher without the host addon asks the selected tray executable for
those rules once, before starting the icon. This metadata probe opens no view
and creates no data directory. An unreadable or incompatible response stops
the launch. Installed builds read the same rules in the addon.

The short-lived Node action bridge shares the local controller with the CLI.
Explicit Start opens no UI. Stop targets the displayed generation once and separately checks its
process, store release and final cleanup receipt. Quitting the tray leaves the
Owner running.

## Packaged launcher

Use `ivoraige tray --binary FILE --data-dir DIR` or the portable `ivoraige.cmd tray` with the same options.
The executable is optional and supplied separately. Pass an absolute path to a
matching, trusted build. See [optional Windows entries](../docs/plan/0.1.x/host-control-guide.md#optional-windows-entries).
The HTTP MCP command sets the value shown on the menu for the displayed
generation. Only a fresh, authenticated observation enables it. A lost response
allows a readback but no second write. Existing clients still need authorization.

## Source build and launch

On Windows x64, install Visual Studio C++20 tools and a Windows SDK with C++/WinRT. Run the
following commands from the repository root after preparing dependencies and DSH.

```bat
npm run build
node scripts/build-windows-host.mjs --tray
node --test tray/bridge.test.mjs
node scripts/tray.mjs --tray-only --no-host --data-dir "%LOCALAPPDATA%\ivoraige-tray-owner"
```

This development entry reuses the repository's Node runtime/kernel build
prerequisites. It does not build or install the desktop app. To enable the
desktop for Workbench and Settings, add `--desktop-binary "path to a matching
ivoraige desktop executable"`. The native window needs WebView2 and built Web
assets. With only Web installed the graphical launcher opens the browser.
Use `--binary` to select an external tray. The CLI observer stays passive unless
you request graphical startup. See [launch options and exit behavior](../docs/plan/0.1.x/host-control-guide.md#optional-windows-entries).

For the interactive lifecycle check use an isolated Windows session and a private
temporary directory. Build the tray as above. In an x64 Developer Command Prompt run

```bat
cargo build --locked --manifest-path desktop/Cargo.toml
cl.exe /nologo /std:c++17 /utf-8 /EHsc /MT /W4 /DUNICODE /D_UNICODE test\native\tray-driver.cpp /Fo:dist\tray\driver.obj /link /OUT:dist\tray\driver.exe User32.lib
node test/native/tray-lifecycle-windows.mjs
```

The test opens the fixture's menu, holds one loopback translation, checks the
running count across close and reopen, then exercises the exit choices.
It uses a private WebView2 profile and removes its own preference key.

`node scripts/tray.mjs --smoke --data-dir "<fresh isolated directory>"` waits for
`Shell_NotifyIconW(NIM_ADD)`, deletes the icon and checks the native exit code. It
does not start or query an Owner. Failure on a session without an accessible
Explorer notification area is not a pass. This is only icon registration/removal,
not a test of menus, independent install, desktop focus or shutdown.

## Inspect and verify

Run `dist\tray\ivoraige-tray.exe --probe-status "C:\absolute\data"` with
captured stdout to use the same query without an icon. An absent, temporary
or unknown result has no extra fields. A ready line gives generation, HTTP MCP
flag, running count, queued count and PID. The MCP flag is 0 or 1 for disabled
or enabled, -1 for unknown, -2 for unavailable and -3 for changing. A count
of -1 means unknown. This diagnostic cannot issue any control action.

On the development machine, `node scripts/build-windows-probe.mjs` builds the
tray and the test-only monitors. `node --import ./test/fixtures/host-test-env.mjs --test test/host-tray-windows.test.mjs`
checks the cumulative process count for each probe with a Windows Job Object.
On an interactive Windows desktop, `node test/native/tray-resident-windows.mjs`
verifies repeated refreshes in the same process, coalesced notifications, owner
handoff and quitting during a pending read. The monitor closes only the window
it started. `node test/native/tray-actions-windows.mjs` builds a separate test driver
that runs the production observer, choice validation and action bridge against
an isolated owner without sending desktop input. `node test/native/tray-observation-windows.mjs` records cold and
resident timings. See the [measurement record](../docs/plan/0.1.x/evidence/tray-observer-0.1.x.md)
for the tested scope. Ship only the matching tray executable with an installation
that supports the direct summary. Existing owners without the extension can be
controlled through their matching CLI.

## Reading the Windows tray

Hover or open the menu to check the most recent observation time. When Windows
sends a popup notification and the observation is over five seconds old, the
tray requests a new summary. **刷新状态** requests one explicitly. Counts refer
to the selected data directory. A missing count stays unknown. The tray never
asks for the task list or displays document names.

| Observation | Icon and actions |
| --- | --- |
| No owner | Plain mark. **启动后台** starts without a view. Workbench and Settings appear only with a suitable installation. |
| Temporary CLI registration | Clock. Explicit Start lets the writer lock decide. No owner counts, Stop or HTTP MCP switch. |
| Previous owner confirmed dead, registration still present | Red diamond. Explicit Start or opening an installed view rechecks the registration and uses the normal launcher. Stop and HTTP MCP remain unavailable. |
| Ready | Plain when idle, clock when queued, running or changing services. The HTTP MCP switch targets the observed generation. Unavailable entries are omitted. |
| Starting or shutting down | Clock. Wait for the transition or refresh. |
| Unverified or failed | Red diamond. Refresh to check. Owner controls require an authenticated generation. |

A Windows reboot can leave a private endpoint record without a running host. A newly opened tray without an authenticated process handle can offer **检查并启动后台** when discovery is unknown. On a requested start, including a saved background-start preference, the bridge checks that the exact pipe is missing both before and under an exclusive store lease. The private registration and endpoint must still match. It then releases the lease and uses normal startup, which must acquire ownership again. A busy pipe, an active writer or an unverified path blocks this recovery. Observation alone never starts a host or clears a record.

Recovery requires a signalled process handle from this tray's authenticated
observation, the same registration and publication, and a missing pipe.
A timeout, a busy pipe or a cold `--probe-status` cannot establish death.
Refresh never starts an owner. The source-tree action test also exercises
these cases without creating a notification icon or activating a window.

**退出托盘** leaves the owner running. **停止后台** asks for confirmation.
The startup submenu and exit choices follow the same preferences as Settings.

## Interactive status check

Build the test driver as above. In a private interactive session run from the
repository root, with the built Web assets for the view-enabled cases.

```bat
node scripts/build-windows-probe.mjs
node test/native/tray-status-windows.mjs
dist\tray\driver.exe samples dist\tray\samples.png
```

The test first checks a separate layout without UI assets, including a Job
Object count across a refresh. It removes its own test icon and sends
`TaskbarCreated` twice to the fixture window. It then checks task changes,
HTTP MCP and a temporary registration. To capture the actual popup at selected
screen coordinates, append space-separated `x,y` pairs to the Node command.
The sample sheet uses the production renderer offscreen. See the
[Windows evidence and remaining checks](../docs/plan/0.1.x/evidence/tray-status-0.1.x.md)
for actual capture sizes, Explorer recovery scope and other platforms.

## Managed application updates

The Windows preview uses a trusted `desktop-channel.json` beside the base
`package.json`. It supplies a fixed HTTPS manifest URL and an Ed25519 SPKI
public key in PEM format. Supply the trust anchor separately from the media.
No default channel is configured. Ordinary refresh continues to use the native
observer, including when there is no channel.

For the current [Slint setup and maintenance kit](../installer/README.md),
the installed launcher starts the selected native tray directly. New managed
login shortcuts reference the stable executable with `--login`. A manual
`--launch` with no overrides can offer basic settings on a tray-only install.
A saved preset with a missing key can be completed from **Finish** in the
service list after checking its destination. Stopping a sample detaches
the waiting client. Use the task reference to read the result once ready.
The native icon remembers that the window was shown per Windows user and
data directory. Only the opened settings client reads or changes shared
preferences through the resident owner. Login, explicit view overrides,
probes and icon refreshes never consume the introduction. A local
hint allows the first timer (three seconds) and hourly checks to skip
Node when reminders and automatic downloads are both disabled. A pending
activation runs on a separate worker after icon registration. The hint
never replaces manifest verification, revision checks or the store lease.
The managed launcher passes the active receipt revision and does not pass
its standard streams to the tray. A scheduled bit from another revision
cannot wake Node. The original CLI layout uses a view hint so a subsequent
cold start can show the installed Web entry without an idle bridge call.
To exercise both starts, build with `--tray-driver` as well and pass
`--menu` to the legacy installation test below.

For the original CLI-only layout, build the tray and portable application, then run
`node test/native/managed-install.mjs` in a private Windows test directory.
The test constructs a local kit using temporary keys and production dependencies.
The source setup command takes `setup MEDIA TRUSTED_CONFIG DESTINATION user|machine core|web|desktop [DATA_DIR]`
after `node src/managed-install.mjs`. Use a new destination. Machine scope
requires an authorized Program Files parent and uses per-account data.
No elevation helper is included.

The installed `ivoraige.cmd` opens the tray. Use `status` to inspect the selection,
`web MEDIA`, `desktop MEDIA` or `core MEDIA` to stage a signed offline selection,
or `check`, `download`, `install` for the configured online channel.
Activation waits for a safe graphical cold start. Exit all windows, the tray
and host before using the local `rollback` command. It switches the program
pointer only. Verify data compatibility before reverting. The runtime and
tray remain fixed in this preview. See the [Windows evidence](../docs/plan/0.1.x/evidence/managed-update-0.1.x.md).
