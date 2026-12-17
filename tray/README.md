# Independent Windows tray slice (D05)

The Windows notification-area process is separate from the desktop application.
It does not load Tauri, Wry, WebView2, or a hidden browser window. The process has
one invisible Win32 message window for the notification area and Explorer restart;
the Node launcher exits. Its short-lived action bridge shares the local controller
with the CLI. Read-only observation never boots an Owner. Explicit Start opens
no UI. Stop targets the displayed generation once and separately checks its
process, store release and final cleanup receipt. Quitting the tray leaves the
Owner running.

## Source build and launch

On Windows x64, install Visual Studio C++ tools and the Windows SDK. Run the
following commands from the repository root after preparing dependencies and DSH.

```bat
npm run build
node scripts/build-windows-host.mjs --tray
node --test tray/bridge.test.mjs
node scripts/tray.mjs --data-dir "%TEMP%\ivoraige-tray-owner"
```

This development entry reuses the repository's Node runtime/kernel build
prerequisites. It does not build or install the desktop app. To enable the
Workbench and Settings entries, add `--desktop-binary "path to a matching
ivoraige desktop executable"` to the launcher. The desktop launcher needs the
matching built UI assets; its spawn is not evidence that a window became visible.
Without a desktop executable these entries are unavailable and no browser opens
automatically. To use a tray executable outside `dist/tray`, pass `--binary`.

`node scripts/tray.mjs --smoke --data-dir "<fresh isolated directory>"` waits for
`Shell_NotifyIconW(NIM_ADD)`, deletes the icon and checks the native exit code. It
does not start or query an Owner. Failure on a session without an accessible
Explorer notification area is not a pass. This is only icon registration/removal,
not a test of menus, independent install, desktop focus or shutdown.

## Interactive Windows acceptance still needed

1. In a fresh isolated data directory, start only the tray. Check there is no
   WebView/desktop window, select Refresh, and check the Owner is reported absent.
2. Select Start; check the status reaches ready and the matching Owner generation
   from `node src/cli.mjs host state --store "<dir>\store.sqlite" --json`.
   Confirm no window was opened. Restart Explorer and check the icon returns.
3. Check Workbench and Settings are disabled without a desktop executable. With
   one configured, click each and verify the actual desktop windows share the
   selected Owner. Close them; the tray and Owner should still be available.
4. Select Stop, cancel once, and confirm no effect. Before a separate Stop request,
   replace the Owner and verify a stale generation cannot stop the replacement.
   Verify a valid stop separately; blocked and unconfirmed are not reported as
   released. Select Quit tray and verify the Owner is unaffected.

### Same-window acceptance for the later minimize-to-tray integration

- Settings-only cold start must not open a workbench. With a main window open, open Settings from its sidebar, leave an edited draft unsaved, then click the tray Settings entry twice. Check that it focuses the same native window and retains the draft, rather than opening another settings window.
- On a workbench task detail route, opt into minimize to tray and use the tray Workbench entry twice. Check the same native window, route, task ID and Owner generation, with no second window. With no compatible tray, standard system minimize must still work.
- Neither existing-window check is established by the first slice: its tray bridge acknowledges launching a process, not reusing or focusing an existing native window. Verify these cases interactively after implementing reuse; the current difference is source evidence, not a click-through result.

The first slice does not ship an installer, auto-start, per-service/MCP controls,
or a desktop minimize/restore hook. The desktop uses standard system minimize
unless a separate, explicit integration is added. The tray never kills a process.
