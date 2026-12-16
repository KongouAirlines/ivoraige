# Local owner and HostControl guide

This page covers the local HostControl@1 owner, the browser launcher and optional Windows previews.

## Start and attach

The launcher (`node src/launch.mjs`, or `npm start` after building) starts one resident owner for its data directory, or attaches to the existing owner of that store. It prints the plain loopback server URL. To pair a browser, it places the short-lived, one-use credential in a private, temporary local HTML file and passes only that file's URL to the browser opener, so the secret is not in the opener's process arguments. The file redirects to the workbench with the credential in the URL fragment. The launcher removes the file on normal close or after 30 seconds; an abrupt process termination can leave it until the protected data directory is cleaned up. Do not share this file. The credential is not printed or put in the server URL, registry, query string or persistent browser storage. The page clears the fragment before exchanging it for an HttpOnly owner session. An ordinary link shows the pairing instructions; anonymous requests to `/api/*`, including events, artifacts, settings and installation, and to `/mcp` are denied.

`ivoraige serve --store /absolute/path/store.sqlite` starts or attaches a resident owner, but does not pair a browser. Run the launcher with the same data directory to open a paired workbench. A one-shot business CLI command with `--store` attaches if a resident owner is present; otherwise it creates a temporary owner for that command and releases it on completion. It cannot attach to another temporary owner. `ivoraige mcp --stdio --store /absolute/path/store.sqlite` requires an existing resident owner. Its standard output is reserved for MCP messages; closing its stdin only disconnects the bridge and does not stop the owner. Use the same store selection for every entry.

Updated owner and client entries negotiate chunked business/MCP responses over the protected local connection. Each wire frame remains limited to 1 MiB, with a 32 MiB total serialized-response limit (including base64 and JSON overhead). Larger results report `response-too-large`; a write may already have completed, so do not blindly repeat it. The complete chunked delivery has a 30-second deadline starting after the business handler returns, not a business execution timeout. A stalled delivery closes the connection and releases its business slot; the receiver reports `outcome-unknown`, so inspect the result before retrying. Older peers retain the single-frame limit until both sides are updated.

HTTP MCP is off by default. For a single `serve` run, use `--mcp-enabled` to expose `/mcp` behind the same owner session; `--no-mcp` overrides it. There is no persisted MCP enable switch yet. An anonymous or independently launched HTTP MCP client cannot use the owner-only endpoint.

Interrupting an attached CLI request or cancelling an MCP request stops its owner IPC wait and asks the request handler to cancel. Closing the stdio bridge cancels its outstanding requests without stopping the resident owner. Cancellation does not prove that a submitted operation was rolled back, and it does not automatically cancel an already admitted background task. Query that task or use its explicit cancel operation instead of blindly resubmitting it.

## Optional Windows entries

The Windows x64 npm package and portable ZIP include launch scripts. You can use the CLI, stdio MCP and local server without installing a tray or a desktop. To add one, obtain a trusted executable from the same build. The launcher checks the file path and extension. It does not authenticate the publisher or find, download or build a program for you.

```bat
ivoraige tray --binary "C:\Apps\ivoraige-tray.exe" --data-dir "D:\My data"
ivoraige desktop --binary "C:\Apps\ivoraige-desktop.exe" --settings --data-dir "D:\My data"
```

For a local npm install use `node_modules\.bin\ivoraige.cmd` from the installation folder. For the portable ZIP use its `ivoraige.cmd`. Put the entry name first. Omit `--settings` for the workbench. The desktop needs WebView2 and the matching Web assets. Add `--desktop-binary "C:\Apps\ivoraige-desktop.exe"` to the tray command to use the desktop for Workbench and Settings. A successful tray launch means the process started. Check its icon before relying on it.

The plain CLI tray command observes the owner without creating a store. Add `--launch` for graphical startup with the saved preferences. The source launcher `node scripts/tray.mjs` defaults to graphical startup. The default is desktop with a matching executable and Web assets, then Web alone, then the tray. Override the view once with `--desktop`, `--web` or `--tray-only`. Tray-only graphical startup starts or reuses the owner unless disabled. Use `--tray-only --no-host` to avoid starting it or `--tray-only --host` to request it. Both workbenches need an owner. With no UI, the menu omits Workbench and Settings. You can still inspect status or explicitly start the owner.

In **Settings → General** or the tray menu choose the startup view and, for desktop, whether to start minimized. The Windows sign-in shortcut is off by default. Windows can disable a registered shortcut. Remove it before moving the launchers. One-time flags never change the shortcut. The tray owns these preferences for the current user and data directory. Refocus Settings to read changes. Opening Settings uses a separate native view with the desktop, or the settings route in a paired browser tab with Web.

