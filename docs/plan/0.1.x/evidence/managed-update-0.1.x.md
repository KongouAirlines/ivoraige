# 受管工作台更新与 Windows 托盘验收（0.1.x）

[设计范围](../desktop-lifecycle.md) · [运行说明](../host-control-guide.md#windows-独立托盘预览) · [构建与签名](../../../../tray/README.md#managed-application-updates) · [首次关窗实测](tray-lifecycle-0.1.x.md)

## 可用范围

以安装目录内的 `desktop-channel.json` 为信任起点。安装方提供 HTTPS 清单地址和 Ed25519 公钥。普通源码检出没有这个文件，不显示更新菜单，也不联网检查版本。发布、托管、密钥保管及系统安装器另行安排。本次没有发布版本。

[更新器](../../../../src/shell-updates.mjs)处理三种独立交付的应用目录。core 包含内核、CLI、原生宿主模块和入口脚本，web 带 Web 工作台，desktop 同时带桌面外壳和 Web 资源。安装工作台会取得对应的完整匹配目录。日常更新只选当前组合。稳定入口包含 Node、托盘、桥接与信任配置，不由应用包自行替换。直接执行源码 CLI 或 `npm start` 仍使用所在检出。

| 用户操作 | 结果 |
| --- | --- |
| 及时提醒 | 默认开启。更新可用时在托盘上部和已打开工作台的侧栏提示。Windows 额外通知默认关闭 |
| 自动下载 | 默认关闭。开启后即使不提醒也可下载。两项均关闭时只手动检查 |
| 自动安装 | 默认关闭。开启后仅在下一次完整图形冷启动尝试切换。手动模式下下载后一直等待明确的安装操作 |
| 安排安装 | 只安排当前包在下一次安全启动生效。不会主动退出工作台、终止其他客户端或停止任务 |
| 安装工作台 | 仅无工作台且配置更新源时显示。选 Web 或桌面后下载并安排切换，保留正在运行的后台 |

托盘启动后和每小时用短时助手判断是否需要联网。自动检查间隔为六小时，手动检查不受间隔限制。工作台只读取本机更新状态。Windows 使用系统通知区域提示，系统可能抑制。发布渠道、偏好和安装目录不通过浏览器写入任意地址或路径。

## 可信范围和失败处理

- 按安装路径、当前用户和规范化数据目录隔离更新状态。用户私有目录与业务数据分开。SQLite 写事务防止托盘和工作台重复下载。检查和下载通过后台助手或已配对宿主完成，不增加常驻 UI 进程。
- 请求仅允许受信配置中的 HTTPS 地址。清单最大 64 KiB，拒绝重定向。先验签，再检查产品、格式、平台、架构、过期时间和稳定版版本号。下载限制为 512 MiB，校验签名覆盖的字节数和 SHA-256。安装时重新验签、校验缓存内容，检查归档路径、链接、条目数量、展开大小和入口文件。
- 只有完整图形冷启动会应用已安排的更新。重复启动或检测到桌面窗口时只读当前选择。首次安装、激活和本地回退调用 [#134 的维护接口](../../../../src/host-maintenance.mjs)。先绑定数据域，解包时不占用业务库，实际改名和提交版本指针前重新核对并持有写锁。遇到占用或域身份变化时保留原选择。未确认释放时不重复提交。
- 受管安装的 `ivoraige.cmd status` 可脱离工作台查看状态。`web MEDIA`、`desktop MEDIA` 和 `core MEDIA` 从本地签名介质暂存相应组合。确认数据兼容并退出应用后，用本地 `rollback` 恢复上一程序目录并关闭下次启动自动安装。该命令不恢复业务库。`core` 取消工作台入口，历史目录及原始安装仍可保留相关文件。
- 不执行压缩包中的安装脚本，不覆盖原应用和用户数据，不自动降级数据库。启动后健康检查、跨版本数据回滚、历史目录回收、信任密钥轮换和完整的断电恢复仍需发布阶段验收。首次安装解包可能延长冷启动。

## Windows x64 复验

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
| [离线安装](../../../../test/native/managed-install.mjs) | 移走 Web 包并删除在线清单。缺包选择失败，不留下目标程序目录。仅托盘安装成功，包含运行时和原生模块，无 Web、桌面壳或 MinerU。用安装的 Node 启动托盘 smoke。恢复介质后依次加装 Web、切回 core、回退至 Web。中文路径及用户文件保留，没有创建业务库。应用归档 core 23,106,336 字节、Web 24,595,731 字节，均不计独立 Node 和托盘。离线介质与限时在线清单分别验签 |
| [启动与回退](../../../../test/native/managed-update.mjs) | 用模拟 HTTPS 响应切换到签名 Web 构建，实际从新目录启动宿主，读取页面和前端脚本。运行期间拒绝回退，正常退出后恢复原指针。此测试从开发检出打包，体积不能与生产依赖样本直接比较 |
| 定向回归 | 71 项通过，无跳过。覆盖维护竞争、宿主代次、MCP、原生观察、配对、更新、语言与样式。公共目录并发误报单独跟踪，本轮未更改判定 |

### 仍待发行验收

当前是 Windows 命令行预览。开发机已验证当前用户路径和所有用户非法目标拒绝。真实 Program Files 授权、多账户并发和共享版本切换、干净系统断网、Slint 界面、独立 MCP 裁剪、桌面安装包、在线首次安装、修复与完整卸载、实际更新源、代码签名以及 macOS/Linux 安装维护尚未验收。现阶段的更新状态仍按账户和数据域隔离。托盘和运行时自身升级、不可逆迁移恢复与历史版本清理仍待实现。不得据此发布或认定三端通过。

## 拆分前的原型记录


- Windows 重新编译 Win32 托盘和[菜单驱动](../../../../test/native/tray-driver.cpp)。系统返回 144 DPI（150%），窗口 DPI 上下文为 Per-Monitor V2。只有 WebUI 时，实际弹出菜单的启动组为「打开 Web 工作台」「仅显示托盘」和独立的「登录时自动启动」。没有同时列出互相覆盖的工作台开关。未做多屏移动和视觉清晰度主观验收。
- [受管更新测试](../../../../test/shell-updates.test.mjs)使用临时密钥、签名清单和模拟 HTTPS 响应，覆盖手动确认、自动安装、提醒与下载独立、重复请求、同版本补装 Web、占用推迟、坏签名、过期、损坏缓存、降级和越界路径。配对接口测试确认匿名请求、缺少 CSRF、任意来源及强制激活均被拒绝。更新、配对、启动器、托盘桥接共 31 项通过，共享 UI 38 项通过。
- [实际应用包测试](../../../../test/native/managed-update.mjs)从当前构建生成并签名 Web 包，在隔离目录中模拟下载与冷启动，先以占用条件验证推迟，再确认切换。由新目录加载启动器、启动独立宿主，HTTP 首页可读且前端资源包含更新入口。运行命令为 `node test/native/managed-update.mjs`。传输层由测试响应替代，未接公开服务。
- macOS/Linux 原生入口、真实签名发布源、Windows 系统通知送达、实际桌面更新包、系统登录项与跨屏缩放均未验收。Windows 的完整翻译关窗记录对应上一个提交。
