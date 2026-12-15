# ivoraige 0.1.x 桌面端子方案

D01–D05 的专项设计与测量协议，历史源码基线核验于 2026-10-19。当前产品范围、登录自启、更新提醒与退出边界见[三端桌面生命周期](desktop-lifecycle.md)。性能预算尚未实测。公共接口见[目标契约](../../requirements/0.1.x/contracts.md)，范围见[候选分期](releases.md)。

HostSession/TaskCapabilities/WorkerLifecycle 适配既有 ivoraige.tasks 和 DSH jobs。D04 当前宿主基线可并行开展；正式桌面实现依赖稳定的公共接口。

## 源码基线与证据

通过 GitHub 只读接口核对 main，为 `43d3f1fadc4930baa445aeb0cb832b3647aa08d7`，package.json 为 0.1.0。以下是源码检查，不代表本轮运行验证。

- [launch.mjs L13–62](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/src/launch.mjs#L13)：启动内核、回环 HTTP、默认浏览器；instance.json 加实例探测与 store lock 防止同库多实例。没有原生窗口或托盘。[settings-window.jsx L17–38](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/web/settings-window.jsx#L17) 是 HTML dialog/showModal。
- [tasks.mjs L39–50、435–524](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/src/tasks.mjs#L435)：恢复翻译/导出前验证 checkpoint/snapshot；仅 paused/failed 可 resume，canceled 不可。启动时未完任务暂停，导入另行恢复或失败；PDF 导入不能暂停续传。close 会阻止接收任务、abort 活动工作并等待收尾。
- [sidecar.mjs L142–173、306–340](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/src/sidecar.mjs#L142)：首次请求才启动 Python，会话在成功请求后保留，无空闲卸载计时。Windows 使用 taskkill /T；其他系统终止直接 child，不能据此保证孙进程回收。已写有崩溃一次重试和临时目录清理，但没有父 host 被强杀后的全树保证。
- [WebUI app.jsx L106–129、244](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/web/app.jsx#L106)：保存的业务草稿走 PATCH 与 baseRevisionId；未保存编辑在 React 内存，用 beforeunload 提醒，不是崩溃恢复日志。已使用 SSE，进度事件以 500 ms 合并后提升全局 epoch，多处查询随之重载。没有必要先把现状描述为持续轮询。
- [http.mjs L113–126](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/src/http.mjs#L113)：SSE 有实时订阅，没有逐条事件 id/游标重放；重连必须重新获取权威快照。host 仅允许回环并检查 Host/Origin。
- [v2.0 §1.4](https://github.com/KongouAirlines/ivoraige/blob/43d3f1fadc4930baa445aeb0cb832b3647aa08d7/docs/requirements/v2.0/01_design_v2.0.md#L90) 原决定是浏览器桌面形态、将托盘留待后续评估；本子方案是用户新需求下的增量设计，需在后续设计基线中明确替代这一决定，不将其说成已实现。三系统目标继续保留。

## 推荐责任划分

采用“独立 host + 轻量原生控制层 + 可销毁 UI”。桌面窗口选用 Tauri 3，与继续维护的 WebUI 并存，按已有能力渐进接入。Wry 是探针起点；托盘和 host 的进程与分包形态看实测，不为分层增加无必要的常驻进程。

| 部分 | 拥有的责任 | 生命周期要求 |
| --- | --- | --- |
| 后台 host | 同一数据域唯一内核/SQLite 所有者；装配 DSH jobs、存储、凭据；任务编排、快照、进程监管、事件和资源策略 | UI 不存在时仍可运行任务；无业务任务时不默认预热 Python/GPU 引擎 worker；框架图形 helper 单独归因测量；复用现有服务，不新建另一套任务系统 |
| 托盘与右键菜单控制层 | 原生图标、任务摘要、逐服务启停、安装或打开 UI、更新提示及退出操作 | 创建菜单不启动 renderer，图标不依赖隐藏网页。状态更新方式按[摘要需求](desktop-lifecycle.md#状态摘要从哪里来)验证 |
| 按需 UI | 展示、编辑、导航、草稿日志、连接状态；复用 WebUI | 需要时启动，关闭后销毁拥有的 renderer/webview；不拥有长任务、SQLite 或 Python；重开靠快照恢复 |
| 可选能力 worker | Python/外部引擎及后代；插件声明 spawn、取消、回收、恢复能力 | 忙时持有任务 lease；空闲到期可停止会话，下次请求重启；回收 session 不能永久关闭整个可复用 client |

“右键菜单”第一阶段指托盘原生菜单；资源管理器/Finder 文件关联右键入口另列可选功能，不默认扩张范围。

### 首版最小托盘子集

最小托盘及原生菜单可独立交付。未安装 UI 时直接在托盘提供一键安装工作台、启动和更新偏好。安装后精简菜单，保留逐服务启停和显著的更新提示。默认随托盘启动后台，可关闭。普通图形启动有 UI 就打开，两者可用时默认桌面，可改为 Web。逐入口管理按实际能力接入，不等待完整桌面、草稿恢复或 I01.callable 全部交付。见[三端使用流程](desktop-lifecycle.md#从无工作台到关窗)和[交付范围](releases.md#范围与放行条件)。

- 管理供外部客户端调用的入站 OpenAI 兼容入口和 MCP 入口：显示各自真实运行状态、查看/复制实际连接地址，并分别启停。入站 OpenAI 入口与上游模型连接配置是不同对象。尚未实现的入口显示“未实现/不可开启”和空地址，首版托盘不等待完整 I01.callable。
- 状态和地址取自当前 host 的实际运行信息；尚未就绪、启动失败或地址/端口未知时明确显示原因，不显示推测地址或伪报可用；菜单和复制内容不暴露凭据。
- 停止一个入口只停止该入口，不关闭共用 HTTP 监听、WebUI 或 host，也不影响另一个入口；同一数据域的所有操作复用唯一 host，不另启第二个 SQLite 所有者。

安装状态共用 PluginDelivery 的权威投影，显示“已安装，待重启并验证”，实际探针通过才显示可用；显式配置覆盖不能冒充新包已激活。本地 owner bootstrap 是管理页安装的前置，即使未启用外部入口也要通过受信启动器/终端交接短时一次性凭证并换取浏览器会话，不等待完整 I01.shared；临时 CLI owner 拒绝常驻 attach。配对、MCP 保存开关/启动约束、stdio 桥接与超时后保留管理通道按[四接口 RFC](../../requirements/0.1.x/control-admission-rfc.md)的 A/B 验收。纯 WebUI/serve 首版允许提示手动重启；host 不负责拉起自己。

## 必须先有的基础契约

以下是拟新增/扩展的语义，不是现有 API 名称；落点与 0.1.x 操作注册、事件、生命周期契约对齐，不扩大单一 Operations switch。

| 契约 | 最小内容与依赖 |
| --- | --- |
| HostSession | protocolVersion、instanceId/generation、ready/stopping 状态、capabilities；复用真实数据目录与 store lock；同一数据域二次启动复用唯一 host，按明确启动意图打开或聚焦对应入口；无可视化启动不隐式开窗 |
| 命令 | 显式 requestId 与响应；openView(route)、getStatus、prepareShutdown、commitShutdown；任务命令复用现有服务。断线重试需幂等或查询原结果，避免重复导入/翻译 |
| TaskCapabilities | 每任务 allowedActions、取消结果、可恢复性、进度/收尾阶段；导入、安装、翻译、导出分别声明；UI 不按格式名猜按钮 |
| Snapshot + Events | 摘要查询与细节查询分开；跨域事件独立注册和 disposer；带 host generation/状态 revision。遵循[状态同步边界](../../requirements/0.1.x/contracts.md#状态快照与订阅的同步边界)：先完成原子 barrier 的订阅就绪握手并缓冲，再取一致快照；重取期间保留订阅，断线/换代/溢出重新握手。持久事件重放可以延后 |
| UI Session / DraftJournal | viewId、docId/unitId、语言、基修订 ID、编辑版本、日志版本与持久化确认；退出/销毁前 flush，冲突只提示合并，不覆盖已接受修订 |
| WorkerLifecycle | busy lease、idle/starting/stopping 状态、停止 deadline、所有权/后代记录、回收结果；协议区分可重新启动的 idle stop 与最终 dispose |
| 本机控制边界 | UI 不拿系统 shell/任意进程权限；特权控制使用受限本机 IPC 或经能力令牌保护的窄接口；WebUI 继续同源。不得简单放宽现有 Origin 为任意 webview 来源 |

业务边界继续保持：入口无业务编排，凭据复用 DSH，Python 仅经侧车协议，导出只用冻结快照且不能翻译。桌面 UI 关闭不能触发业务数据删除或重新执行模型请求。

## 用户动作与故障语义

| 情况 | 建议行为与验收重点 |
| --- | --- |
| 点桌面窗口关闭 | 可选释放、隐藏或询问，默认值待定。释放前确认编辑安全，保存失败保持窗口并给出重试或明确放弃选择。隐藏保留 UI 占用，必须能恢复。两者均保留已受理后台任务 |
| 最小化 | 保留系统最小化，可恢复时可选最小化到托盘。停止不可见页面的图表、动画和细节订阅。最小化不暂停任务 |
| 退出托盘 | 先保证隐藏窗口仍可恢复，再移除图标。宿主、任务与其他入口继续运行 |
| 主动停止后台 | 先展示活动任务与退出影响。确认后按 HostControl 停止接收新业务，按各任务的恢复能力收尾，等待资源清理和存储释放。区分请求受理、登记释放与进程退出。托盘可保留并显示状态 |
| 退出 ivoraige／macOS ⌘Q | 默认完整退出，包含本应用窗口、托盘和当前数据域的后台服务。先保护编辑并走受控停止，受阻时保留管理入口。可设置为仅退出桌面应用 |
| 退出超时 | 不伪报成功或先释放 store lock；显示阻塞阶段，允许继续等待或明确强制退出。先终止本实例拥有的 worker 树，再结束 host；下次按 interrupted 状态恢复 |
| 暂停/恢复/取消 | 暂停可等待安全 checkpoint；恢复从已提交 checkpoint/同一 export snapshot 继续。取消是终态，已保存修订和产物保留；“重新执行”是新任务。不得承诺供应商已经执行而尚未落库的模型请求绝不重复 |
| UI 崩溃/重开 | host/任务继续；UI 重启取快照并恢复日志/位置，基修订变化时显示冲突。保证最后确认持久化的日志可恢复，定义 debounce 窗口内的最大可能损失；不靠 beforeunload 保证 |
| host 崩溃 | 控制层显示离线，等待旧进程退出与锁可安全获取再重启；任务按现有恢复规则暂停/失败，不自动重发。检测并清理本实例拥有的 worker，不能凭 PID 杀进程，需校验启动时间/实例归属 |
| Python/GPU 回收 | 默认低资源模式：无任务且超过候选 TTL 后结束 worker 会话，释放其 GPU context；忙时禁止回收。UI 关闭不等于 worker 必须停。外部共享模型服务不归本实例所有，不能随 host 退出杀掉；显存不可读记 unknown |

现有临时目录清理只保证可运行父进程的当前 session；父进程强杀/断电恢复需另定带所有权清单的回收规则，不扫描删除任意历史目录。三系统分别验证进程组/监管机制，不能把 Windows 的现有 taskkill 测试推广为三系统保证。

## 可执行的低成本性能验证方案

先写/批准测量口径，后续实施阶段才做探针；本轮未运行或安装任何框架。第一轮只用既有内核和 fixture、独立临时数据目录，不调用付费模型。之后每个候选架构只实现托盘、打开/销毁同一 WebUI 和状态订阅，不做完整桌面产品。

**固定条件与样本：**记录 commit、release 构建/运行时/WebView 版本、OS/CPU/RAM/GPU/电源模式与显示环境；固定一个空库和一个 1,000 单位的合成文档、相同 PDF 样例。各配置随机顺序运行 5 次，稳定 2 分钟后采样 10 分钟；1 Hz 记录内存/CPU/进程，另做低频采样对照排除采样器开销；恢复动作重复 30 次报告 p50/p95/max。故障动作在隔离夹具执行 10 次，泄漏测试做 100 次 UI 开关及 1 小时后台浸泡。

| 场景 | 比较对象/动作 | 必须报告 |
| --- | --- | --- |
| B0/B1 | 应用未启动；现有 launch --no-open（相同数据/组件配置） | 系统基线、host 树成本、无任务是否启动 Python |
| B2/B3 | 现有浏览器 UI 打开/关闭；候选仅托盘+host | 托盘增量；UI 关闭回落到后台状态的时间与余留进程 |
| U1/U2/U3 | UI 可见/最小化/关闭；空库与 1,000 单位 | 私有内存/驻留量、CPU、应用归因唤醒、订阅数、恢复至可编辑耗时 |
| J1 | fixture 长任务，分别打开/关闭 UI，完成后闲置 | 吞吐及进度准确性、任务后回落；不能把正常计算成本算成 idle |
| P1 | 未装 PDF、已装未调用、首次调用后空闲 | Python/后代与 GPU 归属；TTL=0/30/120 秒的释放和下一次任务延迟，选择有数据支撑的默认值 |
| R1 | 重开 UI、二次启动、睡眠唤醒、host 断线重连 | 单实例、快照一致、草稿确认版本、p95 恢复时间和重连唤醒 |
| F1 | 分别杀 renderer、托盘、host、worker；worker 生成孙进程；退出超时 | 是否丢任务/草稿、重启循环、取消与恢复终态、孤儿进程、端口/锁/当前 session 临时目录 |
| Q1 | 空闲退出、任务中退出、100 次开关 | 退出到零拥有进程的耗时，内存/句柄/进程数是否持续增长 |

**归因方法：**整个应用拥有的进程集合包含 host、托盘、renderer、WebView broker/GPU helper、Python、其后代及被重托管的进程。持续记录 PID+启动时间、父子关系和实例归属，不能只在退出时递归查 PPID。浏览器可能复用既有进程：对照用独立 profile/实例，并另记共享 OS WebView 服务的系统增量；既不漏算，也不将用户全部浏览器算给应用。

- 内存：Windows 报告 private bytes 和 working set；Linux 汇总 PSS 并辅报 RSS；macOS 报告 physical footprint 与 RSS。共享页导致 RSS 求和重复，禁止跨 OS 把不同指标作同一数字排名。[Linux proc 文档](https://docs.kernel.org/filesystems/proc.html) 定义 smaps_rollup/PSS。
- CPU：sum(进程 CPU 时间差)/墙钟时间，以 100%=一个逻辑核记录，同时保存机器核数。按 10 秒窗口统计，避免不同工具的全机百分比混淆。
- 唤醒：记录应用归因的定时器/等待到可运行事件与每秒次数；context switches 另列为代理指标，不能直接称为唤醒。Windows 可用已有 WPR/WPA 的 CPU/线程事件追踪；[Microsoft CPU Analysis](https://learn.microsoft.com/en-us/windows-hardware/test/wpt/cpu-analysis) 区分线程状态与上下文切换。macOS 用已有 Instruments 能源/线程跟踪；Linux 用已有 perf/调度追踪。工具缺失时标记未测并阻止“已通过完整性能验收”，不临时安装或修改系统。
- GPU：有真实 GPU 路径才运行该格；分进程显存可得时记录释放时间，否则报告未知与仍存活 worker，不能报 0。资源回收以拥有进程退出为硬证据之一，实际 GPU 驱动回收单独观察。
- 产物：每轮输出 manifest.json、processes.csv、samples.csv、actions.jsonl、对应原始 trace 和汇总；记录不可测项、异常和测试数据版本，报告数值而非截图结论。

**行为保护与建议测量参考：** 第 1 项按实际能力适用；第 2–5 项的数值用于建立可比较基线，不是各平台的统一放行条件或性能承诺。

1. 行为保护：仅后台时没有本应用 renderer；未使用 PDF 时不常驻 Python/GPU 业务 worker；启动就绪探针可短暂握手并及时退出，不初始化 GPU；菜单不启动 UI；退出或故障清理 deadline 后零拥有孤儿；关闭 UI 不改变任务语义；已确认日志可恢复。
2. 托盘+host 空闲相对同配置 host-only：增量私有内存预算 30 MiB，作为初始建议；依据固定条件实测合理复审并记录平台差异、调整原因与对照结果，不能仅为通过验收而放宽；没有意外的定时全量查询。全树空闲平均 CPU ≤0.2% 单核，10 秒窗口 p95 ≤1%；新增应用归因唤醒平均 ≤1 次/秒。跨 OS 使用各自规定内存口径验收，不假装数值等价。
3. UI 关闭后 5 秒内回到同阶段后台基线+10 MiB；100 次循环后不单调增长且末态仍在该范围。已触发 PDF 的状态须等到 TTL/回收结束再与“已回收 worker”基线比较。
4. 托盘菜单响应 p95 ≤100 ms；host 已运行的 UI 重开到恢复位置且能编辑 p95 ≤2 s，冷启动单列并以 ≤5 s 为初始目标。输入数据和参考硬件固定。
5. 正常退出目标 ≤5 s；忙任务/异常 worker 的收尾 deadline 初设 15 s，超时必须明确报告并保留管理通道，提供继续等待/明确强退选择，不自动强退；15 s 仅为测量初值，控制/操作/任务层贯穿同一剩余预算，不把它当已经保证的数据安全上限。GPU 释放目标在 worker 退出后 5 s 内观测回落，平台无法归因则该格待验收。

## 任务拆分与三系统验收

本节保留桌面输入的拆分名称，映射为：D1 → D01、W1 → D02、W2 → D03、P1 测量 → D04、D2/D3 → D05。以下顺序表不是另一份执行状态表；P1 测量也不是基础链 P01。

| 顺序 | 工作包 | 完成条件/依赖 |
| --- | --- | --- |
| D1 基础依赖 | 和主规划统一 HostSession、操作注册、跨域事件、TaskCapabilities、shutdown/drain、WorkerLifecycle | 文档+契约 fixture，包含断线、缺件、任务取消恢复；先于桌面壳 |
| W1 可并行 | WebUI 草稿日志/恢复、路由与窗口位置、close/flush 握手、配置表单敏感字段处理 | 未保存正文可恢复；凭据不落草稿；并发修订不会静默覆盖 |
| W2 可并行 | 拆 API/session 客户端与页面；事件定向失效、列表分页/虚拟化、不可见订阅停止 | 同一 WebUI 可在浏览器及候选 UI 使用，关闭页面后无 listeners/timers 泄漏 |
| P1 测量 | host-only/browser 基线和上述统一采集格式、故障夹具 | 先得到数值再选 TTL/预算；采样器自身开销有对照 |
| D2 桌面探针 | 原生托盘/菜单、按需 UI、单实例、会话/worker 监管 | 以 Tauri 3 为目标分别验证最小窗口与独立托盘；窗口从 Wry 起步，按同一协议分别记录实际依赖、进程与资源，实测后确定分包和进程边界 |
| D3 集成验收 | 关闭/退出/任务/草稿/崩溃矩阵，发布构建复测 | 按实际目标平台与声明范围出证据，不把未测平台写成已支持 |

分阶段可先在已有验证资源较多的 Windows 完成基线与探针，再做 macOS、Linux 原生验收；三平台共享内核契约测试从 D1 开始。Linux 验收需注明桌面环境、X11/Wayland、托盘宿主是否可用；托盘不可用时保留可访问窗口/退出入口，不能关闭后让用户找不到进程。macOS 要单测关闭最后窗口与 Quit 区别。三系统内核 CI 通过不能替代原生托盘、进程回收或 GPU 验收。

登录自启默认关闭。[更新偏好](desktop-lifecycle.md#更新下载安装与提醒)区分自动下载、手动或下次启动安装、及时提醒和 Windows 系统通知。[三端安装与维护](installation.md)单独验收安装器、签名及升级。延后系统服务安装、多窗口多实例、文件管理器右键集成、复杂通知、常驻 Python/GPU 预热、跨机控制，以及无证据的全插件热卸载。常规安装包含托盘，工作台可选，npm 用户无需安装图形入口。

待测选择包括托盘分包与进程边界、worker TTL、平台资源预算与真实 GPU 回收；命令、草稿和退出 API 仍由 D01 契约探针收口。没有性能实测数据，不能把建议门槛写成现有产品保证。
