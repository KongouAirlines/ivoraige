# Local owner and HostControl guide

This page covers the local HostControl@1 owner, the browser launcher and the Windows desktop source preview.

## Start and attach

The launcher (`node src/launch.mjs`, or `npm start` after building) starts one resident owner for its data directory, or attaches to the existing owner of that store. It prints the plain loopback server URL. To pair a browser, it places the short-lived, one-use credential in a private, temporary local HTML file and passes only that file's URL to the browser opener, so the secret is not in the opener's process arguments. The file redirects to the workbench with the credential in the URL fragment. The launcher removes the file on normal close or after 30 seconds; an abrupt process termination can leave it until the protected data directory is cleaned up. Do not share this file. The credential is not printed or put in the server URL, registry, query string or persistent browser storage. The page clears the fragment before exchanging it for an HttpOnly owner session. An ordinary link shows the pairing instructions; anonymous requests to `/api/*`, including events, artifacts, settings and installation, and to `/mcp` are denied.

`ivoraige serve --store /absolute/path/store.sqlite` starts or attaches a resident owner, but does not pair a browser. Run the launcher with the same data directory to open a paired workbench. A one-shot business CLI command with `--store` attaches if a resident owner is present; otherwise it creates a temporary owner for that command and releases it on completion. It cannot attach to another temporary owner. `ivoraige mcp --stdio --store /absolute/path/store.sqlite` requires an existing resident owner. Its standard output is reserved for MCP messages; closing its stdin only disconnects the bridge and does not stop the owner. Use the same store selection for every entry.

Updated owner and client entries negotiate chunked business/MCP responses over the protected local connection. Each wire frame remains limited to 1 MiB, with a 32 MiB total serialized-response limit (including base64 and JSON overhead). Larger results report `response-too-large`; a write may already have completed, so do not blindly repeat it. The complete chunked delivery has a 30-second deadline starting after the business handler returns, not a business execution timeout. A stalled delivery closes the connection and releases its business slot; the receiver reports `outcome-unknown`, so inspect the result before retrying. Older peers retain the single-frame limit until both sides are updated.

HTTP MCP is off by default. For a single `serve` run, use `--mcp-enabled` to expose `/mcp` behind the same owner session; `--no-mcp` overrides it. These flags select initial state. A paired workbench or the Windows tray can change the running HTTP MCP endpoint without changing future launches. There is no persisted MCP enable switch yet. An anonymous or independently launched HTTP MCP client cannot use the owner-only endpoint.

Interrupting an attached CLI request or cancelling an MCP request stops its owner IPC wait and asks the request handler to cancel. Closing the stdio bridge cancels its outstanding requests without stopping the resident owner. Cancellation does not prove that a submitted operation was rolled back, and it does not automatically cancel an already admitted background task. Query that task or use its explicit cancel operation instead of blindly resubmitting it.

## Windows desktop preview

Build the source checkout with Node 26.13.0, `npm ci`, `npm run setup:dsh` and `npm run build`. Install a Rust MSVC toolchain with Cargo on PATH, the Visual Studio C++ build tools, a Windows SDK and the WebView2 runtime. The first `npm run desktop` compiles the pinned Tauri 3 alpha and Wry dependencies. The source launcher uses this checkout's Node executable and built web assets. The browser launcher remains `npm start`. [Tauri runtime documentation](https://v3.tauri.app/develop/webview-runtime/)

Use `npm run desktop -- --data-dir "C:/path/to/data"` to select a data directory. Use `npm run desktop -- --settings --data-dir "C:/path/to/data"` for the settings window alone, or select Settings from the desktop sidebar. The browser uses its own same-owner settings view. The settings-only command does not install a tray or open a workbench. The window attaches to the resident owner of that store and adopts its running configuration, or starts an owner with the launcher defaults. A single-use credential reaches the native process through its private child pipe. The window then pairs with the owner's loopback HTTP origin. It uses the same cookie, CSRF checks, API and event stream as the browser. Closing the window leaves the owner and its work running. Use the host exit command below to stop it.

