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

## Interactive Windows acceptance still needed

1. In a fresh isolated data directory, start only the tray. Check there is no
   WebView/desktop window, select Refresh, and check the Owner is reported absent.
2. Select Start; check the status reaches ready and the matching Owner generation
   from `node src/cli.mjs host state --store "<dir>\store.sqlite" --json`.
   Confirm no window was opened. Restart Explorer and check the icon returns.
3. Check Workbench and Settings are disabled without a desktop executable. With
   one configured, click each and verify the actual desktop windows share the
   selected Owner. Close them; the tray and Owner should still be available.
4. Enable HTTP MCP and check Settings reflects the change. Disable the entry
   and confirm the workbench and owner are still available.
5. Select Stop, cancel once, and confirm no effect. Before a separate Stop request,
   replace the Owner and verify a stale generation cannot stop the replacement.
   Verify a valid stop separately; blocked and unconfirmed are not reported as
   released. Select Quit tray and verify the Owner is unaffected.

### Same-window acceptance for the later minimize-to-tray integration

- Settings-only cold start must not open a workbench. With a main window open, open Settings from its sidebar, leave an edited draft unsaved, then click the tray Settings entry twice. Check that it focuses the same native window and retains the draft, rather than opening another settings window.
- On a workbench task detail route, opt into minimize to tray and use the tray Workbench entry twice. Check the same native window, route, task ID and Owner generation, with no second window. With no compatible tray, standard system minimize must still work.
- Neither existing-window check is established by the first slice: its tray bridge acknowledges launching a process, not reusing or focusing an existing native window. Verify these cases interactively after implementing reuse; the current difference is source evidence, not a click-through result.

The preview does not ship an installer, auto-start, arbitrary service controls,
or a desktop minimize/restore hook. The desktop uses standard system minimize
unless a separate, explicit integration is added. The tray never kills a process.
