# 受管工作台更新与 Windows 托盘验收（0.1.x）

[设计范围](../desktop-lifecycle.md) · [运行说明](../host-control-guide.md#windows-独立托盘预览) · [构建与签名](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/tray/README.md#managed-application-updates) · [首次关窗实测](tray-lifecycle-0.1.x.md)

该记录覆盖已退役的 ZIP 预览。当前单文件安装版请看[安装与维护](../installation.md)和[成品验收](../validation/desktop.md#windows-product)。

## 当时的可用范围

以安装目录内的 `desktop-channel.json` 为信任起点。安装方提供 HTTPS 清单地址和 Ed25519 公钥。普通源码检出没有这个文件，不显示更新菜单，也不联网检查版本。[Windows 安装预览](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/installer/README.md#reproducing-the-format-1-preview)的公开密钥由编译时固定的配置提供，实际发布与密钥保管另行安排。本次没有发布版本。

[更新器](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/src/shell-updates.mjs)处理三种独立交付的应用目录。core 包含内核、CLI、原生宿主模块和入口脚本，web 带 Web 工作台，desktop 同时带桌面外壳和 Web 资源。安装工作台会取得对应的完整匹配目录。日常更新只选当前组合。Slint 安装的稳定入口读取安装记录，直接选择对应的原生托盘。桥接、运行时和托盘随应用版本一起切换。维护工具使用独立的固定运行时。直接执行源码 CLI 或 `npm start` 仍使用所在检出。

| 用户操作 | 结果 |
| --- | --- |
| 及时提醒 | 默认开启。更新可用时在托盘上部和已打开工作台的侧栏提示。Windows 额外通知默认关闭 |
| 自动下载 | 默认关闭。开启后即使不提醒也可下载。两项均关闭时只手动检查 |
| 自动安装 | 默认关闭。开启后仅在下一次完整图形冷启动尝试切换。手动模式下下载后一直等待明确的安装操作 |
| 安排安装 | 只安排当前包在下一次安全启动生效。不会主动退出工作台、终止其他客户端或停止任务 |
| 安装工作台 | 仅无工作台且配置更新源时显示。选 Web 或桌面后下载并安排切换，保留正在运行的后台 |

托盘先注册图标。首次定时点在 3 秒后，此后每小时检查本地提示。关闭提醒和自动下载时，无需为定时、普通刷新或状态查询派生 Node。提示文件含四项偏好、安装修订和待装标志。旧命令行布局用当前视图标记代替修订。提示只能唤醒助手或恢复菜单显示，不能指定路径或代替验签。待安装操作使用专门的异步工作线程。维护准入限时 155 秒，托盘等待最多 180 秒。等待期间可以打开菜单，退出请求将延后到处理结束。自动检查间隔为六小时，手动检查不受间隔限制。工作台只读取本机更新状态。Windows 使用系统通知区域提示，系统可能抑制。发布渠道、偏好和安装目录不通过浏览器写入任意地址或路径。

## 可信范围和失败处理

- 按安装路径、当前用户和规范化数据目录隔离更新状态。用户私有目录与业务数据分开。SQLite 写事务防止托盘和工作台重复下载。检查和下载通过后台助手或已配对宿主完成，不增加常驻 UI 进程。
- 请求仅允许受信配置中的 HTTPS 地址。清单最大 64 KiB，拒绝重定向。先验签，再检查产品、格式、平台、架构、过期时间和稳定版版本号。下载限制为 512 MiB，校验签名覆盖的字节数和 SHA-256。安装时重新验签、校验缓存内容，检查归档路径、链接、条目数量、展开大小和入口文件。
- 只有完整图形冷启动会应用已安排的更新。重复启动或检测到桌面窗口时只读当前选择。首次安装、激活和本地回退调用 [#134 的维护接口](../../../../src/host-maintenance.mjs)。先绑定数据域，解包时不占用业务库，实际改名和提交版本指针前重新核对并持有写锁。遇到占用或域身份变化时保留原选择。未确认释放时不重复提交。
- 原命令行布局的 `ivoraige.cmd status` 可脱离工作台查看状态。`web MEDIA`、`desktop MEDIA` 和 `core MEDIA` 从本地签名介质暂存相应组合。确认数据兼容并退出应用后，用本地 `rollback` 恢复上一程序目录并关闭下次启动自动安装。该命令不恢复业务库。`core` 取消工作台入口，历史目录及原始安装仍可保留相关文件。
- 不执行压缩包中的安装脚本，不覆盖原应用和用户数据，不自动降级数据库。启动后健康检查、跨版本数据回滚、历史目录回收、信任密钥轮换和完整的断电恢复仍需发布阶段验收。已安排的版本解包可能延后启动工作台。

## 维护选择与旧布局回退

基线为 #127 的 `8ee32636`，直接上游为 #129 的 `1ef896a0`。以下测试使用 Windows x64、Node 26.13.0、临时签名密钥和隔离的当前用户目录。先重新构建 Web 与便携目录。首次使用已有 Web 构建时，批量保存的 4 个用例失败。重新构建后 41 个界面用例全部通过，便携目录内的 `dist/web/app.js` 与本次 Web 构建的 SHA-256 相同。

- **维护选择**。原来空列表会丢失组件选择，下一次刷新时按默认值选中仅托盘。现在按安装记录的修订和工作台类型保留选择。刷新介质不取消已选的 MCP 或 MinerU。当前组合缺包时仍显示原选择，禁止应用。补齐介质、主动改选或读到新安装记录后重新计算。
- **旧版回退**。原来只核对 `package.json` 的版本号。现在在维护锁内，按目标版本的实际组合复用解包入口检查。旧布局没有逐文件摘要，本次覆盖必需文件缺失、为空或类型不符，无法据此识别全部非空内容损坏。新布局继续核对已记录的完整性摘要。
- **复现**。按[安装预览说明](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/installer/README.md#reproducing-the-format-1-preview)构建含桌面的测试介质，运行其中的无头检查。另运行下列 Node 定向回归。

```text
node --import ./test/fixtures/host-test-env.mjs --test --test-concurrency=3 --test-timeout=180000 test/host-maintenance*.test.mjs test/shell-*.test.mjs test/host-tray-windows.test.mjs test/host-shell-*.test.mjs test/host-entry-race.test.mjs test/host-http-auth.test.mjs test/workbench-locale.test.mjs test/ui-style.test.mjs test/release-docs.test.mjs test/install-plan.test.mjs test/host-entry-binding.test.mjs
```

定向回归 81 项通过。其中两项覆盖基础目录和同版本独立目录，分开验证 `app.js` 缺失或空文件、重新打开更新通道和修复后重试。

### Windows 实包复验范围

- [Slint 无头测试](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/installer/src/main.rs)两项通过。一项覆盖纯桌面和带选装组件的桌面、空列表、缺少桌面或 MinerU、重排、用户主动改选和新修订。另一项用真实 `ivoraige-setup.exe --request` 安装桌面、MCP、MinerU，并从已装入口分别读取无介质和完整离线介质的列表。在 Slint 内存窗口中，两次均选中桌面、MCP 和 MinerU，应用从禁用变为可用，安装收据 SHA-256 不变。
- [旧布局实包测试](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/managed-install.mjs)从仅托盘加装 Web，连续两次通过已装桥接入口读到 Web，再切回同版本仅托盘。移走上一版 Web 的 `app.js` 后，回退命令以 1 退出并返回 `rollback-target-invalid`。状态、回退入口、`tray.hint` 和数据标记不变，未创建业务库。放回原文件后回退到 Web 成功。
- `node test/native/managed-update.mjs` 用临时签名的 Web 包与模拟传输激活独立宿主，读取首页和前端脚本，宿主占用时回退被推迟，释放后成功回退到具备真实入口的基础目录。

早期测试介质上完成了两次稳定启动器探针，分别在禁用、启用更新时运行。禁用时两条输出管道在 94 ms 读到 EOF，图标在 172 ms 响应，7.125 秒内只见启动器和托盘。启用时分别为 578 ms 和 750 ms，3.844 秒出现 Node。这是单次观察，整套启动测试其后中断。该介质早于本次 Web 重建，不将这些数字视为最终联验。独立桌面仍需复测窗口点击、托盘菜单和重建介质的实际冷启动。没有注销用户、跨账户安装、生产签名或发布。

## 原命令行布局的 Windows x64 复验

基于 #129 的 `b59c09a` 和 #127 的 `78f1c39` 在独立检出上合入本轮改动。以下样本来自开发工作树，使用 Node 26.13.0、固定 DSH 源码和 Visual Studio 2026。宿主要求私有目录。本机默认临时目录触发 `owner-permissions-unverified`（Win32 5），改用用户目录下新建的私有测试根，保留原有权限检查。安装与更新均使用临时 Ed25519 密钥，未改动真实更新渠道。

准备仓库依赖和固定 DSH 后，令 `TEMP`、`TMP` 指向私有测试根。按顺序执行以下命令，原生安装测试使用前一步构建出的便携应用目录和独立托盘。

```text
npm run build
node scripts/build-windows-host.mjs --tray
node scripts/build-windows-probe.mjs
npm run smoke:package
npm run build:distribution
node test/native/managed-install.mjs
node test/native/managed-update.mjs
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/host-maintenance*.test.mjs test/shell-*.test.mjs test/host-tray-windows.test.mjs test/host-shell-*.test.mjs test/host-entry-race.test.mjs test/host-http-auth.test.mjs test/workbench-locale.test.mjs test/ui-style.test.mjs test/release-docs.test.mjs
```

| 实测对象 | 观察到的结果 |
| --- | --- |
| npm 实包与独立 MinerU | Windows 核心 tarball 有原生模块，不内置 MinerU。单独打包后用安装器写入独立 profile，10 个文件与解出的包逐字节一致，含 `pdf_recovery.py`。列举、禁用、移除和核心离线重装通过。未运行真实 PDF 引擎 |
| 便携 ZIP | 样本 71,910,246 字节。解读 ZIP 目录确认同时有 `app/dist/host/win32-x64/ivoraige.node` 和 `app/plugins/mineru/pdf_recovery.py`，未内置托盘或桌面程序 |
| [离线安装](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/managed-install.mjs) | 移走 Web 包并删除在线清单。缺包选择失败，不留下目标程序目录。仅托盘安装成功，包含运行时和原生模块，无 Web、桌面壳或 MinerU。用安装的 Node 启动托盘 smoke。恢复介质后依次加装 Web、切回 core、回退至 Web。中文路径及用户文件保留，没有创建业务库。应用归档 core 23,106,336 字节、Web 24,595,731 字节，均不计独立 Node 和托盘。离线介质与限时在线清单分别验签 |
| [启动与回退](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/test/native/managed-update.mjs) | 用模拟 HTTPS 响应切换到签名 Web 构建，实际从新目录启动宿主，读取页面和前端脚本。运行期间拒绝回退，正常退出后恢复原指针。此测试从开发检出打包，体积不能与生产依赖样本直接比较 |
| 定向回归 | 71 项通过，无跳过。覆盖维护竞争、宿主代次、MCP、原生观察、配对、更新、语言与样式。公共目录并发误报单独跟踪，本轮未更改判定 |

上述命令行布局仅替换应用目录，托盘与 Node 固定。以下说明新版安装入口的独立验收。

## #127 入口回归（基线 b3676420）

本轮针对整栈验收的四个失败场景，在独立 Windows x64 目录重新构建安装器、原生托盘、菜单与启动探针、便携应用和临时签名介质。沿用同一桌面源码的发布构建。没有读写用户已有数据，也没有注销或修改登录项。复现步骤见[安装器说明](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/installer/README.md#reproducing-the-format-1-preview)，以下全部通过真实安装入口或原生进程执行。

- [回退保护](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/src/install-slots.mjs)在签名介质解包后，以文件相对路径和内容生成发行目录的 SHA-256 摘要。检查运行时、原生模块、CLI、桥接和托盘，以及所选 Web、桌面和 MinerU 文件。回退先检查原摘要及选项，再探测运行时，最后持有维护锁提交。缺少摘要的旧预览需用签名介质重新安装目标版本。摘要用于发现本地文件缺失或损坏，不能替代发行验签，也不能对抗可同时改写本机收据的主体。
- [更新提示](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/src/shell-updates.mjs)绑定活动安装修订。修改、回退和重装后丢弃过期排程并保留偏好。若本机更新缓存忙，收据仍反映已提交的版本，返回 `updateRefreshPending`。原生入口只接受当前修订的待装标志。旧命令行布局以视图标记恢复菜单，路径和更新权限仍由桥接层核对。
- [管道探针](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/fixtures/windows-setup-startup.cpp)给稳定启动器传入两条可继承管道。在托盘仍存活时，检查启动器退出 0 且两条管道都已关闭。只重定向子进程标准流的对照版本仍触发探针退出码 13。修复同时清除启动器自身标准管道的继承标志。
- [旧布局实测](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/managed-install.mjs)从 core 补装 Web 后用原生菜单驱动连续启动两次。两次都出现「打开工作台」，没有「安装 Web 工作台」。再切回 core 并回退到 Web，通过。没有生成业务库。
- [变体授权边界](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/shell-updates.test.mjs)限定在线选装范围。已有桌面时不能通过请求 Web 取消桌面，拒绝发生在清单请求和下载前。实际重装桌面组合后启动隔离宿主，交换配对凭据，使用 cookie 与 CSRF 请求 `POST /api/desktop-updates` 的 web 操作，返回 HTTP 400，复查仍为 desktop / idle。明确替换组合可用本地维护和签名介质。

[整包实测](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs)先装仅托盘，再排入 Web，随后用维护入口切换到桌面组合。失效排程返回 idle，提示中的待装位归零，偏好未改变。以下时间从创建启动进程起算，管道时间为探针确认启动器退出 0 且两条流均已结束的时间。

| 场景 | 图标可响应 | 两条管道均结束 | Windows 作业总进程 |
| --- | --- | --- | --- |
| 首装后禁用检查 | 156 ms | 93 ms | 2 |
| 仅开启提醒 | 156 ms | 94 ms | 4，3,156 ms 首次出现 Node |
| 修改后冷启动 1 | 140 ms | 94 ms | 2 |
| 修改后冷启动 2 | 141 ms | 78 ms | 2 |
| 手动恢复旧修订的待装提示 | 141 ms | 94 ms | 2 |
| 正常回退后禁用检查 | 141 ms | 78 ms | 2 |

两次修改后冷启动与旧提示对照各观察 6,969 ms，均跨过首次定时点和悬停刷新。无 Node、WebView 或业务库。移走上一版本托盘、再用非程序文件替换，回退两次都被拒绝，安装收据逐字节未变，保留 previous 和用户文件。当前安装的托盘仍能启动。恢复原文件后回退成功。

重新排入有效 Web 任务后，140 ms 可操作托盘，78 ms 确认管道关闭，43,422 ms 后完成探针采样。实际激活 Web 并回退。另运行 `node test/native/managed-update.mjs` 验证签名 Web、运行中宿主占用和回退。上述时间均为开发机单次测量。

定向回归在原 76 项命令上加入 `test/host-entry-binding.test.mjs` 和新增的变体测试，共 79 项通过，无跳过。完整安装流程使用临时用户目录和临时签名，未使用正式签名或真实跨账户环境。

## Slint 与 Windows 安装入口复验（fcb3c4f）

本轮在 Windows x64 开发机单独创建测试目录。用 Node 26.13.0、Rust 1.100.1、Slint 1.19.1 软件渲染及当前检出的发布构建，按[完整复现步骤](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/installer/README.md#reproducing-the-format-1-preview)运行。安装子进程只保留 System32 搜索路径，先断言找不到系统 Node。测试使用空的用户目录、注册表中的单独临时托盘偏好和临时签名密钥。系统本身已安装开发工具，本轮没有重装系统、注销登录或移除 WebView2。

- [整包验收](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs)以 `--ui-smoke` 实际打开并关闭 Slint 窗口，检查列表加载。后续操作通过同一可执行文件的 `--request` 调用共用控制器。未逐项点击图形控件。程序路径和数据路径含中文及空格。
- 初次选择仅托盘，不安装 Web、桌面或 MinerU。用装好的运行时启动真实宿主，确认只有文本与 Markdown 适配器且 MCP 入口关闭。模拟可验签但不能启动的 Node，原活动版本保持不变。随后从已安装的维护入口切换测试运行时 26.13.0 → 26.12.1，加装 Web、MCP 和 MinerU。对照原包逐字节核对 10 个文件及实际注册结果。不同 Node 补丁是测试夹具，应用均为 0.1.0。
- 回退后旧运行时与原功能选择恢复。额外文件阻止卸载。移出额外文件后从安装目录内卸载，等待退出助手清除旧程序目录。重新安装含真实桌面程序的版本，卸载后和重装后分别比对原 store.sqlite 字节，再启动宿主并卸载。未运行外部 PDF 引擎。安装目录之外的临时退出助手可能留到系统清理临时文件时。
- [范围测试](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-scope.mjs)将两个测试 profile 和模拟 Program Files 限定在本轮临时目录。验证取消、共享收据不写入具体用户路径、两个目录分别解析以及拒绝共享维护。实际只使用一个 Windows 账户。另测真实 Program Files 以外的机器目标被拒绝。
- 样本文件字节数为安装入口 12,591,616、Node 100,097,864、托盘 442,368、core 23,108,335、Web 24,601,715、桌面 27,615,510、MinerU 55,708。前三者为独立文件，后四者为压缩归档。入口大小未包括配置和私有维护工具。首次安装尝试用硬链接共享同一份运行时。归档重打包可能失去硬链接，以上不能当作最终下载量。
- 原命令行离线安装及受管更新脚本复验通过。npm 实包 166 文件，单独安装 MinerU、离线重装及清理通过。同期便携 ZIP 为 71,917,248 字节，目录中有 ivoraige.node 和 pdf_recovery.py，无安装器、桌面或托盘可执行文件。定向回归加入 `test/install-plan.test.mjs` 后共 76 项通过，无跳过。Linux 与 macOS 仅向纯计划函数传入逻辑依赖，验证选装和修复组合。

### 从登录命令到图标

[原生探针](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/fixtures/windows-setup-startup.cpp)从实际安装目录执行新登录快捷方式使用的 `ivoraige-setup.exe --launch`，无启动参数覆盖。选用当前用户临时偏好「仅托盘、不开后台」。进程以挂起状态加入私有 Windows Job Object 后恢复，统计全部后代和创建消息。以 Explorer 的 `Shell_NotifyIconGetRect` 成功且托盘能响应原生偏好查询为图标可用标准。5.3 秒后发送悬停刷新消息，检查业务库始终不存在。未写入真实登录项。

| 场景 | 图标可响应 | 同一作业内的进程与结果 |
| --- | --- | --- |
| 提醒和自动下载关闭 | 141 ms | 启动器 → 托盘，共 2 个进程。观测 6,985 ms，覆盖首个定时点和刷新，没有 Node 或 WebView |
| 只开启提醒 | 125 ms | 启动器 → 托盘 → Node，另有 conhost，共 4 个进程。Node 在 3,125 ms 出现。使用保留的 .invalid 域，已确认记录本次检查失败，不代表成功访问线上源 |
| 两项关闭，另有用户明确安排的离线 Web 包 | 156 ms | 启动器、托盘、更新助手和候选运行时两个 Node、两个 conhost，共 6 个进程。图标可用后后台解包、验签及探测，37,671 ms 观测结束。确认切换成功并回退到原组合 |

单次样本不代表性能承诺。早期试验发现命令行入口循环等待及 Windows 路径分隔符导致托盘提前退出。修复后从新目录重复安装和测量。没有等待一小时，后续小时定时器走相同处理函数。

### 仍待发行验收

需要有授权的隔离环境验证真实 Program Files 权限、UAC 取消、多账户同时运行、实际登录及无预装环境。共享安装后的变更当前拒绝执行，尚无跨会话维护或自动提权。真实签名发布源、在线首装及失败续传、跨应用版本升级、维护入口自身更新、独立 MCP 包、工作台界面组合、不可逆迁移恢复、旧版本自动回收和 macOS/Linux 安装程序仍待完成。未发布或配置真实更新渠道。

## 拆分前的原型记录


- Windows 重新编译 Win32 托盘和[菜单驱动](../../../../test/native/tray-driver.cpp)。系统返回 144 DPI（150%），窗口 DPI 上下文为 Per-Monitor V2。只有 WebUI 时，实际弹出菜单的启动组为「打开 Web 工作台」「仅显示托盘」和独立的「登录时自动启动」。没有同时列出互相覆盖的工作台开关。未做多屏移动和视觉清晰度主观验收。
- [受管更新测试](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/shell-updates.test.mjs)使用临时密钥、签名清单和模拟 HTTPS 响应，覆盖手动确认、自动安装、提醒与下载独立、重复请求、同版本补装 Web、占用推迟、坏签名、过期、损坏缓存、降级和越界路径。配对接口测试确认匿名请求、缺少 CSRF、任意来源及强制激活均被拒绝。更新、配对、启动器、托盘桥接共 31 项通过，共享 UI 38 项通过。
- [实际应用包测试](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/test/native/managed-update.mjs)从当前构建生成并签名 Web 包，在隔离目录中模拟下载与冷启动，先以占用条件验证推迟，再确认切换。由新目录加载启动器、启动独立宿主，HTTP 首页可读且前端资源包含更新入口。运行命令为 `node test/native/managed-update.mjs`。传输层由测试响应替代，未接公开服务。
- macOS/Linux 原生入口、真实签名发布源、Windows 系统通知送达、实际桌面更新包、系统登录项与跨屏缩放均未验收。Windows 的完整翻译关窗记录对应上一个提交。