The resident owner serves the shared pages. After updating a source checkout, rebuild the web assets and restart an older owner to pick up the new import API.

The theme button cycles through light, dark and system preferences. Keyboard focus follows the active theme. In a window up to 760 CSS pixels wide, open **段落目录** to find a paragraph, or press Esc to return to its trigger. [v1.4 watercolor controls and sidebar typography](../../requirements/0.1.x/ui-style.md)

The Windows preview also opens model settings, accepts manual revisions in the shared workbench, and downloads frozen Markdown output. It keeps the main view on the paired origin. Use the browser entry for links that open a second window.

Choose **后台导入** for an independent file, or use a project import to queue a file. On Home, first confirm the destination and upload. A queued import opens its task detail immediately. Refresh the view or reopen a window that was closed on the task to see its current progress. A successful import links to its stored document. The task list also provides a recovery path if a browser profile, port or storage preference changes. This preview has been exercised on Windows with WebView2. The [Windows tray](../../../tray/README.md) is a separate executable. See the [Windows interaction record](evidence/tray-lifecycle-0.1.x.md) for observed results and remaining platform work.

## Inspect and stop

`ivoraige host state --store /absolute/path/store.sqlite` queries the selected resident owner. `ivoraige host drain --store /absolute/path/store.sqlite --budget-ms 15000` closes new business admission and waits for a safe boundary. `ivoraige host exit --store /absolute/path/store.sqlite --budget-ms 15000` asks it to finish shutdown. Both return an accepted operation ID, not proof that the process has stopped. Query `ivoraige host operation OPERATION_ID --store /absolute/path/store.sqlite` while the owner channel remains available. A blocked operation can be retried with a new budget. Forced exit is not available; do not delete a lock or registry entry to simulate it. Closing a browser tab does not call exit.

The local registry binds a store's data domain, path and composition to this OS user. Set `IVORAIGE_HOST_REGISTRY_ROOT` to an absolute, private directory only when selecting a controlled registry location for all relevant processes; CLI `--registry-root /absolute/path` makes the same selection per command. A different registry root must not be used to evade an existing owner or domain conflict. Use `ivoraige host domain inspect --store ...` for a read-only diagnostic. `host domain recover` requires an explicit mode, the inspected diagnostic revision and `--confirm`; its verified copy path is for a distinct copied store, not for changing the configuration of an existing store. The CLI does not supply the process-retirement proof needed for migration. Back up the complete store and managed files before recovery.

Settings and component roots define the durable data-domain identity; restarting with different roots is rejected. Explicit identity reconfiguration remains unavailable. PDF and translation options, component repository/release choices and the export root are runtime composition: live attachment rejects conflicting choices, but after stopping the owner a new start may change them. Existing artifacts and managed cleanup records continue to refer to their prior paths. Do not treat this slice as a completed cross-platform desktop, tray or recovery implementation.

Browser tabs share the owner cookie but keep their CSRF tokens in page memory. If another tab refreshes or re-pairs, a stale write token is rejected before business dispatch. The page refreshes and retries that request once, only on the HTTP authentication boundary's explicit signal. Business failures are not automatically retried; another CSRF race leaves the editor mounted so unsaved edits are retained. An invalid owner cookie still requires pairing.

On Windows, owner IPC requires built-in Windows PowerShell 5.1 and .NET Framework with FullLanguage and `Add-Type` permitted. A fixed internal command supports the stock client Restricted execution policy without changing it. ConstrainedLanguage, AppLocker and WDAC restrictions still apply; if they prohibit the helper, use an organization-approved deployment rather than lowering the policy. A native helper creates a current-user-only named pipe, verifies the connected server and client identities, and refuses remote connections before passing HostControl frames. The protected generation capability remains an additional check. Missing or prohibited helper support fails closed; the application does not request elevation or change execution policy. Native security and separate-account acceptance must be checked against the exact build, not inferred from functional tests.

An updated Windows client refuses an older owner whose pipe does not meet these native security checks. Stop that owner through its existing entry before starting the updated build; do not remove its lock or discovery files to force a second owner.

