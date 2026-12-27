# Windows x64 安装、使用与维护联验

[成品验收](../validation/desktop.md#windows-product) · [工作包](../work-packages.md#状态与证据) · [安装指南](../../0.1.0/installation-guide.md)

[原离线安装故障](windows-setup-journey.md)的复测从资源管理器双击 EXE 开始。首装、托盘找回、运行中调整组件、系统卸载和保留数据重装共用一台 Windows 11 Sandbox。安装矩阵按范围和包型分配独立沙盒，入口切换另在当前用户离线环境中验证。此页记录测试构建能证明的结果，首发仍暂停。

## 复测文件

2026-12-27 从 [3a4f358](https://github.com/KongouAirlines/ivoraige/tree/3a4f358f693949f830a6eea871bf9913e691da90) 依次构建桌面、基础设置和安装包。用[双版本工具](../../../../test/native/windows-update-channel.mjs)生成一次性测试签名和回环地址，复测步骤见[更新记录](windows-update-channel.md#按实际入口复验)。0.1.1 仅供演练，业务源码不变。两个版本的桌面文件均为 9,133,568 字节，SHA-256 为 `5adac782189e706efafdfccd38fbb43c2f8d3719ab8f15b679f81285216eb73c`。重新构建的测试签名会不同。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige-0.1.0-windows-x64-online.exe` | 11,903,624 | `85ecfe51bd0c18818e1d3d50cddbee94327f0b70fb9fa7555087235e67c2da1d` |
| `ivoraige-0.1.0-windows-x64-offline.exe` | 365,841,232 | `8db386cf787f1565b1300b2a4ec106ec9ae70d5411fcd6ff56e8b6ef7aa36d6e` |
| `ivoraige-0.1.0-windows-x64-channel.tar` | 61,200,384 | `1042435ce674bf262d425985edab5435ecc6df0a9ae1f5eb6b14245f033e6921` |
| `ivoraige-0.1.1-windows-x64-online.exe` | 11,903,722 | `dc2bf516d744d3235e8a96d81acdc7f70c7923b0f4b772ae15fd51c0b6c58476` |
| `ivoraige-0.1.1-windows-x64-offline.exe` | 365,841,160 | `027a7dc271e0ef87a723133f2a21ab0eef4efe8d9ac5c7ee4b8087c3dbd85e4c` |
| `ivoraige-0.1.1-windows-x64-channel.tar` | 61,199,872 | `999bfe63da136774a2467201090ff9508eabd62603551d25794d71abe1dbb61d` |
| `ivoraige-0.1.0-win32-x64.zip` | 51,671,214 | `3c897ceec9b1a8f0ed42499f1c64a5f245f58cf71c588b153e1f8db9c25e58a3` |
| `ivoraige-0.1.0.tgz` | 2,945,916 | `ea4cc1b39b484bce4510dd188c631b93c2dd1cbb83d21bcb02f39698b4453d1f` |

在线 EXE 为 11.35 MiB，含微软引导程序。默认离线 EXE 为 348.89 MiB，其中 WebView2 离线安装文件为 295,200,992 字节（281.53 MiB）。五份程序组件逐包列出文件，只有运行时包含 `runtime/node.exe`（100,523,336 字节）。本轮机器已有 WebView2，安装桌面未重新安装运行时。

## 从首次双击到重装

1. 空白资料目录，断网，Windows 11 26100，144 DPI。用[首装探针](../../../../test/native/windows-setup-first.ps1)的 `-Explorer -Language zh -Screenshots` 操作中文向导。默认装当前用户的桌面和托盘，Web 未选，显示 171.9 MiB 和零下载。开始菜单默认选中，桌面快捷方式、PATH 和登录启动默认关闭。保留默认选项后，向导退出前未启动工作台。
2. 点击「完成」后桌面出现，WebView2 已存在。跳过设置，确认能新建项目。关闭窗口后原托盘仍在，点击真实托盘菜单可再打开已配对的页面。换下载目录再次双击同一 EXE，向导识别当前用户的 0.1.0。移除桌面后只有图标，未启动设置窗、桌面或 Node。再双击加回桌面，可重开工作台。
3. 通过托盘完整退出，用安装目录里的 `ivoraige-cli.exe plugins install babeldoc --file` 选择[同一份离线插件包](windows-plugin-delivery.md#复测所需的文件)。安装完成后，`plugins list` 报告已就绪。复用[样本生成与导出步骤](../../../../test/native/windows-plugin-delivery.mjs)，省略自定义资料库参数，导入单页 PDF、录入并接受“样本保持稳定。”、导出 PDF 并记录快照。随后用开始菜单快捷方式打开工作台。
4. 打开 Windows 设置的「安装的应用」，找到「ivoraige (仅当前用户)」0.1.0，核对系统登记的卸载程序指向安装目录。选择卸载时桌面、托盘、Node 都在运行。确认后正常退出，程序目录、安装登记、卸载登记和开始菜单入口均已清除。首次安装未选桌面快捷方式。
5. 直接运行同一离线 EXE，改用英文向导并勾选桌面快捷方式。沙盒内的首装探针将资料目录前置条件从必须为空改为必须保留。回退选择仅 CLI 后显示 147.4 MiB，恢复推荐组合后两个快捷方式均指向安装入口，可开窗和从托盘找回。插件已就绪，取回的源文件与原件逐字节相同。首次导出 161,444 字节，按旧快照重导 161,443 字节。`pdftotext -enc UTF-8` 的输出一致，`pdftoppm -r 144` 渲染的一页均为 1224 × 1584，PPM 文件 SHA-256 同为 `41c04e397faa7800085ec55aa817f785358093e1b011f5aea14fb86c3bf4a335`。

## 插件缺失与跨入口导出

[7dae604 的离线包](https://github.com/KongouAirlines/ivoraige/tree/7dae6045eb37cc440e7455f0dd36abe93050450c)出现过一种误报。移除插件后，向已运行的后台请求导出旧快照，CLI 把插件移除后的格式当成未知格式，只返回 `Host control request failed` 和退出码 2。在上表的 0.1.0 安装文件上复验如下。

1. 从工作台停用 BabelDOC，完整退出、重开。在没有可用 PDF 引擎时，用 `ivoraige-cli.exe import observatory.md --source-lang en --format md` 导入仅有一行 `The observatory opens at dusk.` 的文档，通过 `createProject`、`addProjectDocument` 加入项目。
2. 移除插件，完整退出、重开。保持工作台运行，执行 `ivoraige-cli.exe --json export DOC --format pdf --out missing.pdf --target-lang zh --snapshot SNAPSHOT`。`DOC` 和 `SNAPSHOT` 取自卸载前的 PDF 导出。现在退出 3，不产生文件。CLI 提示启用或重装匹配的插件，重启后重试。宿主只传递 `COMPONENT_MISSING` 和 `output-adapter-missing` 原因，未传送本地路径。[输出选择](../../../../src/outputs.mjs)只用当初可用的格式识别缺件，未用它选择替代插件。未知格式仍为参数错误。
3. 在「插件 → BabelDOC」的系统文件对话框选原 TAR，安装后从托盘退出，重开确认已就绪。原 PDF 快照恢复导出。第三份译稿为 161,444 字节，逐字核对和整页渲染结果均同上，原件仍完整。
4. 通过修改安装加入 Web，从 `ivoraige.exe --web` 进入同一项目，目标语言选简体中文，保存「天文台于黄昏开放。」。从「审校第 1 段」接受译文，关闭浏览器。在桌面工作台中进入同一文档，看到已接受。分别选择 Markdown 和 JSON，导出并下载。核对 Markdown 正文、JSON 的 `decision.status=accepted` 和译文。两次导出各产生一份快照，任务都成功且 `stats.llmCalls=0`。全程未配置真实模型。

## 安装范围和下载量

使用[同一个探针](../../../../test/native/windows-setup-online.ps1)，按[维护手册](../../../../installer/README.md)选择 EXE、`-Machine` 和 `-Offline`。当前用户、全机分别测试 8 种组合，每种都安装在线包和离线包各一次。共 32 次安装与卸载，逐项核对登记、实际文件和退出码，确认安装时没有创建用户资料目录。16 次离线安装的回环更新站均无请求。下载故障只在当前用户在线包模拟。

| 入口（均含 CLI） | 在线安装 GET 正文总字节 |
| --- | ---: |
| 仅 CLI | 50,389,282 |
| Web | 51,515,837 |
| 桌面，含或不含 Web | 54,618,555 |
| 托盘 | 56,963,603 |
| Web 和托盘 | 58,090,158 |
| 桌面和托盘，含或不含 Web | 61,192,876 |

含清单，不含安装器本身。两个安装范围请求相同。给纯 CLI 加 Web 只取清单和页面，共 1,773,752 字节。移除 Web 无请求。在 `app/LICENSE` 中写入等长错误内容后，维护重新获取运行时和命令行组件并恢复原摘要。删除 `ivoraige-cli.exe` 后修复可用。

运行时返回 404 和清单签名错误均退出 7，未登记安装。坏签名场景仍下载了 50,389,282 字节。[构建脚本](../../../../scripts/build-windows-installer.mjs)在向导内固定组件名和来源，向导收齐所选文件后由[安装引擎](../../../../installer/src/components.rs)先验签再解包。拒绝安装并不能节省本次传输。

### 装好后实际使用

在同一份当前用户安装上用原离线 EXE 修改组件，依次切到纯 CLI、托盘、桌面、Web、Web 加托盘、桌面加 Web、桌面加托盘、三者全选。每次执行 `ivoraige-cli.exe --json documents`，能读库，命令结束后没有本实例常驻进程。再用 `ivoraige.exe` 打开所选入口。

- 仅托盘的首次引导能打开基础设置，关闭后只有托盘，无 Node 或桌面进程。选择 Web 和托盘时，关掉浏览器后用托盘菜单重新打开，页面仍能新建项目。
- 选了桌面时先打开桌面，不额外开浏览器。再用 `--web` 打开已选的 Web，两边都能进入新建项目，只有一个 Node 后台。无托盘时能正常关窗并执行 `host exit --wait`。有托盘则经菜单退出。每轮结束后检查安装目录内的后台、托盘、基础设置与桌面进程，均已退出。

[单独复制的生命周期测试目录](../../../../test/native/windows-installed-lifecycle.ps1)另外覆盖组件损坏与托盘丢失。缺文件时菜单指向修复，补齐后原托盘能打开工作台。窗口隐藏时终止本实例托盘，工作台回到任务栏。再次打开设置、取消放弃更改时，草稿都还在。

## 维护与版本切换

[静默安装](../../../../test/native/windows-setup-silent.ps1)使用 `-MachineDesktop`。全机选 Web 和桌面，个人选托盘。两种范围均核对程序、系统登记、快捷方式、PATH 和卸载。非空目录被拒绝，原文件不变。个人安装的修复保留原选项，模拟系统登记前和登记中的中断后可恢复。

[可见维护](../../../../test/native/windows-setup-maintenance-ui.ps1)从开始菜单打开桌面，核对托盘管理入口。修改沿用原选项，移除托盘后再修复。两次均关闭空闲程序，到完成页退出后才重新打开桌面。首次等待设置按钮 10 秒超时，随后在同一窗口看到了「连接与运行」。将探针的等待上限对齐工作台的 25 秒，仅从 `Test-Draft` 继续。输入 `12345` 不保存，修复返回 7 并提示仍在使用，卸载也被拒绝。窗口、编辑值和安装修订不变。

[双版本手动更新](../../../../test/native/windows-setup-update.ps1)从 0.1.0 的 Web 安装开始。已移除的托盘未随更新恢复。损坏页面包被拒绝，重取后离线切到 0.1.1。旧程序文件损坏时拒绝回退，当前版本不变。恢复文件后回到 0.1.0，启动器与维护程序保留 0.1.1。重新运行原版离线 EXE 可修复，随后用新版离线 EXE 再次升级、卸载，额外放入的无关文件保留。

登录启动、第二会话占用及从开始菜单自动更新分别沿用[首装](windows-setup-wizard.md)、[维护](windows-maintenance.md)和[更新](windows-update-channel.md)中的专项记录，构建摘要见各页。

### 首装中断后继续

在较早的测试构建（离线 EXE 的 SHA-256 为 `ea421a19317c015ee20d219b88362095c6ca338571bafcbf40994d852af98374`）选择 Web、托盘、两个快捷方式和 PATH。安装记录已写入，系统安装与卸载登记尚未出现时，仅终止本次安装向导。在沙盒内模拟文件只搬入一部分，再在目标处放入同名无关文件。重开返回 7，保留无关文件。移开冲突文件后，再次运行原 EXE 按原安装身份接续，入口选择、两个快捷方式与 PATH 正确，待办标记消失，CLI 和卸载正常。该批仅用于验证[文件搬入恢复](../../../../installer/src/maintenance/files.rs)，未选桌面。

## 启动回执

### 脚本不必等常驻应用退出

在[前一构建](https://github.com/KongouAirlines/ivoraige/commit/7b089272a628238088dd99194113ada0211a036f)，以重定向两路输出的方式运行 `ivoraige.exe`。启动器成功退出后，`--tray-only` 和 `--settings` 冷启仍占用两路管道，关闭设置无效，退出托盘才结束。未安装托盘时，桌面窗口关闭 3 秒后两路仍未结束，退出宿主才释放。

在同一沙盒的程序副本中更换[图形启动器](../../../../installer/src/launch.rs)，在分派前取消原标准句柄的继承标志。托盘驻留、基础设置打开时两路均能结束。仅桌面时，启动器返回后首次采样（57 ms）两路均已结束，窗口和宿主仍在。保留[驻留时检查管道](../../../../test/native/windows-installed-lifecycle.ps1)和[短命令双向字节、退出码及 MCP 配置](../../../../test/native/windows-installed-entries.mjs)，它们能发现不同的故障。

### 基础设置必须有真实窗口

[6366cd2](https://github.com/KongouAirlines/ivoraige/tree/6366cd2b80de15047c02659703b0a6fe5e14ab5e) 的托盘初次打开基础设置时，进程最早的 `MainWindowHandle` 指向无标题的 `Winit Thread Event Target`。它可见、没有所属窗口，实测为 22 × 22 像素，带工具窗和不可激活样式。稍后才有 832 × 941 的「ivoraige · 基础设置」。探针曾误关前者，破坏事件处理，导致真窗隐藏后进程仍在。只关闭真窗时 106 ms 退出。

[旧托盘](https://github.com/KongouAirlines/ivoraige/blob/6366cd2b80de15047c02659703b0a6fe5e14ab5e/tray/main.cpp)也可能过早确认设置已打开。复用[原超时用例](../../../../test/native/windows-installed-lifecycle.ps1)，让替身进程保留响应，仅创建带上述样式的无标题窗口。旧版在 919 ms 返回 0。新版在 6,117 ms 返回 1，打开真实设置窗成功。[托盘](../../../../tray/main.cpp)排除工具和不可激活窗口，保留最小化后恢复。[测试](../../../../test/native/setup-journey-windows.cs)按进程、标题和样式定位后再发送关闭请求。

## 可重复的检查

- Windows x64、Node 26.15.1。6366cd2 的 JS 与托盘回归采用四路并发，1,434 项通过、14 项跳过、0 项失败，351 秒。跳过项包括 POSIX 权限、大小写与链接能力、管理员令牌、可选 OCR 及原生环境。3a4f358 修改托盘窗口识别后复跑相关测试，40 项通过，另有 `npm run check:ui` 36 项通过。
- [图形启动修复](https://github.com/KongouAirlines/ivoraige/commit/7dae6045eb37cc440e7455f0dd36abe93050450c)后，Rust 库与维护程序分别通过 14、19 项，控制台双向流和 MCP 命令行通过。默认跳过的真实归档用例用 6366cd2 的组件单独生成测试签名并运行，成功解包 3,233 个文件。
- 使用 `scripts/verify-candidate.mjs` 检查便携 ZIP 与本地 npm 包。将 npm 包离线装入独立消费项目。在 npm、已安装和便携三个入口运行 `help`、`serve`、`host observe`、`host exit --wait`，逐一对照 8 页随包帮助和 40 条本地链接。

## 回归取舍与发布边界

- 退役预览窗口、旧 ZIP 安装控制器和相应的无头回归。去掉改写夹具源码的子进程与外部样本的特殊 Git 配置排列。保留真实文件、重定向流、跨会话占用、草稿与用户数据保护。详见[维护取舍](../maintenance-review.md#tests)。
- [桌面和基础设置告知](../../../../scripts/windows-notices.mjs)各按实际依赖产生，另有安装器、Inno、Node 和 pnpm 材料。桌面内含静态 WebView2 Loader，见[版本、来源与条款](../../../../THIRD_PARTY.md)。仍需逐项核对 pnpm 内嵌代码的告知、对应源码与重建材料。PDF 插件单独审计 [BabelDOC 和 PyMuPDF 实际带入的不同 MuPDF 版本](windows-pdf-component.md)及[模型和字体](../pdf-distribution-closure.md)。
- 沙盒账户具备全机安装能力，令牌不分拆。程序与桌面 Shell 的用户和登录会话一致。标准账户跨凭据提权、拒绝 UAC、真实第二用户会话、重启登录、带互联网来源标记的下载、缺少 WebView2 时的真实授权及安装、公共 HTTPS 和正式签名文件未在此轮验证。此处的版本切换不能证明跨真实业务版本的数据迁移。
