# 0.1.x 内部宿主通信与发行判据

同一用户、同一数据目录只有一个合法写入者。命令行、stdio MCP、浏览器、桌面和托盘可以同时存在，前端只拥有各自的视图或会话。关闭窗口不转移任务所有权。系统托盘可以独立运行，观察不到可信宿主时保留不确定状态。

## 对照的源码

最初对照 `bd02f64cd2659b6d6028208b77590c4eee340f6e`，本次集成基线为 [main 合入 #125](https://github.com/KongouAirlines/ivoraige/commit/e52415717ac02087032815935505ba7c77ba79fc) `e52415717ac02087032815935505ba7c77ba79fc`。两者下述旧宿主、权限、锁、启动与 HTTP 文件相同。新路径的链接固定在选装入口提交 `1c66b34de8eab0adddd6c1d89a33df39b9aefb35`。在登记文件同时撤销、补译错误和跨窗编辑时的补充回归见[入口记录](entry-controls-0.1.x.md)。

| 场景 | 集成前的调用路径 | 保留的约束 |
| --- | --- | --- |
| 用户与目录 | [`src/host-domain.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-domain.mjs#L37-L76) 选择用户登记根。[登记互斥](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-domain.mjs#L225-L304)和[目录与登记复核](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-domain.mjs#L389-L437)保护域、存储身份和迁移操作。 | Windows 使用 LOCALAPPDATA，macOS 使用 Library/Application Support，Linux 优先 XDG_STATE_HOME，再选 ~/.local/state。目录别名按真实文件身份复核。知道登记路径不代表拥有写权限。 |
| 写入与启动 | [`src/store-lock.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/store-lock.mjs#L6-L61) 用单独的 SQLite 锁库和 `BEGIN IMMEDIATE` 排他。[`src/host-bootstrap.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-bootstrap.mjs#L81-L162) 装配生命周期。 | 短期登记互斥不替代写入租约。临时 CLI 可独立工作，已有常驻宿主时附加。并发争用只能复用、等待或明确报忙。 |
| Windows 私有文件 | [`src/host-permissions.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-permissions.mjs#L10-L22) 调用 [`src/host-windows-acl.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-windows-acl.mjs#L27-L135)。[助手启动](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-windows-acl.mjs#L154-L207)从系统路径运行 Windows PowerShell。 | 保留祖先、所有者、访问控制、重解析点、私有创建及写穿替换检查。可省去助手的启动、脚本解析、管道编码与回收。 |
| Windows 传输 | [`src/host-windows-pipe.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-windows-pipe.mjs#L22-L44) 启动另一个脚本进程并装入 [`src/windows/HostPipe.cs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/windows/HostPipe.cs#L63-L130)。[服务端连接与转发](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/windows/HostPipe.cs#L207-L267)承担本机管道和进程间中继。 | 保留本地限制、私有 DACL、两端用户和对端进程核验、能力凭据及代次校验。去掉运行时 C# 编译与助手中转。 |
| macOS 和 Linux | [`src/host-permissions.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-permissions.mjs#L24-L59)、[私有文件](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-permissions.mjs#L91-L112)和 [`src/host-socket-directory.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-socket-directory.mjs#L12-L44)。 | 各自检查 UID、模式位、可信祖先和 Unix 域套接字。目录 0700，私有文件和套接字 0600。macOS 优先可核验的用户临时目录，Linux 优先受保护的 XDG_RUNTIME_DIR。路径过长或不可用时检查短的私有主目录路径，必要时在临时目录建随机私有叶目录。 |
| 发现与配对 | [`src/launch.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/launch.mjs#L73-L123)、[端点发布](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-transport.mjs#L369-L404)、[本机调度](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-transport.mjs#L459-L512)和[连接与附加](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/host-transport.mjs#L560-L609)。 | 读取登记、核对身份、附加到当前 owner、请求浏览器配对凭据是不同操作。托盘查看摘要不需要工作台、浏览器会话或完整业务能力。 |
| 已建立的请求 | [HTTP 路由与鉴权](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/http.mjs#L292-L365)和[业务入口](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/src/http.mjs#L377-L385)。 | 浏览器通过已配对的 HTTP 会话访问宿主。HTTP MCP 使用其自身的请求授权与会话。stdio MCP 按需通过本机通道代理。没有证据表明每次浏览器或 HTTP MCP 请求都启动 PowerShell。 |

## 成本与选择

[#129 原托盘测量](https://github.com/KongouAirlines/ivoraige/blob/53ca454c95a56067819af8a76aca8f110f999d0a/docs/plan/0.1.x/evidence/tray-status-0.1.x.md#L35-L50)记录了纯图标的私有提交约 1.7 MiB。另一次现场冷查询短时有约 91 MiB 的 Node 和两个各约 63 MiB 的 Windows PowerShell，合计约 217 MiB，约 1.5 秒。这个单例没有与本次 Job 峰值统一采样口径。已鉴权后构造或读取摘要只需约 1–2 ms，不能当作端到端冷查询。[`tray/bridge.mjs`](https://github.com/KongouAirlines/ivoraige/blob/53ca454c95a56067819af8a76aca8f110f999d0a/tray/bridge.mjs#L73-L105) 和 [`src/host-bootstrap.mjs`](https://github.com/KongouAirlines/ivoraige/blob/53ca454c95a56067819af8a76aca8f110f999d0a/src/host-bootstrap.mjs#L234-L260) 已经有事件提示和有限统计。优化重点是发现与进程边界，避免每次刷新另起 Node 和助手，并继续用已提交的索引计数。

微软的 [KB5137172](https://support.microsoft.com/en-us/servicing/os/windows/docs/2026/11/kb5137172-windows-powershell-5-1-deprecation) 已说明 Windows PowerShell 5.1 弃用及未来移除计划，下一代新装按需功能默认开启，尚未给出移除日。当前投入的依据是可测成本、受支持系统的可安装性和测试维护量。强制用户另外安装 PowerShell 7 仍保留脚本依赖。

| 实现取舍 | 能解决什么 | 尚需承担什么 |
| --- | --- | --- |
| 按原边界改成一个预编译 EXE | 移除 PowerShell 与动态编译，故障隔离清晰。低频单次动作可用。 | 每个短命客户端仍可能创建进程。常驻复用则另需版本协商、进程监管、私有双向通道、取消和退出后回收。终止助手或超时无法证明写入完成，更不能据此提前放锁。直接托盘还要实现独立观察。 |
| 仅给 Node 添加原生接口 | 在现有宿主内完成权限及管道操作，可把真实完成与取消交回同一调用者。 | 若仍以脚本桥接每次观察，冷态 Node 的装载成本还在。还需分发架构匹配的模块，保证失配时明确拒绝。 |
| 本次采用共享契约、分平台传输、原生只读托盘 | [Node-API 文件与管道绑定](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/native/windows/addon.cpp#L84-L142)和 [托盘直接查询](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/native/windows/observer.h#L402-L467)复用 Win32 校验。跨端共用发现、请求、生命周期、退出和维护规则。 | 进程内代码的内存错误会影响宿主。保持原生接口小，验证释放、取消、分发和二进制一致性。托盘独立解析部分登记与协议，须用同一批正常和拒绝样本与 JS 对照。 |
| 全部入口经 HTTP 或独立桌面服务 | 可复用部分业务路由。 | 无界面和无 HTTP 的运行方式仍需本地仲裁。开放监听、浏览器授权、管理动作及启动前发现不能混为一个权限。将桌面引入核心安装也违背分开选装。 |

Windows 当前有 Win32 托盘和可验证的 MSVC 构建。选用 C++ 共用文件、身份和管道实现，Node 侧使用 Node-API 8，托盘直接编译所需部分。另一门语言可重做相同边界，需重新验证跨语言调用、异步所有权、二进制分发和实际安装包。若后续需进程级故障隔离、支持新的架构，或有经实测成本更低且包含同等身份保证的原生客户端，再比较独立助手与其他语言。首轮 Windows 发布范围为 x64。

Cordis 保留在宿主装配、服务注册和排空边界。Tauri/Wry 负责可选窗口及其销毁。核心启动、写入租约、摘要和无界面安装均独立可验。若 Cordis 的真实关闭接口能覆盖停止接入、在途工作和异步清理顺序，可缩减适配。若 Tauri 具备已验证的原生关窗拦截、单实例转发、无 WebView 驻留及对应打包行为，再调整壳层。没有把任何候选 API 或稳定日期写成先决条件。

## 入口交给宿主的操作

1. **看状态**。[只读候选](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-domain.mjs#L419-L453)检查登记、未完成意图及真实存储身份。[只读观察](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-client.mjs#L126-L159)不打开业务库，不建锁库，不起后台。无候选、临时持有、未知、就绪分别呈现。请求绑定域、登记、代次与请求号，核验结束再复查候选。只显示阶段、运行和排队数、HTTP MCP 可用性与开关。原生状态不带文档、标题、凭据、URL 或模型配置。事件与进程信号只触发复核。空闲无定时查询，合并连续提示，未验证、过期或被替代的结果不开放控制。
2. **启动、附加与配对**。[首次仲裁](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-bootstrap.mjs#L42-L85)先尝试复用，竞争者只在实际获锁后才可接管。短时竞争可等待发布，超时不能证明旧进程不存在。[发现期限与配对](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-client.mjs#L58-L123)把登记检查、握手、配置匹配和代次复核纳入一个只读期限。已核验的常驻配置可以供桌面或 Web 采用，不能无声地更换已有写入者配置。启动参数只选择起始视图。CLI 无须托盘，托盘也不需要打开工作台。用户选择启动后台或打开视图才触发启动链。
3. **执行业务与变更入口**。[鉴权与调度](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-transport.mjs#L506-L583)验证版本、能力、代次及动作。业务经宿主操作目录。[本机 MCP 设置](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-shell.mjs#L29-L60)仅向已配对且仍就绪的代次发送一个确定值，经与设置页相同的写入闸门。丢应答后只回读同一代次和 PID，读到期望值也不能据此归因。控制权限不由 HTTP MCP 客户端或业务数据授予。
4. **取消、停机和回执**。[管道身份](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/native/windows/pipe.h#L74-L126)与 [重叠 I/O](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/native/windows/addon.cpp#L226-L295)区分请求取消与底层操作完成。关闭会请求取消，原生缓冲、句柄保持到操作实际结束。[文件操作](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-windows-acl.mjs#L4-L16)按真实完成结算。[先关接入再排空](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-bootstrap.mjs#L116-L143)覆盖在途接纳、任务、组件、资源及存储，完成后方可释放写入租约。[等待式退出](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-client.mjs#L195-L239)绑定进程随机数、代次、请求与操作，分别报告受理、物理退出、写锁已释放、同次清理回执。Windows 固定进程句柄。[Unix 退出观察](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-process.mjs#L9-L31)只把已确认的 ESRCH 作为进程消失证据。迟到、残缺或另一代次的结果不证明本次成功，禁止自动重放写请求。
5. **关闭和重开**。默认关窗释放窗口与 WebView，任务归后台。最小化仍保留视图。仅退桌面不退托盘或宿主，仅退托盘不影响另外两者。停止后台保留独立图标。完整退出先取得未保存编辑的明确处置，再关闭视图、受控停止同一宿主，最后处理托盘。用户取消、写操作未完成或宿主证明不足时保留可恢复路径。这些是产品组合的语义，登录偏好、原生确认和完整退出菜单由后面的产品分支接线。任务连续性的判据是同一任务和一次模型调用，单看页面重开不够。
6. **升级和回退**。[维护事务](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-maintenance.mjs#L39-L111)在下载准备前固定选择，随后取得真正的存储租约，检查是否已发布、存储身份、登记和代次变化，持锁跨过版本指针提交及必要补偿。检查成功只说明当时可用。每个版本独立目录与新进程，旧版仍被映射时不原地覆盖。旧版不认识新版存储格式时需要相容性判定及可恢复备份，回退二进制不能替代数据恢复。

## 七个依赖步骤

| 顺序 | 交付与可单独复核的证据 |
| --- | --- |
| [#130](https://github.com/KongouAirlines/ivoraige/pull/130) | [Windows 私有文件、Node-API 与管道](host-native-0.1.x.md)。[原生文件操作](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/native/windows/private-files.h#L345-L384)和[固定构建输入](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/scripts/build-windows-host.mjs#L46-L126)取代脚本。 |
| [#131](https://github.com/KongouAirlines/ivoraige/pull/131) | [发现与退出](host-controller-0.1.x.md)。同一套只读、附加、等待退出和错误语义服务 CLI 与动作桥。 |
| [#132](https://github.com/KongouAirlines/ivoraige/pull/132) | [未保存导航保护](navigation-guard-0.1.x.md)。先验证路由、历史与离开，再接实际窗口。 |
| [#133](https://github.com/KongouAirlines/ivoraige/pull/133) | [原生观察](tray-observer-0.1.x.md)。[限时查询与结果投影](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/native/windows/observer.h#L307-L399)、消息合并、代次替换和进程回收。 |
| [#134](https://github.com/KongouAirlines/ivoraige/pull/134) | [维护互斥与安装档案](host-maintenance-0.1.x.md)。并发五入口、映射中的文件与版本切换。 |
| [#135](https://github.com/KongouAirlines/ivoraige/pull/135) | [桌面会话](shell-session-0.1.x.md)。共用目录和配对代次，设置在途保护，关闭后任务继续。 |
| [#136](https://github.com/KongouAirlines/ivoraige/pull/136) | [启动器、原生动作和成品验证](entry-controls-0.1.x.md)。[托盘动作与回读](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/tray/main.cpp#L174-L278)复用受保护的控制链。 |

原始 npm 和便携入口参见 [`scripts/pack-npm.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/scripts/pack-npm.mjs#L8-L31)、[`scripts/build-distribution.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/scripts/build-distribution.mjs#L51-L99)、[`scripts/smoke-package.mjs`](https://github.com/KongouAirlines/ivoraige/blob/e52415717ac02087032815935505ba7c77ba79fc/scripts/smoke-package.mjs#L117-L174)。现在 [产物清单](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-artifacts.mjs#L1-L24)只分发必要的选装启动代码，Windows 随包提供模块。[目标机检查](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/scripts/run-sandbox-acceptance.mjs#L88-L128)记录工具存在情况。开发机可使用 MSVC、Windows SDK 和测试专用探针，最终安装与运行不得要求现场编译。

## 与另外三个产品分支的界面

对比固定在下表的头部提交。统计用来标明检查过的差异范围。各分支含共用祖先、截图和测试，不能把行数直接换算为剩余工时，也不能把整条旧分支再合入一次。

| 分支与核对的增量 | 保留的产品工作 | 合入时移除或替换的重叠实现 |
| --- | --- | --- |
| #128 `b0fac9452f97daadf4bdd090c64fcc45515c60c0`。整份 PR 涉及 34 个文件，单看[f1b59f89 至 b0fac945](https://github.com/KongouAirlines/ivoraige/compare/f1b59f89e62f205bf08ac8cac59a8728fd31d9b4...b0fac9452f97daadf4bdd090c64fcc45515c60c0)就有 19 个文件，+428/−33。 | [窗口意图与退出](https://github.com/KongouAirlines/ivoraige/blob/b0fac9452f97daadf4bdd090c64fcc45515c60c0/desktop/src/main.rs#L176-L300)、[单实例](https://github.com/KongouAirlines/ivoraige/blob/b0fac9452f97daadf4bdd090c64fcc45515c60c0/desktop/src/instance.rs#L19-L91)、[登录和菜单](https://github.com/KongouAirlines/ivoraige/blob/b0fac9452f97daadf4bdd090c64fcc45515c60c0/tray/main.cpp#L171-L361)、[图形偏好](https://github.com/KongouAirlines/ivoraige/blob/b0fac9452f97daadf4bdd090c64fcc45515c60c0/web/general-settings.jsx#L33-L70)。保留首次图形选择、后台可选的纯托盘、登录开关、单实例转发、最小化隐藏、确认与完整退出，以及真实窗口驱动。 | 沿用 [同目录键](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-notification.mjs#L11-L39) 和 [同代次停止](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-shell.mjs#L11-L24)。不能让旧窗口停新进程。关窗前先按编辑和排队写入结果决定。接入单实例后，窗口探针要识别原进程及转发结果，不能只等第二个进程的窗口。 |
| #129 `53ca454c95a56067819af8a76aca8f110f999d0a`。整份 PR 涉及 30 个文件。[f8c2600e 至 53ca454c](https://github.com/KongouAirlines/ivoraige/compare/f8c2600e235728c561518b3b2394c1ad42dc4a45...53ca454c95a56067819af8a76aca8f110f999d0a)涉及 26 个文件，+706/−90。 | [品牌与状态图标](https://github.com/KongouAirlines/ivoraige/blob/53ca454c95a56067819af8a76aca8f110f999d0a/tray/icon.h#L16-L109)、[菜单、悬停与 Explorer 恢复](https://github.com/KongouAirlines/ivoraige/blob/53ca454c95a56067819af8a76aca8f110f999d0a/tray/main.cpp#L490-L610)和[缩放、状态与交互](https://github.com/KongouAirlines/ivoraige/blob/53ca454c95a56067819af8a76aca8f110f999d0a/docs/plan/0.1.x/evidence/tray-status-0.1.x.md#L7-L22)。保留视觉、DPI、失效样式、可用操作、检查时间和真实交互测试。 | 原分支已有约 450 ms 提示合并，空闲不轮询。新实现合并为 250 ms，直接调用受限摘要。删除短时状态桥、重复 `shellStatus`、旧管道通知和另一路统计，沿用 [已提交状态通知](https://github.com/KongouAirlines/ivoraige/blob/1c66b34de8eab0adddd6c1d89a33df39b9aefb35/src/host-notification.mjs#L40-L65) 和确定值 MCP 操作。保留手动刷新与漏通知复核。 |
| #127 `78f1c39285515f6951b2d3a7b3345e429de781c1`。[cf0b4cb1 至 78f1c392](https://github.com/KongouAirlines/ivoraige/compare/cf0b4cb1d1fb329b4f00bbfcfef42547d50537fc...78f1c39285515f6951b2d3a7b3345e429de781c1)涉及 31 个文件，+969/−29。该基点与本表 #129 头部不同。 | [渠道构建](https://github.com/KongouAirlines/ivoraige/blob/78f1c39285515f6951b2d3a7b3345e429de781c1/scripts/build-managed-update.mjs#L11-L47)、[验签、下载与选择](https://github.com/KongouAirlines/ivoraige/blob/78f1c39285515f6951b2d3a7b3345e429de781c1/src/shell-updates.mjs#L20-L224)、[用户提示](https://github.com/KongouAirlines/ivoraige/blob/78f1c39285515f6951b2d3a7b3345e429de781c1/web/update-notice.jsx#L6-L74)和[本地演练](https://github.com/KongouAirlines/ivoraige/blob/78f1c39285515f6951b2d3a7b3345e429de781c1/test/native/managed-update.mjs#L11-L47)。保留安装、可选组件、信任根、渠道、自动下载、通知和真正的回退入口。 | 两次 `canActivate` 之间及检查后仍可能启动宿主。激活与补偿均置于 `prepareHostMaintenance` 返回的单次回调，持有存储锁直到提交结束。不在登记锁下下载，也不在长期运行的更新器中加载另一版本的原生模块。只有 `previous` 指针尚不能为用户提供可验证回退。 |

三个分支均有独立的用户交互、测试或发布责任。推荐在宿主系列之上依次接入 #128、#129、#127。合并时按上述边界取舍，避免恢复脚本依赖、重复发布通知或使用旧的关停捷径。[隔离组合验证](host-maintenance-0.1.x.md#与现有产品分支联测)已经覆盖关窗与重开、最小化、同一任务、一次模型请求和测试渠道的版本切换。测试密钥和本地指针不代表正式发布。

## 发行门槛与复测目标

**发行门槛**

- 真正没有 Windows PowerShell 5.1 和 PowerShell 7 的 Windows x64 普通用户离线环境。分别核对干净标签、发布归档和二进制摘要。构建机与目标机分开。目标机无编译工具需求，npm 需受支持的 Node 及可离线获得的完整依赖，便携包使用内置运行时。覆盖初装、再次安装、只有核心、Web、选装桌面与独立托盘，执行安装后的真实命令。核对签名、渠道、更新、失败补偿与回退后资料可读性。完整 PDF 组件另验。
- 登录只起托盘、查空目录、跨目录、不同账户和会话、私有权限异常、旧登记、崩溃重启、迟到回执与旧客户端。证明不能串域、不能越权、没有第二写入者。对未完成的原生写入、排空和维护提交保持真实锁。验证不同版本间的兼容或明确拒绝。
- 以真实窗口核对未保存、正在保存、用户取消、窗口资源释放、最小化、重开和退出组合。通过 HTTP 读取原任务，核对模型请求次数及其持久结果。正式菜单、Explorer 恢复和各视觉缩放仍需产品集成版复测。
- macOS 与 Linux 各自使用原生 runner 的 CLI、stdio MCP、HTTP MCP、已配对 Web、权限、套接字、退出和 npm 安装回归。若发布对应桌面和托盘，另验实际系统壳、签名与安装，不用 Windows 的结果替代。

**测量目标**

分开记录冷、暖、未登记、已运行与未知状态的 p50、p95、极值、进程树、私有提交、句柄、空闲唤醒、取消回收与长时漂移。纯托盘观察不创建子进程、不写业务数据是行为要求。某台机器的毫秒或 MiB 样本不是跨机器承诺。[本次短测](entry-controls-0.1.x.md#时延内存和取消)的冷查询 p95 为 78.054 / 91.066 ms，分别对应无宿主和已有宿主。300 次常驻刷新与独立管道压力试验给出复测基线，后续仍需长时间驻留与外部负载数据。
