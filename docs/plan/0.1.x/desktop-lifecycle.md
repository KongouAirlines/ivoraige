# 三端轻量托盘、服务开关与工作台生命周期

[跟踪 #126](https://github.com/KongouAirlines/ivoraige/issues/126) · [D01–D05 执行状态](work-packages.md) · [组合路线](desktop-ui-roadmap.md#tauri-3-与组合验收) · [测量协议](desktop.md#可执行的低成本性能验证方案)

Agent 通过 CLI 或 MCP 处理文档时，用户从系统图标查看任务、启停服务。需要审阅时再打开 Web 或桌面工作台。尚未安装 UI 时保留后台入口并提示工作台不可用。常驻 UI 开销优先于安装体积。

[Windows 实现与验收](evidence/tray-lifecycle-0.1.x.md)覆盖已构建工作台、托盘、HTTP MCP 和退出。按需安装、自动更新、其他服务及跨平台集成仍属规划。下文记录产品目标、基线和待选方案。Windows、macOS、Linux 都在支持范围内，分平台提交证据。沿用既有 D01–D05、P04 与组件交付工作包，复用现有配对与记录格式。

## 启动默认值

| 条件 | 默认行为 | 用户可改的部分 |
| --- | --- | --- |
| 登录系统 | 登录自启默认关闭 | 开启后可选择打开工作台或仅显示托盘。系统禁用、待授权时如实显示 |
| 没有工作台，已安装托盘 | 只显示托盘，默认同时启动或连接后台，不创建浏览器或 WebView | 关闭“随托盘启动后台”后只启动图标。已有后台继续运行 |
| 已装一种 UI | 普通图形启动打开已装的 Web 或桌面工作台，已启用的托盘同时出现 | 可改成仅显示托盘。打开工作台需要时仍会启动或连接后台 |
| 两种 UI 都有 | 未设置偏好时优先桌面 | 可将 Web 设为首选，也可只为本次切换。已有明确偏好时安装另一种 UI 不覆盖它 |
| 纯 CLI、MCP 或其他显式入口 | 遵循各自已有的启动和连接语义，调用不打开工作台 | 图形启动偏好不改变命令行参数、临时宿主或 stdio 客户端的生命周期 |

“登录时自动启动”控制系统是否启动应用。“随托盘启动后台”控制托盘出现时是否拉起缺席的业务宿主。“仅显示托盘”只描述可见界面。启动宿主也不会顺带开启未授权的服务。多个入口同时启动只复用同一数据域的一个业务所有者，同一用户会话和数据域不产生重复图标。

## 托盘菜单随 UI 可用性变化

只列出可用工作台。仅托盘或缺少工作台时提供随启后台开关。未安装 UI 时仍可启动、连接或停止后台。

## 后台与服务各自启停

- **后台**显示宿主是否可用，提供启动与受控停止。若尚未启动，服务菜单说明依赖并提供启动后台的入口。不得为查询状态而接管临时 CLI 宿主。
- **服务**按真实能力列出 HTTP MCP、入站 OpenAI 兼容接口及其他受管服务。各项有自己的启停动作、状态和可用时的连接地址。缺件、切换中、失败、状态未知分别说明。不可用项不能切换，也不复制推测地址或凭据。
- **隔离**关闭 HTTP MCP 只停该入口，其他服务、共享 HTTP、WebUI 和后台任务继续。stdio 桥接由调用方管理，不能用 HTTP MCP 开关代替其连接状态。入站服务与上游模型连接分开显示。
- **授权**只接受受信入口的明确操作。按 [D01.H12](../../requirements/0.1.x/host-control-contract.md) 区分当次运行和保存值。`--no-mcp` 只约束初始启动，明确开启可覆盖，打开菜单、开窗、配对和重连都不得暗中开启。以实际运行结果更新菜单，过期的宿主操作不作用于新实例。

## 从无工作台到关窗

首次打开时区分宿主可用、入口就绪、配对完成和目标窗口实际可用。沿用短时配对、同源、会话与 CSRF 保护。仅打开设置时，Web 进入已配对的设置页面，桌面直接打开设置窗，不恢复工作台。重复打开桌面主窗或设置窗应优先恢复对应原窗，保留路由和未提交的编辑。Web 可独立开页，不承诺聚焦任意浏览器标签。

### 关闭、隐藏与退出

| 动作 | 窗口与资源 | 后台与任务 |
| --- | --- | --- |
| 关闭 Web 标签页 | 释放本页订阅，浏览器控制自身的窗口和进程 | 已受理任务继续。页面尚未提交的后续步骤须提前说明 |
| 系统最小化 | 保留窗口。可选最小化到托盘仅在能可靠恢复时提供 | 不暂停任务 |
| 隐藏桌面窗口 | 保留原窗和内存中的编辑状态，告知仍有 UI 占用 | 不改变服务和任务 |
| 关闭并释放桌面窗口 | 先确认草稿安全，失败时保留窗口供重试或明确放弃。仅释放对应窗口，最后一个界面关闭后核验专属资源回落 | 重开可按偏好回首页或恢复位置，按原任务 ID 查询，不重新提交 |
| 退出托盘 | 移除图标。先让隐藏窗口可达，或向用户提供可靠的恢复路径 | 宿主、外部客户端与任务继续 |
| 主动停止后台 | 展示任务和其他入口所受影响，取消确认不产生副作用 | 按原 generation 发起 [HostControl 退出](../../requirements/0.1.x/host-control-contract.md)，按操作 ID 观察。分别报告受理、受阻、登记释放和已确认退出，结果未知不报成功，不强杀或盲重试 |
| 退出 ivoraige／macOS ⌘Q | 默认完整退出，允许设置为仅退出桌面应用。与关闭最后一个窗口及单独退出托盘区分 | 全退时保护编辑、说明影响，受控停止当前数据域的后台及其服务，再退出本应用的窗口和托盘。受阻时保留可见的处理入口。仅退出桌面时保留已独立启用的托盘与后台 |

Web 只显示适用选项。桌面关闭策略可选释放、隐藏或询问。没有可恢复的托盘时保留系统最小化及可再次启动的入口，不能让用户困在不可见的窗口里。

## 源码现状与风险

以下以 [main bd02f64](https://github.com/KongouAirlines/ivoraige/commit/bd02f64cd2659b6d6028208b77590c4eee340f6e) 为准。历史设计中的目标及性能参考值不能用作当前实测。

| 已核对的行为 | 对下一步的影响 |
| --- | --- |
| [Win32 图标注册后会刷新](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/tray/main.cpp#L304-L321)，[桥接](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/tray/bridge.mjs#L48-L112)按动作调用 Node，开窗只确认请求发出 | 图标 smoke 跳过首次刷新。真实登录应同时观察短时进程、稳定常驻和菜单可用性 |
| [宿主控制先进入 ready](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/host-bootstrap.mjs#L278-L282)，[启动器随后绑定 HTTP 或获取已有地址](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/launch.mjs#L81-L108) | 并发冷启动要区分宿主可用、入口可用、配对完成和用户已看到目标窗口。`--no-open` 仍会启动或连接宿主 |
| [原生设置窗](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/desktop/src/main.rs#L69-L128)可单开，且主窗内部可聚焦同一设置窗。[页面入口](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/web/app.jsx#L1-L51)仍导入业务页面 | 单开设置不证明工作台未安装、未加载或跨进程复用了原窗。[组件安装](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/components.mjs#L90-L110)当前限定 BabelDOC |
| [Windows 后台 TXT 导入](evidence/desktop-welcome-0.1.x.md#windows-运行记录)已有关闭后继续的记录。[跨组补译](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/web/document-translation.jsx#L523-L530)仍由页面启动后续组 | 分开验证已受理任务与页面剩余动作。[#121](https://github.com/KongouAirlines/ivoraige/pull/121) 的行为须在目标版本核实后再采用 |
| [HTTP 入口查询与 MCP 启停](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/http.mjs#L353-L362)已有授权路由，[托盘菜单](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/tray/main.cpp#L210-L236)仍只有宿主级控制 | 托盘还需接入各服务的真实状态和受控操作。不能据此宣称其他服务、一键安装 UI 或自动更新已交付 |

## 技术调研与建议

### 状态摘要从哪里来

[HostControl.state](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/host-control.mjs#L128-L139)提供宿主阶段、所有权与退出操作，无法直接回答运行中有几个任务。[事件快照](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/event-state.mjs#L35-L61)包含任务明细和单独的组件任务。[入口状态](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/http.mjs#L250-L255)反映 HTTP MCP 端点，并不能说明 stdio 客户端是否连接。三者要分别取证。

1. **先定义显示口径。** 建议运行、排队只计当前数据域已受理的业务任务，组件下载单列。无法获取任务摘要时只报宿主状态。服务明确标注 HTTP MCP，不能由插件已安装推断已开启，也不展示文档名、路径或凭据。
2. **比较两种更新成本。** 按需查询作为基线，标明上次刷新时间。优先验证有常驻宿主时提供小型摘要、变化时通知、菜单打开时校准的方式。测量长连接和短时辅助进程的成本，避免周期拉取完整任务列表。通知如何传递、谁持有连接待验证，不新增通用本机控制权限。
3. **处理缺席和换代。** 没有宿主时不能依赖宿主发出第一条通知。验证用户从别处启动服务后托盘如何发现，是否需要额外唤醒。重连按[快照与订阅约束](../../requirements/0.1.x/contracts.md)重新同步，旧摘要失效。[一次性 CLI 拒绝常驻连接](https://github.com/KongouAirlines/ivoraige/blob/bd02f64cd2659b6d6028208b77590c4eee340f6e/src/host-transport.mjs#L558-L564)，首版建议仅提示临时占用或无法确认，精确进度由 CLI 本身提供。普通观察、开窗或重连不更改 MCP 开关。

### 各平台分别验什么

| 平台 | 候选做法与一手依据 | 重点场景 |
| --- | --- | --- |
| Windows | 沿用 Win32，核对[系统启动项](https://support.microsoft.com/en-gb/windows/experience/startup-boot/configure-startup-applications-in-windows) | Explorer 重启后只恢复一个图标，用户在系统禁用自启后不被应用反复开启，混合启动能恢复同窗 |
| macOS | 评估 [NSStatusBar](https://developer.apple.com/documentation/appkit/nsstatusbar) 及 macOS 13 起的 [SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice)。菜单栏空间有限，保留其他恢复途径 | 单测[关最后窗口与 ⌘Q](https://support.apple.com/en-ie/guide/mac-help/mchl834d18c2/27/mac/27)、隐藏、Dock 重开及登录项[等待批准或被撤销](https://developer.apple.com/documentation/servicemanagement/smappservice/status-swift.enum/requiresapproval) |
| Linux | 评估 [StatusNotifierWatcher](https://specifications.freedesktop.org/status-notifier-item/latest/status-notifier-watcher.html) 和 [XDG Autostart](https://specifications.freedesktop.org/autostart/latest/)。注册了图标仍要检查是否有展示宿主 | 记录桌面环境和 X11／Wayland。分别验证有宿主、无宿主和运行中消失，仍能通过可用入口管理后台和退出 |

## 实施顺序与验收记录

1. **交叉使用与退出。** Agent 提交一次后台任务，核对任务 ID、宿主 generation 和提交次数。观察忙碌、打开原任务、关窗、重开和完成。验证仅设置、未保存编辑、另一个数据域、断线换代、取消停止和停止受阻。分别验证 macOS 关窗、⌘Q 默认全退和用户选择仅退桌面。
2. **按平台测量增量。** 沿用 [D04/D05](validation/desktop.md) 的采样和全进程归因。记录未安装、已安装从未启动、可见、最小化、隐藏、关闭并释放。空闲与相同任务负载各做一组，以同一配置下无托盘的宿主为对照，另测无宿主纯托盘。分列启动峰值、稳定内存、CPU、唤醒、图标更新延迟、首次可操作时间、关闭回落时间和重复开关后的残留。浏览器共享进程、短时辅助程序和业务 worker 分开归因。未测项标明未知，实测后再定预算。