To start a background owner without a view, use **启动后台**. **开启 HTTP MCP** and **关闭 HTTP MCP** change only that entry for the selected owner. The tray omits unavailable entries and disables the switch while its state is unknown or changing. Refresh to check an uncertain result. A change does not grant client credentials, enable remote access or persist a new startup preference.

## Windows desktop preview

Build the source checkout with Node 26.13.0, `npm ci`, `npm run setup:dsh` and `npm run build`. Install a Rust MSVC toolchain with Cargo on PATH, the Visual Studio C++ build tools, a Windows SDK and the WebView2 runtime. The first `npm run desktop` compiles the pinned Tauri 3 alpha and Wry dependencies. The source launcher uses this checkout's Node executable and built web assets. The browser launcher remains `npm start`. [Tauri runtime documentation](https://v3.tauri.app/develop/webview-runtime/)

Use `npm run desktop -- --data-dir "C:/path/to/data"` to select a data directory. Use `npm run desktop -- --settings --data-dir "C:/path/to/data"` for the settings window alone, or select Settings from the desktop sidebar. The two options may appear in either order. The desktop and tray resolve directory aliases before selecting a local session. The browser uses its own same-owner settings view. The settings-only command does not install a tray or open a workbench. The window attaches to the resident owner of that store and adopts its running configuration, or starts an owner with the launcher defaults. A single-use credential reaches the native process through its private child pipe. The window then pairs with the owner's loopback HTTP origin. It uses the same cookie, CSRF checks, API and event stream as the browser. Closing the window leaves the owner and its work running. To stop this preview’s owner, first run `ivoraige host observe --store FILE --json`. Check its generation, then use `ivoraige host exit --wait --expected-generation ID --store FILE --json`.

Native close checks drafts and pending settings writes. By default it releases the view. Minimizing and optional hide-to-tray keep the renderer alive. Opening the same view again restores it. Exiting the tray reveals hidden views. Stopping the owner requests window release first and leaves the tray running. Full quit is the default Quit action. Choose desktop-only quit to keep the tray and owner. External browser tabs stay under user control.

A plain CLI exit targets the owner it finds at invocation. Supplying the generation you observed protects a replacement owner from a stale stop request. [Desktop session checks](evidence/shell-session-0.1.x.md)

The resident owner serves the shared pages. After updating a source checkout, rebuild the web assets and restart an older owner to pick up the new import API.

The theme button cycles through light, dark and system preferences. Keyboard focus follows the active theme. In a window up to 760 CSS pixels wide, open **段落目录** to find a paragraph, or press Esc to return to its trigger. [v1.4 watercolor controls and sidebar typography](../../requirements/0.1.x/ui-style.md)

The Windows preview also opens model settings, accepts manual revisions in the shared workbench, and downloads frozen Markdown output. It keeps the main view on the paired origin. Use the browser entry for links that open a second window.

Choose **后台导入** for an independent file, or use a project import to queue a file. On Home, first confirm the destination and upload. A queued import opens its task detail immediately. Refresh the view or reopen a window that was closed on the task to see its current progress. A successful import links to its stored document. The task list also provides a recovery path if a browser profile, port or storage preference changes. This preview has been exercised on Windows with WebView2. The Windows tray preview is a separate executable; installers, menu interaction checks and native testing on additional platforms are later acceptance steps.

## macOS desktop source preview

Close an individual window to leave the background host running. Use **⌘Q** or the application’s Quit menu to choose **Stop Host and Quit** or **Quit Desktop Only**. A full quit checks shutdown for the host paired to this desktop. The workbench stays open while it waits for confirmation. If the host refuses or its exit remains uncertain, the dialog explains what happened. You can keep the windows open, retry when available or quit only the desktop. A host that accepted a pending stop may still complete it. If the host changed, reopen the desktop to connect to the new host. The desktop checks open editors again before closing. Set `IVORAIGE_QUIT_DESKTOP_ONLY=1` to skip the background stop option.

关闭单个窗口会保留后台。按 **⌘Q** 或选择应用菜单中的退出，可选「停止后台并退出」或「仅退出桌面」。停止请求只针对桌面配对的后台代次，等待确认期间保留工作台。如果后台拒绝或退出仍待确认，对话框会显示原因，可以保留窗口、在可用时重试，或仅退出桌面。后台已受理的停止请求仍可能随后完成。如果后台已换代，请重新打开桌面以连接新后台。关窗前会再次检查编辑状态。设定 `IVORAIGE_QUIT_DESKTOP_ONLY=1` 可直接走仅退出桌面的流程。