### HTTP 接口设置

在浏览器或桌面设置的「接口」里，可以查看并独立启停当前 owner 的本机 HTTP MCP。地址只在接口启用后显示；开关需要同一 owner 的授权会话和写入保护。停止这一路接口不停止 WebUI、stdio、宿主或其他已受理任务。这里的运行状态不承诺跨重启保存，也不把本地授权接口广播给其他网络客户端。

### Browser opener limits

If the browser opener fails, the launcher reports a warning and removes the pairing page while keeping the owner running for CLI/MCP clients. Run the launcher again in a desktop session with a browser to pair. An attached launcher does not wait 30 seconds just to clean up its page; expired files in the private directory are removed on a subsequent launch.

Ubuntu snap/flatpak browsers may not be able to read pairing pages in a hidden data directory. This has not been tested on the target desktop. A non-sandboxed browser or a data directory permitted by the browser's confinement may provide an alternative. Do not weaken directory permissions or copy pairing credentials into command lines or public links.

CLI relative file paths are read relative to the caller's working directory. The default document sourceId retains the original path argument; an explicit sourceId takes precedence. Attached CLI commands also respect the owner's CLI entry availability and shutdown state.

### Windows 独立托盘预览

按[源码构建步骤](../../../tray/README.md)编译托盘和所需工作台。普通启动运行 `node scripts/tray.mjs --desktop-binary desktop/target/debug/ivoraige-desktop.exe`。两种 UI 都可用时首选桌面。只构建 WebUI 时省略桌面参数即可。使用同一绝对路径的 `--data-dir` 连接已有数据目录。登录自启默认关闭，菜单切换的是当前用户启动文件夹内的快捷方式，系统策略仍可能阻止运行。

| 本次启动选项 | 效果 |
| --- | --- |
| `--desktop` 或 `--web` | 覆盖首选工作台。打开工作台会启动或复用后台 |
| `--tray-only` | 不打开工作台。默认启动或复用后台，适合 CLI 或 MCP 客户端 |
| `--tray-only --no-host` | 仅启动图标，查询状态，不关闭已有后台。可从菜单再启后台或开窗 |
| `--tray-only --host` | 本次明确要求启动或连接后台 |

「启动」中单选可用工作台或仅显示托盘。选仅托盘或未安装工作台时，才显示「同时启动后台」。登录自启单独控制。关窗、最小化和退出偏好收在「窗口与退出」，按用户和数据目录保存。打开设置不需要先开工作台。桌面关窗默认释放，最小化默认保留。可分别选择隐藏到托盘，隐藏期间界面仍占用资源，点「打开工作台」恢复。浏览器自行管理标签页。

悬停看最近一次检查时间、任务计数和 HTTP MCP 状态。普通标志表示空闲或无常驻后台，蓝色时钟表示有任务、临时 CLI 占用或正在切换，红色菱形提示查询或操作异常。菜单按可用状态显示操作。没有工作台时仍可管理后台。临时 CLI 占用目录时请等它结束后点「刷新状态」。通知可能延迟或丢失，刷新不会启动后台。详见[状态和跨屏实测](evidence/tray-status-0.1.x.md)。

已配对的浏览器或桌面工作台也能从「设置 → 常规」更改上述偏好。Windows 下需构建同版本的 dist/tray/ivoraige-tray.exe，并运行相同数据目录的托盘。托盘缺席时不显示这些选项。切回设置窗会刷新。启动界面和随启后台在下次启动时生效，隐藏与退出选择对当前托盘生效。登录开关表示已登记快捷方式，Windows 仍可禁止其运行。

「退出托盘」先请求显示隐藏窗口，后台继续运行。「停止后台」提示影响并请求关窗，按当次宿主标识退出，保留图标。「退出 ivoraige」默认连同图标一起退出，改选「退出时仅关闭桌面」会保留托盘和后台。未保存的编辑可以取消关闭。若未能确认退出，先刷新或通过 `host state` 核实，避免重复发出停止请求。详见[实测范围](evidence/tray-lifecycle-0.1.x.md)。
