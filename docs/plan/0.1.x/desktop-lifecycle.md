# 三端轻量托盘、基础设置与工作台生命周期

[跟踪 #126](https://github.com/KongouAirlines/ivoraige/issues/126) · [D01–D05 执行状态](work-packages.md) · [组合路线](desktop-ui-roadmap.md#tauri-3-与组合验收) · [测量协议](desktop.md#可执行的低成本性能验证方案)

Agent 通过 CLI 或 MCP 处理文档时，用户从系统图标就能判断是否需要介入。需要审阅时，打开 Web 或桌面工作台查看原任务。关闭工作台后，宿主继续处理已受理的工作。首次安装还没有工作台的用户，也能从基础设置获取它。

本文记录产品目标、现状和待选方案。Windows、macOS、Linux 都在支持范围内，分平台提交证据。沿用既有 D01–D05、P04 与组件交付工作包，不改变现有 API、CLI、MCP、配对流程或记录格式。

## 已明确的产品边界

- **优先降低常驻 UI 增量。** 业务宿主、模型和任务可独立运行。安装体积单列，关闭窗口不触发后台空闲回收。允许用户为了快速恢复而显式选择隐藏。
- **托盘用于观察和快捷操作。** 图标区分无常驻宿主、可用、忙碌、需关注和无法确认。菜单提供任务摘要、实际入口状态、打开工作台、基础设置、获取组件、刷新、停止后台和单独退出托盘。只显示有依据的操作，图标与菜单不依赖隐藏网页。详细任务、凭据和模型管理留给 CLI 或完整工作台。
- **基础设置按需打开。** 只承担启动和关闭偏好、首选 UI、组件获取与基础故障说明。无需安装完整工作台，不另建综合管理平台。若与工作台有相同选项，两处读写同一份有效配置。
- **每个数据域复用同一个业务所有者。** Web、桌面、托盘和 Agent 共享任务与修订。可分别使用无 GUI、仅 Web、仅桌面、仅托盘及任意适用组合。移除某个入口不删除数据，不停止其他使用者。

## 从无工作台到关窗

| 用户动作 | 目标行为 | 失败或并发时 |
| --- | --- | --- |
| 登录系统 | 自启开关与登录后动作分开。可选仅托盘、启动后台或打开首选工作台。仅托盘不要求创建宿主、浏览器或 WebView | 系统禁用或待授权时展示实际状态。重复登录启动与手动启动相遇，不重复创建同一用户会话、同一数据域的图标 |
| 手动启动 | 允许与登录动作不同。明确的打开工作台、仅设置或启动后台请求只影响本次，不自动改写偏好 | 已有任务时连接原宿主，不重放任务。临时 CLI 占用时提示稍后重试，不接管或另启写入者 |
| 只打开基础设置 | 直接进入启动偏好或组件列表。即使宿主尚未启动，也要有读取启动偏好和进入恢复路径的办法 | 需要后台的操作明确提示其依赖。关闭设置不顺带打开工作台，不静默取消已受理的下载 |
| 获取 UI 或其他组件 | 展示真实来源、兼容性和必要依赖。用户确认后可看进度、取消、查看结果。区分已下载、已安装待重启和可用 | 无发行物、离线、依赖缺失或校验失败时说明原因，保留原可用版本。忙碌时说明等待或拒绝原因，重启前说明对任务的影响 |
| 首次打开工作台 | 按选择打开已配对的浏览器或原生窗口。确认所选域、入口就绪和页面可用后才报告成功 | 首选 UI 缺席时提供获取或切换至已装入口，不自动下载或静默改偏好。宿主就绪但页面尚不可达时允许有限等待和重试 |
| 同时使用多个入口 | 已有桌面主窗或设置窗时优先恢复对应原窗，保留当前路由和编辑。Web 可独立开页，不承诺聚焦任意浏览器标签 | 先开设置再开主窗也要可用。重连读取权威快照，换代丢弃旧操作目标，并发修订显式解决冲突 |

基础工具只消费[组件交付能力](migration-distribution.md#插件包与安装)。需要可查询的安装方式、来源及兼容性、可取消的安装任务、失败诊断和激活状态。安装任务在设置关闭后仍有可查询的结果。具体的发行渠道、打包方式、进程归属与存储位置另行评估。

### 关闭、隐藏与退出

| 动作 | 窗口与资源 | 后台与任务 |
| --- | --- | --- |
| 关闭 Web 标签页 | 释放本页订阅，浏览器控制自身的窗口和进程 | 已受理任务继续。页面尚未提交的后续步骤须提前说明 |
| 系统最小化 | 保留窗口。可选最小化到托盘仅在能可靠恢复时提供 | 不暂停任务 |
| 隐藏桌面窗口 | 保留原窗和内存中的编辑状态，告知仍有 UI 占用 | 不改变服务和任务 |
| 关闭并释放桌面窗口 | 先确认草稿安全，失败时保留窗口供重试或明确放弃。仅释放对应窗口，最后一个界面关闭后核验专属资源回落 | 重开可按偏好回首页或恢复位置，按原任务 ID 查询，不重新提交 |
| 退出托盘 | 移除图标。先让隐藏窗口可达，或向用户提供可靠的恢复路径 | 宿主、外部客户端与任务继续 |
| 主动停止后台 | 展示任务和其他入口所受影响，取消确认不产生副作用 | 按原 generation 发起 [HostControl 退出](../../requirements/0.1.x/host-control-contract.md)，按操作 ID 观察。分别报告受理、受阻、登记释放和已确认退出，结果未知不报成功，不强杀或盲重试 |

Web 只显示适用选项。桌面关闭策略可选释放、隐藏或询问。没有可恢复的托盘时保留系统最小化及可再次启动的入口，不能让用户困在不可见的窗口里。

## 源码现状与风险

以下以 [main bd02f64](https://github.com/KongouAirlines/ivoraige/commit/bd02f64cd2659b6d6028208b77590c4eee340f6e) 为准。历史设计中的目标及性能参考值不能用作当前实测。

| 已核对的行为 | 对下一步的影响 |
| --- | --- |
| [Win32 图标注册后会刷新](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/tray/main.cpp#L304-L321)，[桥接](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/tray/bridge.mjs#L48-L112)按动作调用 Node，开窗只确认请求发出 | 图标 smoke 跳过首次刷新。真实登录应同时观察短时进程、稳定常驻和菜单可用性 |
| [宿主控制先进入 ready](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/host-bootstrap.mjs#L278-L282)，[启动器随后绑定 HTTP 或获取已有地址](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/launch.mjs#L81-L108) | 并发冷启动要区分宿主可用、入口可用、配对完成和用户已看到目标窗口。`--no-open` 仍会启动或连接宿主 |
| [原生设置窗](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/desktop/src/main.rs#L69-L128)可单开，且主窗内部可聚焦同一设置窗。[页面入口](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/web/app.jsx#L1-L51)仍导入业务页面 | 单开设置不证明工作台未安装、未加载或跨进程复用了原窗。[组件安装](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/components.mjs#L90-L110)当前限定 BabelDOC |
| [Windows 后台 TXT 导入](evidence/desktop-welcome-0.1.x.md#windows-运行记录)已有关闭后继续的记录。[跨组补译](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/web/document-translation.jsx#L523-L530)仍由页面启动后续组 | 分开验证已受理任务与页面剩余动作。[#121](https://github.com/KongouAirlines/ivoraige/pull/121) 的行为须在目标版本核实后再采用 |

## 技术调研与建议

### 状态摘要从哪里来

[HostControl.state](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/host-control.mjs#L128-L139)提供宿主阶段、所有权与退出操作，无法直接回答运行中有几个任务。[事件快照](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/event-state.mjs#L35-L61)包含任务明细和单独的组件任务。[入口状态](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/http.mjs#L250-L255)反映 HTTP MCP 端点，并不能说明 stdio 客户端是否连接。三者要分别取证。

1. **先定义显示口径。** 建议运行、排队只计当前数据域已受理的业务任务，组件下载单列。无法获取任务摘要时只报宿主状态。服务明确标注 HTTP MCP，不能由插件已安装推断已开启，也不展示文档名、路径或凭据。
2. **比较两种更新成本。** 按需查询作为基线，标明上次刷新时间。优先验证有常驻宿主时提供小型摘要、变化时通知、菜单打开时校准的方式。测量长连接和短时辅助进程的成本，避免周期拉取完整任务列表。通知如何传递、谁持有连接待验证，不新增通用本机控制权限。
3. **处理缺席和换代。** 没有宿主时不能依赖宿主发出第一条通知。验证用户从别处启动服务后托盘如何发现，是否需要额外唤醒。重连按[快照与订阅约束](../../requirements/0.1.x/contracts.md)重新同步，旧摘要失效。[一次性 CLI 拒绝常驻连接](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/host-transport.mjs#L558-L564)，首版建议仅提示临时占用或无法确认，精确进度由 CLI 本身提供。普通观察、开窗或重连不更改 MCP 开关。

### 无工作台时如何进入设置

优先验证**独立系统图标 + 按需打开的精简设置页面**。完整桌面沿用 Tauri 3 方向。基础工具可试用相同窗口技术和独立页面入口，避免双份业务 UI。必须在移除完整页面资源后验证启动，再检查实际加载模块和关窗后的进程。仅新增路由或设置 `view` 参数无法满足这一点。

| 候选 | 适合条件 | 否决或调整依据 |
| --- | --- | --- |
| Tauri/Wry 精简页面 | 复用现有前端和窗口经验，基础设置可独立加载 | [Wry 依赖](https://v3.tauri.app/develop/webview-runtime/)涉及 Windows WebView2、macOS WKWebView 和 Linux WebKitGTK。若纯托盘被迫安装 WebView，或缺运行时时无法获取组件，需分离依赖并提供替代路径 |
| 各端原生小窗口 | 功能长期限定在少量选项、下载和修复，缺 WebView 也要图形化操作 | 核算三端维护、国际化和无障碍验证。复用同一组件服务和状态语义 |
| 跨平台控件，如 [Qt Widgets](https://doc.qt.io/qt-6/qsystemtrayicon.html) | 需要独立于 WebView 又希望复用控件 | 核算新增工具链、运行时和维护成本。托盘不因此常驻一套完整设置窗口 |

无论选择哪种，纯托盘必须能发起获取 UI 和其他组件。应验证基础获取入口不反过来依赖待获取的组件。可比较原生最小选择器与受控的独立浏览器设置页，保留 CLI 诊断。若采用浏览器，沿用短时配对、同源、会话与 CSRF 保护，显式设置意图优先于恢复上次任务。网页不获得任意本机命令权限。

### 各平台分别验什么

| 平台 | 候选做法与一手依据 | 重点场景 |
| --- | --- | --- |
| Windows | 沿用 Win32，核对[系统启动项](https://support.microsoft.com/en-gb/windows/experience/startup-boot/configure-startup-applications-in-windows) | Explorer 重启后只恢复一个图标，用户在系统禁用自启后不被应用反复开启，混合启动能恢复同窗 |
| macOS | 评估 [NSStatusBar](https://developer.apple.com/documentation/appkit/nsstatusbar) 及 macOS 13 起的 [SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice)。菜单栏空间有限，保留其他恢复途径 | 单测[关最后窗口与 ⌘Q](https://support.apple.com/en-ie/guide/mac-help/mchl834d18c2/27/mac/27)、隐藏、Dock 重开及登录项[等待批准或被撤销](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/requiresapproval) |
| Linux | 评估 [StatusNotifierWatcher](https://specifications.freedesktop.org/status-notifier-item/latest/status-notifier-watcher.html) 和 [XDG Autostart](https://specifications.freedesktop.org/autostart/latest/)。注册了图标仍要检查是否有展示宿主 | 记录桌面环境和 X11／Wayland。分别验证有宿主、无宿主和运行中消失，应用菜单仍能访问设置和退出 |

## 需要共同决定的三件事

以下均为建议值。确认后再写入默认行为和平台验收要求。

| 问题 | 建议起点 | 何时改选 |
| --- | --- | --- |
| 首次与登录启动怎么选 | 自启需用户开启，启用后优先仅托盘。手动打开时进入已选 UI，无 UI 时进入基础设置。桌面关闭先保护编辑再释放，可改为隐藏 | 如需登录即接收外部请求，显式选择同时启动后台。要保留现场则选择隐藏并说明成本 |
| 无完整 UI 且缺 WebView 时如何获取组件 | 先允许通过独立配对的浏览器页面完成基础设置与获取。没有可用浏览器时保留原生最小获取路径 | 如需完全离线且无任何网页环境也可图形化管理，优先选择原生基础工具，并明确本地来源支持范围 |
| macOS 的 ⌘Q 影响哪些入口 | 退出当前桌面应用，已独立启用的菜单栏和业务宿主继续，明确提示仍在运行 | 如要求整体退出，须把对其他客户端和任务的影响放进确认流程，走受控停止 |

## 实施顺序与验收记录

1. **先走完一次真实流程。** 在未安装工作台的环境登录，仅看托盘，进入基础设置，获取一项可用 UI 和一项其他组件，验证失败与重试，打开已配对界面再关闭。无 GUI、无托盘、仅 Web 和仅桌面组合分别保留独立入口。缺少发行物时注明该格待验。
2. **再验证交叉使用。** Agent 提交一次后台任务，记下数据域、generation、任务 ID 和提交次数。观察忙碌、打开同一任务、关闭再重开、完成和结果。并行验证仅设置的未保存编辑、重复点击、另一数据域、断线换代、旧停止请求、停止取消或受阻。检查原窗口身份、提交次数和原任务结果，不能只看启动器返回值。
3. **按平台测量增量。** 沿用 [D04/D05](validation/desktop.md) 的采样和全进程归因。记录未安装、已安装从未启动、可见、最小化、隐藏、关闭并释放。空闲与相同任务负载各做一组，以同一配置下无托盘的宿主为对照，另测无宿主纯托盘。分列启动峰值、稳定内存、CPU、唤醒、图标更新延迟、首次可操作时间、关闭回落时间和重复开关后的残留。浏览器共享进程、短时辅助程序和业务 worker 分开归因。未测项标明未知，实测后再定预算。