[Supported behavior and verification](evidence/macos-desktop-quit-0.1.x.md)

## Inspect and stop

Use `ivoraige host observe --store /absolute/path/store.sqlite --json` for a compact, read-only local status. A live result includes a generation. `absent` means there is no discoverable owner. `temporary` denotes a one-shot CLI registration. A timeout, stale endpoint, invalid identity or unverifiable permissions produce `unknown` and a nonzero exit code. None of these observations grants a write lease. The command starts no owner, creates no directory or database, and reads no document names. Use `ivoraige host summary --store FILE --json` for the authenticated generation, host PID, running and queued task counts, and HTTP MCP availability, busy state and enabled state. A null field means the information is unavailable. A client that does not recognize the projection reports `unknown`. No title, prompt, credential, address, or file path is included. Use `host state` to inspect the authenticated owner's full control state.

`ivoraige host drain --store FILE --budget-ms 15000` closes admission. `ivoraige host exit --store FILE --budget-ms 15000` requests shutdown. Both return an accepted operation ID. Use `ivoraige host operation OPERATION_ID --store FILE` while the channel remains available. A blocked operation can be retried with a new budget.

For a checked stop, use `ivoraige host exit --wait --expected-generation ID --store FILE --json` with the ID from the previous observation. The command sends one request. Exit code 0 requires a verified final receipt, termination of the original process and independent proof of ownership release. Read `exitObservation` for the separate facts. A still-running embedding process keeps the result unknown even after closing its store. A lost receipt leaves `cleanupOutcome` unknown even if the original process stopped. The command cannot kill a process. Use an older owner's existing controller if it lacks the negotiated observation feature.

Closing a browser tab sends no exit request. An admitted translation continues on the resident owner. Reopen the same task from its task list to check progress without submitting it again. Save any unsaved input first. When navigating away inside the workbench, cancel the discard prompt to keep editing. The prompt follows the latest committed interface language, including changes made in a separate settings window. Leave the lock and registration files in place while diagnosing a failed or unconfirmed shutdown.

The local registry binds a store's data domain, path and composition to this OS user. Set `IVORAIGE_HOST_REGISTRY_ROOT` to an absolute, private directory only when selecting a controlled registry location for all relevant processes; CLI `--registry-root /absolute/path` makes the same selection per command. A different registry root must not be used to evade an existing owner or domain conflict. Use `ivoraige host domain inspect --store ...` for a read-only diagnostic. `host domain recover` requires an explicit mode, the inspected diagnostic revision and `--confirm`; its verified copy path is for a distinct copied store, not for changing the configuration of an existing store. The CLI does not supply the process-retirement proof needed for migration. Back up the complete store and managed files before recovery.

Settings and component roots define the durable data-domain identity; restarting with different roots is rejected. Explicit identity reconfiguration remains unavailable. PDF and translation options, component repository/release choices and the export root are runtime composition: live attachment rejects conflicting choices, but after stopping the owner a new start may change them. Existing artifacts and managed cleanup records continue to refer to their prior paths. Do not treat this slice as a completed cross-platform desktop, tray or recovery implementation.

Browser tabs share the owner cookie but keep their CSRF tokens in page memory. If another tab refreshes or re-pairs, a stale write token is rejected before business dispatch. The page refreshes and retries that request once, only on the HTTP authentication boundary's explicit signal. Business failures are not automatically retried; another CSRF race leaves the editor mounted so unsaved edits are retained. An invalid owner cookie still requires pairing.

On Windows x64, the Node-API v8 module at `dist/host/win32-x64/ivoraige.node` implements owner IPC and private filesystem operations. It creates a current-user-only named pipe, refuses remote connections, and verifies both peer identities before handing connections to HostControl. HostControl also checks the protected generation capability. If the module is missing, incompatible or blocked by application control, owner operations fail closed. Repair the installation or rebuild the source checkout with `npm run build`. The module runs with the current user's permissions and requires neither PowerShell 5.1 nor PowerShell 7. The exact release artifacts still need separate-account and clean-image acceptance. [Windows source build requirements](../0.1.0/development-guide.md#准备与启动)

An updated Windows client refuses an older owner whose pipe does not meet these native security checks. Stop that owner through its existing entry before starting the updated build; do not remove its lock or discovery files to force a second owner.

### Changing or restoring an installation

Save edits first. For each affected data directory, check the original generation and use the checked stop above. If a temporary command is still using the store, let it finish. If the result is unknown, check the original installation and registry. Never remove an ownership file to force an upgrade.

