# 从 Windows 首发到 0.1.x 结构改造

[候选范围](releases.md) · [当前进展与依赖](work-packages.md) · [首发验收](validation/desktop.md#windows-product) · [文档、测试与 CI 清理](maintenance-review.md)

这份顺序从一个具体的故障开始。Windows x64 候选的无头安装测试通过，实际在干净 Sandbox 双击离线包后，用户选了桌面却仍被托盘要求安装桌面，无法打开，再次安装也没有可操作的恢复提示。现场只留下准备阶段记录。包里有桌面 EXE 和三份页面资源，尚不能确认最终安装目录的内容、运行环境或那次失败的唯一触发点。

目标是让一个人从下载、安装、首次工作到更换组件、更新、卸载重装，始终可以找到自己的程序和成果。先打通这条路径，再沿真实使用边界改造内部模块。按表格从上往下推进。首列编号用于跨页引用，调整先后时沿用原号。GitHub PR 号另行分配，实际进度和未测部分仍归各工作包。

## 先查清三个问题

| 基线（`08dcf20`） | 影响 | 最先验证 |
| --- | --- | --- |
| [正式包测试](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/test/native/setup-kit.mjs)要求无头模式。[工作台测试](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/test/native/welcome-windows.mjs)可检查真实页面，但独立启动开发产物。[范围测试](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/test/native/setup-scope.mjs)在模拟目录预期拒绝共享修改 | 三类结果都没有证明最终文件经过外壳和 Windows 权限后能工作 | 从资源管理器启动同一成品，保留完成页、首次打开、托盘二次打开、维护与系统卸载的连续证据 |
| 在线、离线、便携 ZIP 分别约 44.79、104.98、46.37 MiB。离线包的 `tools/node.exe` 与 `media/node.exe` 摘要相同，每份压缩约 37.13 MiB。归档比对中 Core 与 Web 的非空文件在 Desktop 内都能找到同路径同内容的副本 | [安装构建](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/scripts/build-setup.mjs)从便携暂存区取应用，[Pages](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/scripts/stage-pages.mjs)又依赖离线 ZIP，改扩展名或再套自解压层无法解决重复下载和更新来源 | 比对构建输入、EXE 内容、实际网络字节和安装占用。WebView2 单列，区分不可避免的离线依赖和重复载荷 |
| [安装记录](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/src/install-slots.mjs)、[托盘](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/tray/main.cpp)、[桥接](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/tray/bridge.mjs)、[CLI](https://github.com/KongouAirlines/ivoraige/blob/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5/src/cli.mjs)各自判断组件。共享安装维护被拒绝，空目录也可能被拒绝 | 页面文件存在无法证明浏览器入口已选，进程创建也无法证明窗口可用 | 同一实例上从纯 CLI 加桌面、再加托盘、移除桌面、加 Web。逐步比较维护页、入口、实际进程和已启动的旧实例 |

## 首发前逐个 PR

10 之后先清理 CI（16）、测试（15）和文档（14），再接插件使用（11）和成品联验（12）。每项带上对应回归、失败恢复与受影响的使用说明，下一项接已验证的版本。内部样包和预览分支可以做联验，所有用户入口一起通过后才替换对外下载。出现关键失败先修复该路径，其余结构调整留在后段。

| 编号与工作包 | 一个 PR 的边界 | 结束时能验证什么 |
| --- | --- | --- |
| 00 规划 | 统一候选范围、产品默认值、实施顺序和验收；登记旧资产去向 | 能区分历史试验、当前可用范围与目标，保留既有编号和证据 |
| 01 D05、D04 复现 | 用隔离的交互式 Windows 桌面给现有候选建立最短复现。复用 `test/native`、`scripts/run-sandbox-acceptance.mjs` 对应入口及窗口探针。记录安装路径、所选组合、宿主代次、窗口结果和退出原因，脱敏 | 能区分未选、缺件、WebView2 缺失、旧实例、配对失败和窗口未出现。即使未能复现原故障，也能通过故障注入证明测试会报错 |
| 02 P08、Q04 发包可行性 | [PDF 闭包清单](pdf-distribution-closure.md)和 Windows 本地样包保留为后续依据。首发核对安装版、便携 ZIP、npm 包及在线频道实际包含的文件 | 基础包不含独立 PDF 插件、引擎或模型。按需目录和独立下载另按 19 验收。开发样包的结果不代表可以分发 |
| 03 D05 安装技术选择 | [同一组样例](installation.md#implementation-choice)比较 Inno Setup、NSIS、WiX/Burn 和现有原型。保留最小可复现证据、选型依据与一个实现方向 | 真实安装两种范围、修改、失败恢复、普通用户启动、卸载，能解释系统登记及文件修改权。取舍不依赖 UI 截图 |
| 04 D05、P05 发行输入 | 将 `build-managed-update.mjs`、`build-setup.mjs`、`host-artifacts.mjs` 和 `install-plan.mjs` 改用共同的版本化文件清单。运行时、CLI、共享页面、桌面壳、托盘、WebView2 安装程序按需组合，移除专用 MinerU 选项。同步替换整包和选装断言，保留现有便携和 npm 入口测试 | 八种组合计算正确。在线引导无需 Node，默认离线包含 WebView2 安装程序，每份共享载荷只计一次。缺文件、错误版本和损坏下载不会提交 |
| 05 D05、D01 安装身份与入口 | 区分 Windows 登记、安装选择和实际运行状态。稳定图形入口及控制台入口复用 `installer/src/active.rs` 与 `ivoraige-cli.rs` 可用部分。CLI、Web、MCP 和桌面不经安装器或强制托盘中转 | 自定义路径可发现，路径空格和中文、管道、退出码、MCP 客户端配置跨版本有效。移除托盘仍可独立打开桌面或 Web，关闭的入口不会由共享文件重新启用 |
| 06 D01、D03、D05 运行协调 | `tray/main.cpp`、`tray/bridge.mjs`、`desktop/src` 和宿主共用状态与结果；已有实例重读已提交状态。补窗口就绪、失败、激活、草稿和退出反馈。迁出依赖旧安装器的基础设置。托盘只在需要时唤起业务进程 | 复现用例可定位原因。桌面已装但损坏可修复，重复点击激活同一窗口。仅图标模式无桌面、WebView 或常驻 Node，托盘不可用时窗口能找回 |
| 07 D05 首装与系统集成 | 实现[向导](installation.md#用户怎样安装)、单文件在线与离线 EXE、两种权限、安装位置、快捷方式、按用户登记的登录项、PATH、已安装应用登记和对应的基本卸载，保留用户数据 | 两种范围都能完成安装、启动和移除。断网、取消授权和缺依赖不留假登记。点击完成后用原用户打开所选入口 |
| 08 D05、D01 修改与恢复 | 同一程序安装由一个维护流程修改。接入再次运行、修改、修复、清理、全机占用与恢复，替换一律拒绝全机维护的断言。先只读检查任务和未保存编辑，禁用 `drain` 作为探针。确定退出后再用 `exitAndObserve` 确认退出和写锁释放。由[维护程序](../../../installer/src/maintenance/mod.rs)接管安装切换和回退 | 空目录可用，重开能维护。安装锁与各数据域的任务保护各管其事；取消、掉电模拟、文件占用和跨账户拒绝不会丢失旧版或用户成果 |
| 09 D05、Q04 更新链 | `windows-updates.mjs`、`setup-archives.mjs`、`build-release.mjs`、`verify-setup-kit.mjs`、Pages 暂存、验证、续期脚本与 [Pages 工作流](../../../.github/workflows/publish-update-pages.yml)同步切换。以同一签名组件来源生成离线包和更新站，停止解旧 ZIP 和按文件名猜组件，同步迁移发行及 Pages 断言 | 隔离站用两个真实构建验证手动、自动偏好及离线升级、过期与回退。更新入口和维护程序自身可替换。线上续期不改变离线包，用户移除的组件不回流 |
| 10 P05 插件交付 | 区分程序文件和用户 Profile，沿用现有锁、暂存、验证及恢复。Windows 版随附离线插件工具 | 无全局 pnpm 也能安装兼容的本地包。旧绑定精确匹配才恢复，停用或移除不删历史 |
| 16 Q04、D04 CI 精简 | [按变更选择平台和专项](maintenance-review.md#ci)。合并重复构建，移除过期触发条件与常规预览上传 | 回放实际差异。改名检查两端，未知差异和发布验证全跑，支持手动全量 |
| 15 D04、Q04 测试精简 | [按现行风险整理测试](maintenance-review.md#tests)。删除退役结构、无实际入口的假设和实现细节断言，合并昂贵样本 | 有用户风险的原故障仍能检出。保留数据、权限、恢复和实际使用路径，给出精简前后测量 |
| 14 Q04 文档归并 | [按当前读者整理](maintenance-review.md#docs)安装、维护、插件和开发说明，移除过时操作及重复排期 | 对照源码、npm、便携和安装版核对实际命令与离线帮助。保留历史证据、稳定 ID 和有效引用 |
| 11 U02、P05 插件使用 | 插件页和 CLI 可导入兼容的本地 BabelDOC TAR，显示准备、重启生效、失败重试和移除状态。保留受支持的本地来源插件路径 | 未配下载源时不承诺官方下载。未安装插件时文本工作流可用。用独立测试包检查重启后生效、CLI 状态及停用恢复，保留中英文提示 |
| 12 Q04、D05、U02 成品联验 | 统一双语指南、发行清单、维护文档和[验收矩阵](validation/desktop.md#windows-product)。复核 04、08、09 迁移的断言能检出原故障，确认旧入口的替代路径后再移除旧实现 | 同一提交、同一批最终文件的安装、使用、更新、数据恢复、卸载和许可材料都有结果。仅记录可放行范围，公网发布与部署单独执行 |

## 首发还需完成的改造

以 [aeeb6cf](https://github.com/KongouAirlines/ivoraige/commit/aeeb6cff4d7444630311057c93c26f70808c30c5) 的未发布 Windows 0.1.0 候选为升级基线，首发目标为 0.1.1。沿用原编号，17A → 17B → 18A → 18B 处理框架，19A 的分发核查与 17 并行。19B 只制作一个可独立安装的 PDF 插件，19C 接上真实安装入口。19D 整理界面，19E 补齐插件更新和恢复，最后在 13B 验同一批成品。

| 编号 | 交付与验收 |
| --- | --- |
| 17A、17B | Markdown 先经程序随附的 DSH Bundle 注册，TXT 保留为基础入口。随后将设置组合迁出用户包目录，保留已保存的配置、凭据和外部插件状态。 |
| 18A、18B | 从声明生成随附和按需目录。能看出安装、启用、激活、就绪的区别，能在启动故障包之前停用或恢复。 |
| 19A、19B、19C | 比较 MinerU 和 BabelDOC 的 Windows 依赖、许可及重建能力。选定一条路径，明确用户下载内容、来源与使用条件。插件不依赖主仓源码和开发机环境。 |
| 19D 界面整理 | 沿设置、服务、插件、文本与文档翻译到导出走一遍日常操作。侧栏只放一级设置，预览并入翻译设置正文，取消专用直达链接。合并重复确认，把更新从接口页移回常规设置，精简默认提示。插件目录按功能分类，提供名称和用途索引、关键词搜索和安装状态筛选。列表显示主要状态，版本及技术信息留在详情。保留防止丢稿、外发内容与额外付费的必要提醒。 |
| 19E 受管插件更新 | 从目录手动更新。能离线切回上一份不同的本地交付，按原绑定重建译稿。验证失败保留当前选择，重装同版不覆盖切换记录。 |
| 13B | 新装及升级后，通过普通用户入口按需安装、导入 PDF、保存译稿、重启并以同一引擎重建 PDF、导出 Markdown 和 JSON。导出不再翻译。禁用或移除插件后保留成果，TXT 和 Markdown 可用。 |

**[13B 安装成品联验](evidence/windows-13b-0.1.1.md)**（2026-12-31）。断网沙盒内新装和从 0.1.0 升级均通过。两次都从工作台安装 MinerU 4.5.8，再用安装后的命令行导入、保存并重建样例。正式签名、最终安装包与公网分发按[发行步骤](../0.1.0/installation-maintenance.md#011-发布顺序)另验。

**19E 分支验收**（2026-12-31）。Windows x64 在隔离配置中安装 4.0.10，导入单页合成 PDF，人工采纳一条译文并导出。用无头 Edge 从插件页确认更新到 4.5.8，下载由固定的本地附件及 116 份依赖和模型提供。重启后原件、Markdown 与 JSON 可用，旧译稿跨引擎重建被拒绝。插件页离线切回 4.0.10，重启后原快照的 PDF、Markdown、JSON 与更新前逐字节一致，全程无翻译任务。此项使用开发工作台。

**19D 分支验收**（2026-12-31）。Windows 以临时数据启动工作台，在无头 Edge 中用「扫描」和 `ocr` 配合 PDF 分类与可安装筛选找到 MinerU，进入详情后返回保留条件，无匹配时可清空。核对中文日间、英文夜间及 390 像素宽度。文本翻译的设置在同一页显示默认方向和即时预览。桌面视图的模拟请求检查覆盖在途和已返回两种情况，进出设置不重发原文。

## 首发后的更新顺序

下表保留原工作包边界。13、17–19 的首发切片见上表，正式更新时再用上一已发行版本复验升级与恢复。20–26 在首发后分步交付，分仓须先验证独立消费。

| 编号与工作包 | 切入点与边界 | 回归或撤回条件 |
| --- | --- | --- |
| 13 D04、Q04 [升级样本](evidence/windows-upgrade-baseline.md) | 冻结首发程序与脱敏数据夹具的版本、支持矩阵及测量方法，分别记录 CLI、仅图标、后台、Web 和桌面进程树 | 用上一版生成数据，当前版升级、修改并导出，失败时验证旧版能否打开。记录首次与再次启动、CPU、内存、唤醒和磁盘峰值 |
| 17 P01、P04、P05 程序组合 | 按[运行时边界](#composition)先以一个内置适配器验证由程序维护的 Bundle，再逐个迁移。保留 AppBoot、既有配置、可用的最小恢复入口 | 干净 Profile、首发升级、外部包同名、禁用与缺件下基础功能可用，只有一套兼容的 DSH/Cordis |
| 18 P05、U02 插件清单 | 从包声明生成可离线浏览的随附、按需目录。把安装、启用、实际激活、引擎就绪分开。复用设置描述和任务进度 | V04、V04a。故障包可在加载它之前禁用并备份配置，重启和回退可验证。首发支持的插件无需重装 |
| 19 P06、P07、P08、P09 独立 PDF 插件 | 首发选择其中一个，第二个后续交付。BabelDOC 核对派生源码、AGPL 条件和资产授权。MinerU 核对 SDK、模型、字体、离线运行和自身重建质量。两条线可独立核对分发条件 | 各自通过真实安装、导入、保存译稿、重启及同引擎重建后再提供下载。MinerU 保留无翻译纯解析 V05。第二实现按 V06 验共存和选择。跨引擎绑定由 P10 独立实验 |
| 20 P02、P03、Q01、Q02 记录 | 从 `records.mjs` 抽离来源与修订适用性、项目归属、快照和引用的局部逻辑。保留单库单写者与同一提交点 | 先回放旧记录、术语范围、冲突、撤回和重复导出。`commitTaskUnit` 的修订与检查点仍原子提交，旧数据不能靠重导入修复 |
| 21 D01、P04 任务与运行环境 | 将 `tasks.mjs` 的队列控制和导入、翻译、导出执行区分；沿用 DSH Jobs、模型、凭据、配置和存储。对已有原生工作进程与侧车明确释放责任 | 取消、崩溃、超时、恢复不会重复已提交单元或自动重发不确定的模型调用。先停任务再关库，导出只收冻结数据，不能获得模型 |
| 22 P04、U02、I01.shared 入口 | 收敛 `operation-catalog.mjs`、`core-operations.mjs`、CLI、HTTP/SSE、MCP 的能力发现与映射。宿主授权、调用方、错误语义、取消和流式传输仍按协议分别处理 | 同一操作一次注册，缺席时不误报，重连后收敛，取消后释放。API 2.0、HostControl@1 及原生通信有各自兼容夹具 |
| 23 W01、W02 项目工作流 | `project-workflow-capabilities.mjs` 从固定能力逐项转为贡献注册。复用已有项目、模板、版本与任务记录，不重建 W02 已有功能 | W-V01 两种真实拓扑，W-V02 保存、恢复、局部重跑、外发确认与缺插件诊断；不能依赖画布才能运行 |
| 24 D02、D03、U01–U03、W03 界面 | 将工作台入口状态、导航、模型设置、插件贡献和项目编辑按页面拆开，沿用一套浏览器与桌面页面。先验证草稿恢复，再允许释放有编辑状态的 UI | 旧深链、设置专窗、中英文、键盘、未保存编辑、定向刷新、跨入口重开。禁用 GUI 时不加载页面。`web/model-settings.jsx` 保留配置修订冲突和发送目的地确认，代次切换须丢弃旧响应，服务故障不影响其他连接 |
| 25 D04、D05 平台边界 | 将启动、状态、激活和退出的共同行为与 Win32、AppKit、Linux 桌面适配分开。复测 13 的基线，平台逐项补证 | 不依赖托盘可用性维持基本业务。未实测的平台继续标明范围，跨平台安装器独立安排 |
| 26 P05、P08、Q04 独立交付试验 | 按[分仓条件](#repositories)从无主仓源码的目录构建、升级、回退一个独立插件，复核未被替代的旧路径 | 记录独立版本与宿主兼容范围、发行与应急责任。决定继续同仓或另提迁移，完成结构验收 |

若一行涉及多个互相独立的实现，例如两个真实引擎、不同页面或平台，每次只迁一个并附同一边界的回归，原路径在替代可用前保留。每轮可独立更新。需要更改存储格式或升级 DSH 时单列变更，遵循[迁移矩阵](migration-distribution.md)和 [ADR-0003](../../decisions/0003-runtime-migration-gate-0.1.x.md)。

<a id="composition"></a>
## DSH 的哪些设计适用

基线由 [setup-dsh](../../../scripts/setup-dsh.mjs) 固定在 `639ed015`。其中 [Cordis](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/vendor/README.md) 是上游纳入仓库并调整过的版本。`a27af8b2` 的功能只用于对照。采用一项设计不代表已升级依赖，也不代表能直接安装任意 DSH 插件。

| 对照 | ivoraige 的落点 |
| --- | --- |
| [Profile 与组合包](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/docs/architecture.zh.md)按顺序加载组合，桌面和独立 CLI 各有包状态 | `src/dsh-bridge.ts` 继续提供唯一运行时。`app.mjs` 与 `model-settings.mjs` 先明确共同服务、内置包、用户包、入口增量。一个工作环境由同一宿主打开，已安装的 CLI、Web、桌面共用选择、任务和数据库；不同版本的独立 npm 与便携环境不交叉写包目录 |
| [包解析](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/boot/app-boot/src/profile.ts#L630-L642)优先查安装位置，[插件移除规则](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/boot/plugin-manager/src/index.ts#L281-L302)保护随附包 | 宿主和插件管理使用应用的 `package.json` 作 `installAnchor`。17A 把 `./src/bundles/sources` 作为 DSH 模板引用写入 Profile，程序提供包清单、补丁和 Markdown 实现。Profile 的依赖只列用户包。未指定 Profile 的嵌入调用仍直接装配。 |
| [官方目录](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/util/official-bundles/src/index.ts)可随程序带平台和展示信息；[组合包状态](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/boot/plugin-manager/src/types.ts#L74-L110)区分包状态 | 首发从现有插件页和受控包做起。程序安装、用户选择、Cordis 激活、引擎就绪分别查询。P05 保留停机写租约、独立进程验证及恢复。`plugin-validate.mjs` 验证条目激活，另测真实引擎和资产 |
| [客户端模块](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/docs/subsystems/client-modules.zh.md)只由 Web 侧消费 | 沿用 `settings-pages.mjs`、`capability-catalog.mjs` 的注册与释放。[设置运行时](../../../web/settings-runtime.mjs)已有 DSH SlotCore 和 `settings.section`，从 `web/app.jsx` 静态列表逐项迁入；测试重复 ID 与撤销。先由已有页面按声明显示支持的操作，暂不加载任意前端脚本。CLI 不应为列举插件启动浏览器或扫描引擎 |
| [桌面 Host](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/apps/desktop-host/src/index.ts)单独传递就绪、失败和退出结果；[托盘](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/apps/desktop/src/tray.ts)由 Electron 持有 | 复用宿主已有状态和退出协议，增加窗口结果。独立 Win32 图标不加载 Tauri 或 Node。桌面隐藏与实际释放分别测量。多个窗口共享宿主，关一个窗口不代表可以结束任务 |
| [Profile 恢复](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/boot/app-boot/src/profile-sanitize.ts)可不加载问题插件 | 保留基础启动、备份与回退。应用无法启动时先识别故障包，再允许停用它。一次恢复不得清空全部用户设置、凭据或工作成果 |

<a id="repositories"></a>
## 仓库与发布边界

**先在同一仓库拆交付物和依赖，最后再决定迁仓。** [DSH 工作区](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/pnpm-workspace.yaml)同仓放应用、包和运行时。[桌面 Host](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/apps/desktop-host/package.json)可以作为私有包依赖同仓 CLI。ivoraige 已有根 npm 包、两个插件清单、PDF 工具清单和两个 Cargo 工程。保留各自构建工具，通过独立构建和宿主实际使用来验证包的边界。

| 部位 | 当前跨界依赖 | 建议及迁出条件 |
| --- | --- | --- |
| 内核运行时、宿主和协议 | `scripts/build.mjs` 读取固定 DSH 的 packages 和 vendor；`src/host-*` 与 `native/windows` 共享进程、锁和传输约定 | 同仓维护。对外提供版本化操作、事件和插件契约，保留内部存储与宿主实现。单独升级运行时须验证唯一实例和旧包兼容 |
| Web、桌面、托盘、安装与发行 | Web 直接引用 `src` 中的状态同步、资源策略、语言和请求等共享模块。`tray/bridge.mjs` 依赖宿主和升级实现。桌面、托盘、页面与安装状态要协同升级 | 保持同仓。先提取浏览器可用的纯模块与公开宿主契约，检查 Web 不引入 Node、CLI 不引入前端。平台构建分开，成品按同一兼容集合发布 |
| 插件与原生运行时 | `scripts/smoke-package.mjs` 在主仓内另打插件；`build-pdf-component.py` 还依赖根版本、补丁和缓存。这里由宿主调用 Python 侧车，DSH Python SDK 则启动配套的 DSH | 优先独立构建引擎运行时，再试单个适配器。版本、锁、补丁、平台依赖、通知和源码输入显式提供。主仓只消费固定归档与协议夹具，插件不得引用主仓私有源文件 |
| 文档、评测、样本 | Web 构建和 npm 都使用仓内文档。真实私有样本与发布证据的保存要求不同 | 指南随产品验证，历史证据按提交引用。[样本库](sample-library.md)独立受控，仓内只放可分发夹具、预期与复现说明。拆仓不能替代许可审查 |

**决策试验。** 在无主仓源码、无全局开发工具的消费环境安装固定组件归档。在另一个空缓存构建环境只用声明的工具、源码和依赖重建，核对产物差异与来源。对上一版和当前宿主分别验证安装、禁用、升级、失败恢复、移除和冻结回放。再模拟一个不兼容版本，确认能拒绝并保留历史。若仍需跨仓同步改动核心或私有相对导入，继续同仓。只有存在独立维护、权限、发行周期或构建隔离的明确收益时，才另提仓库、迁移历史、下游锁定、回退来源与维护责任方案。

## 结构改造怎样算完成

- 在冻结宿主上交付第二个真实同类适配器，通用安装器、CLI、HTTP、MCP 和工作台不再新增引擎名单。配置、安装、运行和故障分别有可见的恢复路径。
- 从旧版升级并跨入口完成导入、翻译、修订与再导出，保留术语适用范围、原始来源和检查点。冻结快照的再次输出没有模型请求。按[跨领域验证](validation/cross-cutting.md)复核质量、外发授权、资源和故障边界。
- 一次安装变更只有一个程序写入者，一个数据域只有一个业务写入者，用户插件配置独立。空闲和启动数据可与 13 对比。删除旧实现时能说清旧故障由哪条测试继续防守。
- [#29](https://github.com/KongouAirlines/ivoraige/issues/29) 的组合边界、[#105](https://github.com/KongouAirlines/ivoraige/issues/105) 与 [#126](https://github.com/KongouAirlines/ivoraige/issues/126) 的外壳问题按实际交付核对。完整 DSH 宿主集成、其他引擎、更多新格式与高级图编辑分别走原工作包，不以将全部展望实现作为结构完成条件。