Stage a verified package in a separate directory. On Windows, a process can keep its native module mapped even after it closes its database. Retain the old directory until all processes using it have exited. Start the selected version in a fresh process and check the same data directory. A compatible previous version can be restored using the same precautions. Back up the store and managed files before any schema change. Restoring just the program cannot undo a data migration.

The local installer integration in `src/host-maintenance.mjs` lets a launcher reserve a specific store while committing or reverting its version selection. The launcher must still check package integrity, compatibility and process lifetime. The standalone CLI exposes no installer or rollback command.

### HTTP 接口设置

在浏览器或桌面设置的「接口」里，可以查看并独立启停当前 owner 的本机 HTTP MCP。地址只在接口启用后显示；开关需要同一 owner 的授权会话和写入保护。停止这一路接口不停止 WebUI、stdio、宿主或其他已受理任务。这里的运行状态不承诺跨重启保存，也不把本地授权接口广播给其他网络客户端。

### Browser opener limits

If the browser opener fails, the launcher reports a warning and removes the pairing page while keeping the owner running for CLI/MCP clients. Run the launcher again in a desktop session with a browser to pair. An attached launcher does not wait 30 seconds just to clean up its page; expired files in the private directory are removed on a subsequent launch.

Ubuntu snap/flatpak browsers may not be able to read pairing pages in a hidden data directory. This has not been tested on the target desktop. A non-sandboxed browser or a data directory permitted by the browser's confinement may provide an alternative. Do not weaken directory permissions or copy pairing credentials into command lines or public links.

CLI relative file paths are read relative to the caller's working directory. The default document sourceId retains the original path argument; an explicit sourceId takes precedence. Attached CLI commands also respect the owner's CLI entry availability and shutdown state.

### Windows 独立托盘预览

托盘是单独的 Win32 可执行文件，不链接 Tauri，也不创建 WebView。匹配版本的托盘预览可执行文件放入源码项目的 `dist/tray` 后，用 `node scripts/tray.mjs --tray-only --no-host --data-dir <数据目录>` 只显示图标。省略这两个选项会按启动偏好打开相应入口。传 `--desktop-binary dist/native/ivoraige-desktop.exe` 可指定匹配的桌面端。仅有 Web 资源时可使用浏览器。两者都没有时，菜单省略工作台和设置，仍可查看状态、启停同一数据域的后台和退出托盘。

托盘的状态查询直接使用本机管道。登录后仅有托盘时，刷新不会创建数据目录、启动 Node、后台或工作台。启动器本身和明确的启动、停止、打开窗口或切换 HTTP MCP 操作仍可使用 Node。状态变化事件只提示重新鉴权，宿主进程消失也只触发重新核实。找到临时命令登记时，可明确选择启动，由写入锁裁决。托盘无权根据摘要判定更新安全。

如果托盘显示「原后台已退出，可重新启动」，可点「启动后台」或打开已安装的工作台。托盘会再次核对旧登记，启动器仍须取得写锁或连接当前后台。旧登记不能用来停止后台、切换 HTTP MCP 或确认退出完成。仅刷新不会启动任何入口。

如果托盘没有见过原后台，或后台仍存活但不响应，菜单会保留「无法确认宿主状态」。请先刷新，再检查访问权限、数据目录和版本。需要恢复时可用同一数据目录显式启动正常入口，勿删除锁文件。

普通 npm 和便携 ZIP 继续用各自的升级路径。受管预览的安装包可用自带的 `ivoraige.cmd status` 查看当前版本和更新阶段。安排安装后，完成任务并退出工作台、后台与托盘，再从安装目录重新打开。

已安装 Windows x64 核心包时可按[选装入口](#optional-windows-entries)运行。选择「开启 HTTP MCP」或「关闭 HTTP MCP」只改变当前宿主的接口状态。未启动、未安装插件、正在切换或无法核实时菜单不可用。回执丢失后先刷新，不会自动重复执行。客户端仍须单独鉴权。

无角标时，悬停可区分「无常驻后台」和「后台空闲」。蓝色时钟表示任务或操作进行中，红色菱形提示异常或状态无法确认。提示显示最近核对时间，有可信摘要时显示运行中与排队数量、HTTP MCP 状态，不显示文档名。需要立即核对时可点「刷新状态」。

「退出托盘」保留后台。「停止后台」会先提示影响，核对当前 generation 并等待安全退出结果。最小化、关窗和退出按已选偏好执行。见[通知区、跨屏菜单和关窗续跑实测](evidence/tray-status-0.1.x.md)。
