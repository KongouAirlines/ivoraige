# 0.1.x HostControl@1：首个接口设计切片

状态：**候选契约 1.0，部分实现分支待集成，未发布 API**。日期：2026-11-09。

A1 域/会话基础、A2 生命周期协调及 A3 owner 入口已有草稿实现；当前支持和未完成门禁见[入口证据](../../plan/0.1.x/evidence/host-owner-entries.md)。下文候选要求不是全部已验收行为，尤其 Windows 独立普通账户/完全非提权验收、强退、完整恢复和持久 MCP 开关。原生 pipe 身份与安装包运行已有固定 head 的实测，见该证据。

依据：[四接口 RFC](control-admission-rfc.md)、[D01](../../plan/0.1.x/packages/desktop.md#d01) 与 P04。源码核对固定在 [PR #70 合并提交 978d947](https://github.com/KongouAirlines/ivoraige/commit/978d9471fcc87857f4ca84da1ece6d169ee60a2b)。本切片固定 A 的候选方法、数据形状、所有权和验收顺序，供后续实现 PR 逐项启用。B 的安装和 C 的文本受理仅声明接点，不顺带实现；ADR-0003 的运行时迁移门禁继续有效。

## 1. 首轮设计结论

1. 所有能打开持久 store 的路径先走同一个本机 bootstrap。客户端 attach 不持有数据库锁，不拥有宿主退出权。
2. HostControl 与 P04 共用一个 generation；drain 关业务受理，不关管理通道；退出分阶段推进，超时/失败可以继续原操作。
3. 域登记和本地 owner 会话先于管理页上线。未完成授权收口前不能开放组件安装、匿名 MCP、私有事件或产物旁路。
4. 本次交付机器 schema、正反例和实现拆分。schema 只验证数据形状，不能证明锁、授权、持久化或退出正确。

## 2. 当前源码与最小改动边界

本表记录设计起点 `978d947` 的源码与改动落点，不是 A3 已实现状态；当前分支行为以[入口证据](../../plan/0.1.x/evidence/host-owner-entries.md)为准。

| 当前证据 | 设计要求与落点 |
| --- | --- |
| `src/launch.mjs:23–50` 用 instance.json 的 id 探测；`src/cli.mjs:275–288,307–313` 独立 createApp | 新 `host-bootstrap.mjs` 统一发现、域核对、锁和启动；launch/CLI/serve/stdio 仅适配参数与输出 |
| `src/store-lock.mjs:24–64` 对规范路径的 `.owner.sqlite` 执行 BEGIN IMMEDIATE；拒绝硬链接，排除网络文件系统保证 | 复用该独占机制，不把 PID/登记/HTTP 成功当锁。保留本地磁盘限制和硬链接拒绝 |
| `src/entry-events.mjs:145` 与 launch 各自生成 ID | bootstrap 生成一次 generation，作为内部构造参数交给 EntryEvents；附加客户端不换代 |
| `launch.close()` 先关 HTTP、删发现记录，再 dispose；失败 promise 被记住 | 由 HostControl 管理关闭阶段；只缓存进行中的尝试，失败后允许同一 operation 重试 |
| `src/app.mjs:155–175` 先关入口；后段收尾异常仍可尝试释锁并标 disposed | 分开停止业务、等待持有者、存储销毁、最终释锁；必要阶段未完成不能推进到释锁 |
| `src/operation-catalog.mjs:150–174` 每次创建固定 30 秒预算；`src/tasks.mjs:610–675` 无传入 deadline | 向现有服务传同一个单调时钟剩余预算；收尾失败保留必要 job 观察与重试能力 |
| `src/http.mjs:189–208,321–340` close 使所有路由失效；Host/Origin 不是身份 | 管理路由由 bootstrap/control owner 持有，生命周期长于业务路由及 DSH；owner 会话与旧旁路一起迁移 |

保留 Records、Tasks、DSH storage/jobs、P04 catalog 和事件桥。增加的协调代码不执行翻译、不调度第二任务队列、不复制 DSH 配置解析。`createApp({store})` 的嵌入式调用也必须走统一持锁路径；内部已取得锁的组合函数不向公共参数暴露 `skipLock`/任意 lease。无 store 的能力探针继续可用。

bootstrap 只取得一次 store lease，并将它交给同一长寿命 host 组合对象，不能再调用会自行取锁的公共 createApp。元数据阶段使用最小 DSH storage context，首选继续扩装同一 context；若固定 pin 必须另建 context，须在仍持该 lease 时先确认元数据 context 完全关闭，再装业务 context，不能双开写者。阶段失败保留可核验的登记意图；关闭失败时保留 lease 与诊断，不用新 context 越过失败。

## 3. 边界、身份与版本

### 3.1 三层所有者

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| 本机启动控制器 | 将用户本机选项解析为域引用；验证本机 owner；启动/附加、离线诊断恢复、平台退出确认 | 不代理业务模型调用、不按 PID 猜测身份 |
| host 内 HostControl | 生命周期状态、业务受理闸门、同一退出操作、残留资源、受保护管理会话 | 不自我重启、不自行确认强退、不替代任务持久状态 |
| 入口/客户端 | 协议映射、同源 WebUI 会话、视图同步、断线提示 | 不能凭 JSON 声明 owner、不能因关窗退出 host |

常驻 `resident` 与一次性 `ephemeral` 是 owner lifetime。只有创建临时 owner 的本地调用会话可用它执行本次 CLI；其他 CLI、托盘、WebUI 和 stdio 均拒绝 attach 临时 owner，返回 `CONFLICT/temporary-owner`。临时 owner 不升级常驻、不签发浏览器会话。CLI attach 常驻 owner 后结束只关闭自身连接。

### 3.2 版本和 JSON 边界

- 候选标识为 `interfaceVersion: "HostControl@1"`、`minor: 0`。不修改 `API_VERSION: "2.0"`、external.v1、Record/Snapshot 或 sidecar 版本。
- v1.0 只接受 minor 0；未来 minor 通过 start/attach 返回的 `supportedMinors` 显式选择。未知 major/minor 在副作用前以 `PRECONDITION_FAILED/interface-version-unsupported` 拒绝，不能冒充参数已成功忽略。
- 请求字段严格；响应容忍新增字段。未知状态显示“状态未知”，不能推断 ready。`requestId` 仅关联诊断，不是幂等键。
- 连接后所有动作含 `expectedGeneration`。认证和归属先于对象存在性/状态披露；generation 不符返回 `CONFLICT/stale-generation`，不自动切到新宿主。
- `dataDomainRef` 是持久域 ID，不能传路径。首次新库先由本机 `resolveLocalSelection(startupOptions)` 完成安全初始化，得到域 ID；路径只存在于本机 CLI 参数与受保护诊断中。在线写入不能改绑数据域。
- 通用 HostControl Request 不包含 principal、grant、owner 标志或秘密；这些从受保护控制连接/浏览器会话带外提供。OwnerIPC 有独立的 `OwnerIPCRequest` 帧，Windows `capability` 只用于该本机帧的代际认证，不进入通用 Request、HTTP 或 MCP。

候选 [JSON Schema](schemas/host-control-v1.schema.json) 的 `$defs` 分别提供 Request、OwnerIPCRequest、OwnerIPCFrame、ErrorResponse、State、Accepted、Attached、ControlOperation 与 RecoveryRequest。使用请求 schema 的前提是已通过版本和传输大小检查；实现层必须在自动测试中对照同一批 Request/OwnerIPCRequest fixture，不能把文档 fixture 当服务器。schema 不能证明认证、锁或恢复语义。

通用 HostControl 成功响应共用 `apiVersion, interfaceVersion, minor, requestId`；state/operation 查询分别包为 `{ ..., state: State }` 和 `{ ..., operation: ControlOperation }`，Accepted 返回 `accepted, generation, operationId`，Attached 返回 `reused, dataDomainRef, generation, supportedMinors, state`。OwnerIPC 响应另用 §4 的 `ok/result` 帧，不把通用成功响应字段误加到帧上。Attached 的外层与 State 的域/generation 必须相同，这类跨字段关系由语义测试补验。ownerBootstrap 与强退 challenge 的秘密响应在传输实现时单列内存-only schema，本轮 fixture 不包含它们；这三个管理动作的请求已定候选形状，不表示其响应/OS 接线已冻结。

## 4. 方法与传输映射

| 动作 | 参数与输出 | 允许的边界 |
| --- | --- | --- |
| `start` | 域 ID、resident/ephemeral；返回 Attached（reused、generation、支持版本、state） | 受信本机控制器；只由 launch/serve 创建常驻，业务 CLI 可创建临时 |
| `attach` | 域 ID、所需 lifetime；不启动进程；返回 Attached | 受信本机控制器；stdio 首版只 attach 常驻，缺席提示先运行 launch/serve |
| `state` | expectedGeneration；返回 State | OS owner 控制通道或已配对浏览器；业务令牌不允许 |
| `drain` | expectedGeneration、budgetMs；返回 Accepted | 同上；拒绝新业务并等待安全边界，不自动退出 |
| `exit` | expectedGeneration、budgetMs；返回 Accepted | 同上；复用/推进原 drain 到退出 |
| `operation` | expectedGeneration、operationId；返回 ControlOperation | 同上；不读取已销毁的任务服务 |
| `ownerBootstrap` | expectedGeneration；返回内存中的一次性凭证与已绑定 WebUI origin | 仅受信本机常驻连接；不可从 HTTP 自签发 |
| `prepareForceExit` | expectedGeneration、operationId；返回短时 challenge 和风险摘要 | 仅受信本机控制器 |
| `forceExit` | expectedGeneration、operationId、challengeId、acknowledgeUnknownOutcome=true | 仅受信本机控制器在显示风险并得到明确确认后 |

`start` 与 `attach` 都须核对域登记、实际 store/owner 配置和已认证握手。锁忙且握手不可核实时返回 `CONFLICT/owner-unreachable`，不删除锁或发现记录。start 竞争失败者释放登记锁后有界等待、重查；等待耗尽返回冲突。`attach` 没有已验证 owner 且锁空闲时为 NOT_FOUND。

只有握手中的 storeOwnership=held 才可作为当前 owner 返回。对活跃库附加不能为核对元数据反复整库备份；只读发现和附加使用同一次受信本机握手核对 `registrationId`、域 ID 和 generation，前后重验文件身份、登记与迁移意图。此路径不创建目录、SQLite 锁文件或数据库，也不加载 DSH。显式诊断和恢复仍可在取得独占 store lease 后核对持久元数据。未提供或不匹配的登记证明必须拒绝，三端验证预算均为 5 秒；超时不返回未经验证的候选。OwnerIPC attach 响应可增加 `registrationId`，生产 owner 提供它，严格附加客户端必须核对；只带旧握手形状的 owner 在需要该证明时安全拒绝。业务并发上限须低于总连接上限，为管理查询/退出预留容量；未完成握手同样有界等待。released 的旧 generation 只接受原操作的查询/最终清理，不签发 ownerBootstrap/新会话、不接业务、不代新 host 执行动作；unknown 保持诊断阻塞。新控制器在取得已释放的锁后可创建下一 generation，旧地址还存活不能阻止或冒充新 owner；整个核验同时受 generation 和实际锁结果约束。

最小传输候选：POSIX 使用用户私有目录内的 socket，目录 0700、socket 0600，依赖内核 DAC 拒绝其他用户访问；这一实现不读取 peer credentials，不能声称核验了实际 peer。优先选择已核验的用户运行时/用户私有目录，路径过长或不可用时可在共享临时目录下原子创建随机的 0700 私有叶目录，并将实际地址写入受保护的发现记录；不得依赖可预测的共享 `/tmp` 子目录，也不得改 chmod 接管不属于自己的现有目录。须实测目录、socket 属主和权限，以及目录被抢占或删除后的行为。Windows 使用仅当前用户 SID 可连接的 named pipe，验证 DACL、客户端身份与远程连接拒绝，并在帧内验证本 generation 的 `capability`。不能用随机管道名或 capability 替代权限验证。具体跨平台绑定/API 必须由 A1 原生探针选择，无法保证时不能宣称已支持，不能退回匿名 loopback。

本机 OwnerIPC 是独立传输，不把它的帧冒充为上述九个通用 HostControl Request。当前 A1 实现的 owner 帧动作是 `attach, summary, shellMcp, state, drain, exit, operation, ownerBootstrap, transportInfo, prepareForceExit, forceExit, business, mcp.describe, mcp.call, mcp.read`；`start` 只在本机 bootstrap 中执行，不经 IPC。OwnerIPC 的 `business` 只转发到已安装的 P04 catalog，`mcp.*` 只转发到该 owner 的 MCP 操作/资源适配，不开放任意方法或宿主内部对象。此路径仅供已核实的本机 owner 调用者，不把 OS 用户身份当外部共享授权；向远端或多用户开放仍需要 I01.shared 授权隔离。所有业务转发在提交/派发点重新检查同一业务闸门与 generation，drain 后返回 `PRECONDITION_FAILED/host-draining`；`state/operation` 在释锁后仍可查询原 generation，其他动作不得恢复业务或签发凭证。`transportInfo` 只返回本机入口连接信息，不提供业务调用或权限提升。

`summary` 为 minor 0 的本机只读扩展。调用者提交本次 requestId、expectedGeneration，以及 params 中的数据域 dataDomainRef 与注册 registrationId。Windows 使用现有 capability 和双向身份校验。Unix 使用私有套接字。服务端仅从已持锁的驻留代次返回经核对的注册与代次、本次 requestId、ownerPid、status、MCP 的 available/enabled/busy 及 running/queued 计数。未进入可接单状态时业务字段为 null。无 HTTP 入口时 mcp 为 null。结果不包含配置、入口地址、浏览器凭据、标题、操作或阻塞原因。服务端和接收端均核对绑定。版本不兼容、超时、取消或登记变更不能推断空闲，也不能直接授权启动、写入、切换版本或清理。已读到驻留登记后，旧宿主拒绝扩展或发布在途中消失均返回未知。主动取消仍返回取消结果。未决初始化、目标迁移或源迁移在无端点可配对时也不能报告无登记。临时登记的发布和正常清理会触发提示。宿主变化通知仅用于触发新的只读查询。HTTP 不接受此动作，既有浏览器和 HTTP MCP 业务请求保持原路径。详见[原生查询验证](../../plan/0.1.x/evidence/tray-observer-0.1.x.md)。

`shellMcp` 是 minor 0 的本机应用入口扩展。它复用 HTTP 设置页同一个 EntryControl，既不增加公网路由，也不加入通用 HostControl 动作或 MCP 工具。客户端先附加正在接单的驻留代次，用本次 requestId、expectedGeneration、握手进程 nonce（expectedProcess）和严格的 `{ dataDomainRef, registrationId, enabled: boolean }` 指定目标值。Windows 另核对管道进程。宿主检查登记、迁移意图、代次和接单状态，成功仅回 `{ generation, requestId, enabled }`。无插件、未接入 HTTP 或切换中不能派发另一项切换。

发起方不得据缓存翻转开关或向替代进程重放。确认应答时核对三字段，随后再查同一代次和 PID 的 `summary`。应答丢失或损坏后也只允许重新观察，读到目标状态仅确认现状，不证明是本次操作所致。旧宿主不识别该动作时安全拒绝，不降级为匿名调用。启动新入口前检查取消和接单状态。已开始的停用先拒绝新连接，保留在途关停与接单计数直到关闭完成，客户端离开不能提前放锁。浏览器和桌面设置仍走原有鉴权与写保护，stdio MCP 不受此开关影响。

OwnerIPC 一连接只收一请求帧，通常成功响应为 `{ ok: true, result }`，失败帧使用 `{ ok: false, apiVersion: "2.0", error: { code, message, details } }`。一般只给出 `details.reason`，版本协商附 `supportedMinors`。已接纳的补译请求另见下文。新 owner 在 attach 结果中宣告 `supportedTransfers: ["base64-json"]`；新客户端仅对 `business` 与 `mcp.*` 请求附加 `acceptTransfer: "base64-json"`，旧 owner/客户端继续使用原单帧协议。仅在本次请求明确接受时，超过 1 MiB 单帧上限的成功响应改为 `{ ok: true, transfer: { encoding: "base64-json", bytes, chunks } }`，后接按 `index` 从零递增的 `{ index, data }` 帧；`data` 是原完整 JSON 响应帧的分段 base64，单段原始字节最多 512 KiB，总响应最多 32 MiB。客户端只在受保护的同一连接上按声明长度、段数和顺序重组，截断或格式异常均视为结果未知，不自动重试；超过总上限则返回 `CONFLICT/response-too-large`，但业务可能已产生副作用，同样不得自动重试。请求及其他响应仍受 1 MiB 单帧上限约束；此分段不改变认证、generation 或业务闸门。业务处理返回后，整次分块发送限时 30 秒（不是每块重新计时，也不限制业务执行时长）；超时销毁连接并释放业务并发槽，接收方将不完整响应视为 `outcome-unknown`，不得自动重发。失败的 `error` 与 HTTP/CLI/MCP 的 `ErrorResponse` 共享同一错误信封；`ok` 仅为 IPC 帧判别位，不能把整个 IPC 帧作为外部错误响应。`result` 按动作返回 HostControl 投影或 P04 既有业务结果，不把业务结果当管理授权。ownerBootstrap/force challenge 的秘密结果仍须在具体实现验证，不进入公开 fixture。

Windows x64 使用随包的进程内 Node-API 模块，保留 `HostControl@1` minor 0、generation、capability 与帧语义。创建时设置保护 DACL，连接后检查实际 pipe handle、对端进程或首字节身份令牌，拒绝远程连接。取消必须等待挂起 I/O 退场，注册表文件写入或替换未返回时不得释放域登记锁。构建、兼容性和门禁见[Windows 本机通信与分发](../../plan/0.1.x/evidence/host-native-0.1.x.md)，此前的[独立 helper 验证](../../plan/0.1.x/evidence/host-windows-pipe.md)只覆盖其记录的提交。

浏览器候选映射是同源 `POST /api/host-control`，仅允许 state/drain/exit/operation；start/attach/ownerBootstrap/force 动作不经 HTTP 暴露。复用同一请求/响应 DTO，不把 HostControl 管理方法注册成可枚举的公共 MCP 工具或通用 `call` 后门。WebUI/CLI 的业务操作仍调用现有 P04 操作；A3 分支已接线的路径与命令见[使用指南](../../plan/0.1.x/host-control-guide.md)及[入口证据](../../plan/0.1.x/evidence/host-owner-entries.md)；其中 force 动作、退出观察和完整管理 UI 仍未完成。

仅已鉴权的 `translate`、CLI 代理的同一操作和 `ivoraige_translate` 在补译草稿时可以返回 `PRECONDITION_FAILED/blocked-retry-segments` 的完整选择。按 `OwnerIPCRetryDetails` 同时给出 `blocked` 和 `availableUnitIds`。每组只含来源任务 ID、服务和模型显示名、可选的 8 位配置摘要、段 ID 和段号。前次批量补译可追溯到同文档原始来源任务。两端校验文档、段号、去重和请求的段集合。额外字段、非法选择或超过单帧预算时只保留原因，不截成部分列表。客户端不能把缺少列表解释成可自动重试。控制、配对、托盘摘要不包含这些业务信息。

## 5. 状态、P04 投影与退出操作

### 5.1 State

State 字段如下。`ready` 必须 held，表示必要 owner/storage 已就绪，不表示所有可选 PDF/模型能力就绪。`starting`、`ready`、`draining` 不得报告 released；`ready` 尚无退出操作，`draining` 与 `stopping` 必有 operationId。`stopping` 可在 release 阶段报告 released；`failed` 允许启动失败回收后的 released，也允许持锁或未知归属，不能据 failed 猜测锁已释放。

| 字段 | 含义 |
| --- | --- |
| `dataDomainRef`, `generation` | 当前域和本次宿主代际；必须与外层 Attached 一致 |
| `lifetime` | `resident` 可附加；`ephemeral` 仅创建它的调用会话使用 |
| `state` | `starting` 装配中；`ready` 可受理；`draining` 已关闸门、等待安全边界；`stopping` 正在销毁/释锁；`failed` 启动或基础设施故障且不可接业务 |
| `storeOwnership` | `held` 已确认持锁；`released` 已确认释锁；`unknown` 不能证明归属，须按阻塞处理 |
| `acceptingBusiness` | 仅 ready 为 true；写入/派发点仍须重查闸门 |
| `stateRevision`, `synchronization` | `p04` 时为 P04 已提交修订；`control-only` 时 revision 为 null，不提供 barrier |
| `operationId` | drain/exit 原子创建的唯一操作 ID；无操作为 null |
| `blockers`, `blockersTruncated` | 最多返回 100 个残留；截断为 true 时列表不完整，不得当作无其他残留 |

- `starting → ready`：登记一致、锁已持有、必要服务可用；ready 才可打开业务闸门。
- `starting → failed`：启动失败；保留能够安全运行的最小诊断通道，回收已取得资源后才释放锁。不能开始业务。
- `ready → draining`：在同一串行临界区关闭闸门，确认在闸门前已取得的 admission lease。进入后不能取消 drain 或重新接单。
- `draining → stopping`：持有者已到安全边界，且退出意图为 exit；只有 drain 意图则仍为 draining、operation.status=drained。
- 任何收尾故障：保留原 phase，operation.status=blocked 和 reason；状态不能跳回 ready。不可继续的基础设施故障可标 failed，但仍显示持锁/残留诊断。
- stopped 不由活 host 的 State 返回。仅本机控制器以进程退出事实、代际核对和锁可重新取得确认；断开只能显示 disconnected/unknown。不能用 HTTP 连接关闭或文件消失代替退出证据。

P04 为已配对的 owner 提供 `host` 投影和 `host.changed` 失效通知。`entries` 投影只含本代次的 `revision`。开始及结束一次 HTTP MCP 切换时发布 owner 专用的 `entries.changed` 空数据通知。已打开的设置页在该修订号或订阅变化时重新读取 `/api/entries`，不靠窗口再次获得焦点，也不允许旧查询覆盖本地设置提交。普通业务订阅看不到该投影或通知。投影读取已提交的控制内存状态，不在同步 reader 中做 I/O。业务主体的 reader/订阅不包含 host 私有残留信息。generation 由 bootstrap 传入 EntryEvents，服务不得单独热重建并换代；要更换必须重启 host。

P04 存活时 `stateRevision` 来自现有 bridge。尚未装配或最终销毁期间 `stateRevision=null, synchronization="control-only"`，通过管理通道直接查询，不能伪造新的事件序号或声称 barrier 已同步。保留现有嵌入式 `events=false`：允许 ready/control-only，但不提供 P04 订阅或声称满足管理 UI 的同步门槛；以后激活 EntryEvents 仍须注入 bootstrap 的同一 generation，不能默认再生成。launch/serve 的管理 UI 路径要求 P04 开启。EntryEvents 销毁前终结订阅；bootstrap 的末段状态继续可查。`stateRevision` 与任何配置修订、entryRevision、域登记条件都不可混用。

### 5.2 同目标幂等与剩余预算

每个 generation 最多一个收尾 operation。第一次 drain/exit 原子创建 operationId 并关闭闸门；重复请求返回同一个 ID。exit 可将 drain 意图单向升级为 exit，drain 不会降级正在退出的目标。已完成阶段不重复执行，进行中的阶段只加入等待。

operation 是 bootstrap 持有的生命周期记录，不是新的任务调度器，也不占 DSH 执行槽。它引用已有 taskId/安装操作/worker lease，残留列表由这些 owner 提供。进程重启不恢复旧 operation 执行；旧 generation 失效，实际任务按持久 checkpoint 恢复。没有持久结果证据的旧操作保持 unknown。

| ControlOperation 字段 | 含义 |
| --- | --- |
| `operationId`, `generation` | 本代际唯一收尾操作及其 owner |
| `intent` | `drain` 仅到 quiescent；`exit` 继续 storage/release；只能从 drain 升级到 exit |
| `phase` | `gate` 关闸门；`admissions` 等入场租约；`work` 等任务安全点；`resources` 回收资源；`quiescent` drain 停点；`storage` 关闭存储；`release` 释锁及最终清理。只有 exit 可进入 storage/release |
| `status` | `pending` 当前阶段仍在执行；`blocked` 超时或故障，保留 reason 并可重试；`drained` drain 停在 quiescent；`completed` exit 的 release 与管理清理全部成功，不等同于进程已退出 |
| `remainingMs` | 本次尝试的单调时钟剩余等待预算；不重新发放已过期限额 |
| `reason` | blocked 时必有可诊断原因；其他终态为 null |
| `safeToExit` | 仅 `drained` 或 `completed` 为 true；blocked/pending 即使已越过业务安全边界也保守地为 false，不证明进程已退出或授权跳过清理 |
| `blockers`, `blockersTruncated` | 同 State，来自已有 owner；列表截断不得视为无残留 |

`Blocker.kind` 由报告残留的 owner 分类：`task` 是翻译/导出/导入任务；`operation` 是 catalog 或安装操作；`worker` 是受本宿主拥有的子进程/工作者；`storage` 是写者、存储销毁或锁；`registry` 是域登记/发现清理；`control` 是管理通道收尾。`ref` 可为该 owner 的稳定引用，未知为 null；`reason` 是机器可读诊断，不泄漏路径或凭证。`Blocker.recovery` 指下一步：`wait` 等待在途工作；`retry` 用同一 operation 重试；`repair` 先修复持久前置条件；`explicit-force` 仅在受信本机控制器展示风险并获确认后可强退本实例拥有的工作；`manual-recovery` 表示自动重试/强退均无法证明安全，须本机诊断。报告者必须根据实际资源归属选 kind，不能把未知资源伪作 task。

`budgetMs` 候选范围 1–120000，UI 默认 15000；这是一次尝试的等待预算，不是数据安全上限。服务接收时转换为单调时钟 deadline，并扣除该进程内后续等待；HTTP、catalog、Tasks、worker 不各自续出一份预算。运行中的重复请求不刷新/缩短现有期限；超时进入 blocked/deadline-exceeded 后，下一次 drain/exit 用新 budget 继续同一 operation 的未完成阶段。断开请求只结束客户端等待，不撤销已受理退出意图。

### 5.3 必须按顺序完成的阶段

1. **gate**：关闭新的业务操作、任务/恢复、安装、run 受理以及翻译后续片段派发。授权检查与闸门检查在提交/派发点重做。拒绝 `PRECONDITION_FAILED/host-draining`。
2. **admissions**：等闸门关闭前的 admission lease 完成事务或明确回滚，不能出现“漏过关门检查”的孤儿任务。管理查询/退出不走已关闭的 business catalog。
3. **work**：翻译/导出按已有安全 checkpoint 暂停；导入取消且不承诺续传；安装按自身事务完成或回滚。已发往上游但结果未知的调用保留 unknown，不伪报撤回/零用量。暂停不能只改数据库状态而留下仍在写的 worker。
4. **resources**：等在途操作、文件/快照 lease、worker 树全部完成或受控回收。继续沿用既有 owner 范围；不得杀共享模型服务。失败保留锁、实例记录及管理通道。
5. **storage**：关闭业务消费者，确认不再有写入者，再销毁 Records/DSH storage。部分 dispose 成功要逐阶段记录；失败重试只调用尚存对象，不重新创建已销毁对象。
6. **release**：全部潜在写入资源已销毁后，先释放 store lock，随后条件删除“仍属于本 generation”的发现记录，最后关闭 bootstrap 管理通道并结束进程。管理 IPC 使用绑定 generation 的地址；控制器在 attach 时保留该地址及进程身份，不依赖后续 instance.json 仍存在。清理异常不得通过 `finally` 无条件跳到这一阶段。释放阶段与客户端的最终响应可竞态，客户端需用可信控制器确认，不把 accepted 当 stopped。

drain-only 完成第 4 步后停在 `phase=quiescent,status=drained,safeToExit=true`，保留必要服务与管理通道；只有 exit 意图进入 storage/release。exit 完成 release 和管理通道清理后为 `phase=release,status=completed,safeToExit=true,reason=null`，但进程是否真正退出仍由本机控制器观察。`safeToExit=true` 只在这两种无已知业务写入者的终态出现，不授权绕过后续存储销毁步骤；storage/release 的 pending/blocked 仍为 false。

释放是单向边界：释锁失败/结果不明时仍保留发现记录和管理通道，storeOwnership 为 held/unknown，不报告退出完成；释锁成功后为 released，旧 host 不再访问 store，也不能为重试抢回锁。此后删除记录失败仅重试本 generation 的发现清理；新 host 已替换记录则跳过，绝不删除新记录。此阶段仍可查询旧 generation 的管理 IPC，但旧进程不再是数据库 owner。管理通道最后关闭失败同样不伪报进程已退出。已认证同 generation 的 exit 重试必须可到达协调器，由其决定只重试剩余清理或报告未知所有权；不能在传输层仅因非 held 把它改写为 owner-unreachable。管理服务器对最终清理的投影不依赖已销毁的 DSH 服务；通道自身损坏时只能本机诊断，不能说“已可查询”。

控制器单独产生 ExitObservation，含原 dataDomainRef/generation/operationId、`observation=stopped|unknown`、processExited、ownerReleased 与 cleanupOutcome。它在 attach/start 的可信握手中保存实际进程身份/句柄与控制地址，不能事后仅查 PID。只有该进程已退出，且规范 store 锁可取得后立即释放，或同 store 的新 generation 已通过可信握手，才可判原 owner 已释放并显示 stopped。旧进程死亡不能证明正常收尾：未收到可核实的完成事实时 cleanupOutcome=unknown，后续任务以持久记录恢复。锁/身份无法核实时 observation=unknown，停止等待可以返回未知但不得改为成功。该 DTO 不加入活 host 的 State、不创建第二生命周期或事件计数。

“可核实的完成事实”具体是释放锁且发现清理完成/因新 generation 而安全跳过后，在尚存的已认证本机控制连接上发送 FinalizationReceipt（域、generation、operationId、storeOwnership=released）。它是一次管理响应，不是 P04 事件；控制器将其与原操作及进程身份匹配，之后才可填 cleanupOutcome=confirmed。通知丢失或仅见进程退出仍是 unknown，不补造收据。纯浏览器无本机进程/锁证据时只能显示退出已受理或连接已断开，提示用本机入口确认。

[本机控制器](../../plan/0.1.x/evidence/host-controller-0.1.x.md)在 `HostControl@1` minor 0 中以 attach 返回的 `exitObservation: 1` 协商等待能力。其 OwnerIPC exit 帧额外携带 `expectedProcess`，取自已认证握手的进程 nonce。服务端先核对 nonce 和 generation，受理响应及最终回执都回送该连接的 `requestId`。等待方核对请求、操作、代次与域，允许两个响应同读或分读。旧客户端仍可只收受理。旧宿主未声明能力时新客户端拒绝发送等待式退出，普通退出命令保持可用。Windows 跟踪经过管道 PID 及用户身份核验的进程句柄。POSIX 在握手后先核实 PID 存活，再用同一进程 nonce 提交请求，随后只有 ESRCH 证明退出。PID 复用或权限不明均不据此声称成功。

强退是另一条有确认的恢复路径。challenge 有效期候选 60 秒，单次、绑定域/generation/operation 与残留工作摘要；状态发生实质变化须重新展示并取 challenge。收到 forceExit 时再次验证 OS 身份、代际与 worker 归属，再终止本实例拥有的进程树；不能先删锁。平台不能可靠证明归属时返回 `PRECONDITION_FAILED/force-unavailable`，交由用户处理，不按名称/复用 PID 猜杀。正常超时绝不自动走强退。

## 6. 数据域登记与离线恢复

### 6.1 位置、最小持久字段和事务

登记位于 RFC 固定 OS 用户状态根的 `ivoraige-host/domains.json`，不是现有 data-directory 默认值：Windows LOCALAPPDATA、macOS `~/Library/Application Support`、Linux XDG_STATE_HOME 或 `~/.local/state`。目录/文件只允许当前用户，未验证 ACL 时不写入或启动。

候选登记 schemaVersion=1，每条含 domainId、registrationId、canonicalStore、fileIdentity（平台可核实元组）、ownerConfigBinding 和完成状态；秘密、浏览器会话与一次性凭证不进入该文件。ownerConfigBinding 比较影响宿主装配的 settings/组件根、显式 PDF 配置来源等，不把模型密钥或端口当域 ID。仅配置冲突不能选择“副本”绕过原 store。

store 内建议单独使用 DSH StorageDomain 的 `ivoraige_host` v1 元数据域，保存 domainId、registrationId、bindingVersion。具体 DSH schema 升级/双读由 A1 fixture 核对后定案；不写 DSH 私有表，不借改 Records 文档 ID 表示域迁移。旧程序未知该域元数据的写入风险必须由版本门禁/完整备份回退控制。

锁顺序固定为 **OS 用户登记写锁 → 规范路径排序的目标 store 独占锁**。仅在初始化/恢复时短持登记锁，锁忙立即释放已取得锁再有界重试；不拿登记锁等待活跃 host 退出/网络/用户输入。普通 attach 在可验证的活 owner 路径只做受保护登记读取与握手，不另开应用数据库。恢复需要多个本机 store 时按相同排序非阻塞取得，避免倒序死锁。

在受保护登记目录按目标 store 单独写入已刷盘的恢复意图（随机 transactionId、目标/来源记录的前置条件、目标身份、拟写域 ID）。新 initialize 意图使用 v3：在 store lease 下创建并刷盘目标文件、记录非空文件身份及 prepared 阶段；任何 DSH 元数据写入前先持久化 writing 屏障。随后提交元数据、原子替换并刷盘登记、回收该目标意图。每个故障点重启都以精确 store 身份和记录前置条件核验后续接，不能重新生成 ID，也不能在丢失目标时重建可能已写过的同 ID 库。

一个可归属到目标的 pending intent 不阻塞不相关域；其他域的登记变化不使本目标前置条件失效。旧版无可信目标信息的全局意图仍阻塞全部域，直到核实或从可信备份恢复，不能猜测归属。永久的 v3 全局格式标记使旧实现拒绝忽略分区意图继续写库；旧 v1/v2 缺少阶段证据，不能被当成 prepared。迁移须保留其可核实身份/元数据与原有事务前置证据，不凭目标缺失补造 no-write 事实。意图路径不随数据目录迁移，目标业务闸门在两边一致前一直关闭。fsync/rename 与 Windows 文件替换行为需平台实测，不能用一次 writeFile 当耐崩溃事务。

无 ID、已知 schema 且登记无冲突的存量 store 静默初始化一次，保留全部文档/修订/task/snapshot ID。元数据不可读、未知版本或登记损坏不等于“无 ID”。已有域 ID 而登记不匹配时，serve/CLI/stdio 及时非零返回，既不读 stdin 等选择，也不自动开浏览器/调用模型。

### 6.2 候选本机恢复命令

以下是设计命令，不是当前发行版用法：

```text
ivoraige host domain inspect --store <本机路径> --json
ivoraige host domain recover --store <本机路径> --mode migrate|copy|adopt-copy|refresh-identity|abandon-initialization --expected-diagnostic <诊断摘要> --confirm
```

inspect 不启动业务 host；返回观察条件的 diagnosticRevision、域/位置差异、锁状态与可行恢复模式。它不能把一次锁空闲读当作提交时证明。recover 缺少任何前置条件/confirm 时只报参数错误，不弹交互等待；取得锁后重读条件，变化返回 CONFLICT，绝不抢活库。RecoveryRequest schema 表示本机解析后的命令参数，不允许 HTTP/公共 MCP 调用。

- **migrate**：必须核实旧 owner 已退出、旧位置不再作为活动域；保留 domainId 和幂等历史，转移登记，重新建立本机会话。本机原位置存在时锁定并核实；跨机器/不可访问原位置没有可核实退役依据则拒绝，不能把 `--confirm` 当旧 owner 已退出的证据。中断的 migrate 不由普通 create 自动续接；须以原 `migrate` 模式、精确 pending diagnostic、确认和新的同步 source-retirement 验证器显式续接。inspect 无该新证据时不宣称 migrate 可用。
- **copy**：仅确认是不同 store 的副本后分配新 domainId/registrationId；保留内容/task/snapshot 身份与来源，旧幂等仅供历史，清除继承的授权/会话可用性，未完任务不自动恢复。原文件的配置冲突拒绝 copy。
- **adopt-copy**：处理已有合法域元数据但本机登记完全缺席（`registration-missing`）的导入。登记中不得有任何记录引用目标规范路径或原 domainId；诊断摘要匹配、显式确认、登记锁与目标 store 锁齐备后，按 copy 语义分配新的 domainId/registrationId，保留文档/修订/task/snapshot ID，清除继承的授权和会话可用性，未完任务不自动恢复。此模式不保留原域身份，也不声明原机退役；它不会修改原机器，故不需要旧位置可访问或来源退役证明。本机发现相同域的另一记录则拒绝，改用已有 copy/migrate 流程。写前 journal 必须保留实际 metadataBefore 以支持中断恢复，不能把本来有元数据的库当成未初始化空库。
- **refresh-identity**：只处理相同规范路径上的原地文件替换。须核对 store 中的 domainId、registrationId、binding 与登记记录完全一致，独占目标 store 并重查诊断，再更新文件身份；不借此允许 copy/migrate 或重置不匹配的元数据。
- **abandon-initialization**：只放弃单目标的未决 initialize intent，不删除 store 或域数据。须无该目标登记记录、显式确认并重验 diagnosticRevision。v3 prepared 的持久写前屏障可证明从未尝试元数据写入；writing 则须仍能访问同一文件身份并核实无域元数据。目标缺失本身不是安全证明：文件可能在写入后被移动、卷可能离线；旧 v1/v2 空身份或缺失目标不能据此撤回或重建。证据不足时保持该目标阻塞，其他域不受连坐。

对于 `writing` 意图且目标缺失，inspect 必须报告独立问题与人工处置指引，不能只有空模式列表。支持的处置是：停止相关 owner，保留登记根、意图和所有可找回副本作为证据；先恢复原文件并复核，再用现有恢复流程完成。若文件确已丢失且要重新开始，用户可选**不同的新路径**创建新库（新域身份），原路径保留阻塞；若找到有元数据的备份则放在新路径并按诊断选择 copy/adopt-copy。首版没有“删意图后复用原路径”的命令，不能靠删文件、改 journal 或手工删除 intent 绕过未知写入结果。这是明确的安全限制，不代表无法在其他路径继续工作。

登记文件损坏或其他记录无法可靠解析时要求可信备份恢复，不“修复”为覆盖全文件的新条目。`repair-registration` 不作为首版恢复模式。`verifySourceRetired` 是 migrate 的本机实现验证器，不由线上请求提供；`--confirm` 不能替代其退役证据。

首版不支持任意整机克隆检测、跨机器分布式锁或网络文件系统共享。新登记格式不可被旧实现忽略后继续写库；回退先停全部 owner，恢复成套备份，而非删除域元数据降级。

### 6.3 本机安装版本切换

`prepareHostMaintenance({ store, registryRoot, signal, timeoutMs })` 供持有本地安装管理权限的启动器调用。它不增加 HostControl 线协议、浏览器或 MCP 方法。支持范围与宿主一致，限于有可靠 SQLite 排他事务的本机文件系统。

1. 启动器先确定用户、登记根和数据目录。在解包前保存规范路径、父目录身份和私有登记快照。准备阶段不建业务库、登记或写锁。允许没有登记的全新路径，前提是父目录存在且库文件不存在。已有无登记文件、挂起的意图、不能核实的权限、身份不符或未清理的宿主发布都会阻止切换。库文件移走后也要对照原登记和意图的大小写别名。优先用现有文件或协调文件的身份区分路径。在 Windows 和 macOS 上若两者都消失且拼写可能指向同一位置，拒绝按全新路径处理。
2. 将验签、解包和可逆检查放在写锁之外。用返回的一次性函数包住真正的提交。它在获取同一 `acquireStoreLock` 前后重查选择和宿主发布。已有库还须在持锁期间从 DSH 快照核对域与登记 ID，防止仅凭可复用的文件号判定身份。全新目录可能留下 `.owner.sqlite` 协调文件。状态摘要、受理回执和超时都不能授权切换。
3. 每次准备和提交准入各使用一次单调时钟预算，默认 30 秒。准入时检查取消和期限。回调开始后，持锁等待所有写入及必要的补偿回退完成。调用方须等待自己的事务提交或回滚，禁止留下脱离回调继续写入的任务。失败后重新核对现场并重新准备。释放失败返回 `maintenance-release-unconfirmed`，`committed` 表示回调是否正常完成。无论该值如何，都要检查实际渠道状态，不自动重试。
4. `withHostMaintenance(options, apply)` 供不需要长时间准备的调用方使用。单次调用只保护所选数据域，安装器另行串行化渠道事务。安装目录按版本隔离，运行中的进程保留原文件。版本指针提交不等于所有窗口和进程已退出。清理前须独立确认。部署范围、签名、数据兼容、跨域协调、失败后的恢复策略和启动新进程由安装器负责。

Windows x64 构建、运行及成品核验共用 `hostNativeFiles()`。任何使用本机宿主的 Windows 组件组合均须包含同源的 `dist/host/win32-x64/ivoraige.node`。其他 Windows 架构明确拒绝。macOS 和 Linux 延用系统权限与 Unix 域套接字，宿主加载器不依赖 Windows 模块。

## 7. 管理会话与旧入口迁移

常驻启动器通过已认证本机通道获取一次性 bootstrap 凭证，候选 TTL 60 秒，绑定域/generation/真实 origin，重放原子拒绝。首轮默认最多保留 64 个未兑换凭证与 64 个活动会话：签发时清理过期凭证并淘汰最旧的超额条目，会话满额时淘汰最旧会话；不能让常驻 owner 的内存随打开管理页次数无限增长。WebUI 只从 fragment 接收、立即清除 fragment，再同源 POST 交换；不放 query/日志/Referer/连接地址或长期存储。浏览器仅持有 HttpOnly、SameSite=Strict 的 host-only 会话 cookie，HTTPS 加 Secure；写操作另有 CSRF 校验与完整 Origin/Host 验证。CSRF 刷新会改变服务端状态，A3 接线只允许 POST 且必须核验完整 request Origin 与本页 origin 相同，不能由带 cookie 的跨端口 GET 触发。同浏览器多页面共享 cookie，但 CSRF token 各自仅存内存。HTTP 鉴权在业务分发前确认 token 不匹配时返回 `403`、`owner-csrf-stale` 及 `X-Ivoraige-CSRF-Refresh: required`；页面只对该信号同源刷新并重试原请求一次。业务层的 403 或同名 reason 不带该信号，不能自动重试；再次冲突保留编辑器与未保存内容。会话在重启、owner 撤销时失效。网络断连本身不升级身份。

已配对页面发起 API 请求和 CSRF 刷新时携带 `X-Ivoraige-Generation`。服务端在业务处理和刷新前拒绝代次不符的请求（401）。省略此头的客户端仍须通过原有认证。页面仅在刷新结果与原数据域、原代次相同且本页会话仍有效时使用新令牌。401、刷新身份不符或状态流宣布新代次后，页面停止同步，拒绝后续请求，保留现有编辑和关闭确认。迟到的刷新不能恢复失效会话。重新配对由用户从启动入口发起，旧页面不跨代提交写入。

桌面启动器把同一数据目录解析成绝对路径。未创建的路径保留尚不存在的后缀，不创建目录。已存在的部分先解析真实路径。Windows 提示键逐级读取父目录的大小写规则，只折叠不区分大小写的部分。缺失后缀暂用最近已存在父目录的规则，避免先起托盘后创建目录时遗漏唤醒。仅构建图标且无宿主原生组件时采用默认不区分大小写的提示，这条路径无法提供宿主鉴权。会话提示键仅用于选窗、唤醒和拒绝目录变更，不能代替本机鉴权。桌面子进程仅通过私有管道交回 `{ url, credential, generation }`，窗口应保留原代次供显式退出使用。凭据不放进参数、日志或提示键。旧窗口配对后发生重启时，显式停止必须拒绝操作新一代宿主。

桌面和托盘共用 `stopHostGeneration`，只提交一次目标代次的退出请求。必须同时证实同次受理、同一代次和 operationId、进程已退出、写锁已释放且清理已确认，才可向用户报告完整退出。操作受阻、清理未知和结果未知都不自动重发。关窗、最小化和仅退托盘不会触发该请求。页面通过可取消的 `beforeunload` 事件提供编辑与设置保存保护，原生宿主需在销毁 WebView 前征询页面并尊重取消。启动参数只确定初始视图，不能代替当前任务或退出状态。

交换端点只消费已有凭证，不能匿名签发；其成功/失败都不返回密钥。生产日志、导出诊断及 schema fixtures 不含真实 credential/token。无配对页面仅显示本机授权步骤，不提供私有快照。临时 CLI owner 无管理页会话。

启用 A 管理页时必须同步鉴权/关闭 componentInstall、组件本地导入、通用 call 管理操作、HTTP 管理、`/api/events`/state 与产物下载。旧匿名 HTTP-MCP 默认关闭；配置遵循 [EntryControl 的初始设置与运行配置边界](control-admission-rfc.md#首次启用身份与旧入口迁移)。EntryControl@1 另细化路由开关，不能调用共享 HttpEntry.close。未实现的入站 OpenAI 一直 unavailable、地址 null。

这是旧匿名客户端的行为破坏性迁移，实施 PR 要同步 v2 协议的实际支持说明、双语 README 和升级提示；保留业务 JSON/错误/ID，不保留匿名管理回退开关。I01.shared 的业务主体隔离/限额仍是外部开放前置。

## 8. 错误与查询规则

所有 HostControl 外部错误使用 v2 §1.3 信封 `{ apiVersion: "2.0", error: { code, message, details: { reason } } }`。`reason` 必须位于 `error.details.reason`，不是 `error.reason` 或顶层字段；`interface-version-unsupported` 还必须在同一 `details` 中给出非空 `supportedMinors`。OwnerIPC 失败帧仅在此信封外加 `ok: false`，错误对象形状不变。`code` 给出协议级类别，`reason` 给出机器可读分支；表内已定义的 reason 必须匹配其 code，schema 对两个错误边界共用此约束。客户端遇到未知 reason 必须按未知拒绝处理，不推断自动重试或 owner 不存在。错误对外的 `message` 是无秘密的诊断文本，不能回显原始异常/请求帧。以下 reason 枚举是本切片已定义的生产分支；本机 inspect/recover 的局部诊断另列，不经 HTTP/MCP 公开。

| code / reason | 行为 |
| --- | --- |
| INVALID_ARGUMENT / invalid-request | 未知字段、错误类型、非法 budget；无副作用 |
| PRECONDITION_FAILED / interface-version-unsupported | 未协商版本；返回支持版本，不执行动作 |
| CONFLICT / stale-generation、temporary-owner、owner-unreachable | 重取/等待/从受信本机恢复，不能自动创建另一 owner |
| CONFLICT / domain-registration-mismatch、owner-config-mismatch | 保留现状，输出受保护恢复诊断 |
| PRECONDITION_FAILED / registry-corrupt、registry-unavailable、domain-schema-unsupported | 不清空登记、不静默初始化；非交互拒绝 |
| PRECONDITION_FAILED / host-draining、force-unavailable | 业务不受理或强退不可安全执行 |
| PRECONDITION_FAILED / host-not-ready、owner-unavailable、store-ownership-unknown | 宿主尚未就绪、必要 owner 服务不可用、store 归属不明；均不得受理业务或新退出副作用 |
| CONFLICT / registry-intent-pending、diagnostic-changed | 目标登记操作待核验或恢复诊断条件已变化；目标意图只阻塞该目标，不连坐其他域 |
| CONFLICT / outcome-unknown、request-cancelled、response-too-large | 请求可能已产生副作用；不得自动重发，按 generation 查询 state/operation；取消只停止等待，不证明回滚；response-too-large 表示本机业务响应超过 32 MiB 总上限 |
| PRECONDITION_FAILED / host-busy | 业务并发容量已满，本次未派发；退避并保留管理查询通道，不推断 owner 缺席 |
| CONFLICT / registry-busy | 共享登记锁忙；该次请求有界等待/拒绝，不能据此宣称其他域存在未决意图 |
| PRECONDITION_FAILED / source-retirement-unverified | migrate 的旧位置退役无法证明；保持原登记和域 ID |
| NOT_FOUND / owner-absent、operation-absent | 只向已授权 owner 披露；已知 generation 的失效先报冲突 |

认证沿用外部 AUTHENTICATION_REQUIRED/PERMISSION_DENIED 的语义；旧内核线上的 UNAUTHORIZED/FORBIDDEN_HOST 不擅自新增/混用为“owner 不匹配”。首个传输实现须给出明确映射并验证 HTTP 状态、CLI 退出码与旧协议，不能借返回 200 掩盖拒绝。

`deadline-exceeded`、`stage-precondition-failed`、`stage-failed` 是已受理 ControlOperation 的 `status=blocked` 原因，后两者分别为阶段前置条件错误与其他阶段错误缺少更具体 reason 时的保守分类；它们不自行规定外部 ErrorResponse code。已受理操作的超时/阻塞首先由 ControlOperation 的 status/reason 表达，而不是报无操作发生的参数错误。应答超过大小上限、无法解析或形状不合法也不能归类为“请求无副作用”；在请求已经提交时按结果未知处理。本机 IPC 客户端在已写出请求后超时/断开报告 `CONFLICT/outcome-unknown`，无法从该错误推断动作没有执行；明确的调用者中止报告 `CONFLICT/request-cancelled`，只证明客户端停止等待并发出了取消，不证明副作用未发生或已回滚。已发送的业务结果仍可能未知，不能据此自动重试。业务/MCP 转发默认没有一律 5 秒的结果等待上限，drain/exit 响应等待至少覆盖本次 budget；调用者若设置超时，必须接受结果未知并按 generation 查询 state/operation。`requestId` 不保证重放安全，禁止盲目重发强退或恢复写入。CLI 保留既有退出码：输入/认证 2，缺席/冲突/前置 3，上游/内部 4，明确取消 5；stdio stdout 只放 MCP 协议，诊断去 stderr。

`store-replaced-in-place`、`pending-intent` 等 inspect problem 是受保护的本机恢复诊断分类，不是外部 `ErrorResponse.details.reason` 的别名。对该诊断调用 recover 仍须提供精确 `expectedDiagnostic` 与确认，并在取得目标锁后重查；缺少证据时返回上述拒绝 reason，而不自动修复。

## 9. 分步实施与验收

| 切片 | 允许修改与完成门槛 |
| --- | --- |
| A1：统一 bootstrap 与数据域 | store-lock、app 组合入口、launch/CLI 适配、DSH host 元数据、登记意图/恢复；先证明所有启动路径互斥与三系统本机 IPC/权限。没有原生平台证据的格保持未验收 |
| A2：可重试 drain/exit | HostControl、现有 catalog/Tasks/resources/components 的 deadline/收尾接点；管理通道留存，失败阶段重试、同 ID 幂等、仅自己 worker 强退；不实现新调度器 |
| A3：owner WebUI 与入口收口 | 配对/会话/CSRF、所有旧管理/事件/产物旁路；MCP 开关接线另挂 EntryControl；通过后再接真实托盘/管理页 |

A1/A2 的测试可并行设计，合入需保持现有入口可用且不暴露半接线的管理 API。A3 是安装管理页真实开放的前置。B 复用 admission lease、退出安装事务与版本引用；C 复用 gate/generation/owner resume，但其配置冻结、幂等输入和真实 DSH 跨重启门禁独立验收。

以下测试 ID 承接 D01 与 RFC A，不新建平行工作包：

- **D01.H01**：launch/serve/本地 CLI/stdio/嵌入式持久 createApp 竞争，最多一 owner；两个 attach generation 相同；路径别名一致，硬链接/网络盘限制明确。
- **D01.H02**：不同 settings/组件根/PDF 配置冲突拒绝；临时 owner 拒绝全部外来 attach；CLI 不退出所附加的常驻 owner。
- **D01.H03**：无 ID 存量升级、登记锁竞争和每个意图写入故障点；全部既有对象 ID 保留且只产生一个域 ID。
- **D01.H04**：登记缺失/损坏/不可写、文件替换、迁移/副本/跨机首次带入；无 TTY 及时退出，零业务受理/模型调用；恢复条件变化拒绝，活 owner 不被抢占。
- **D01.H05**：旧 generation 写请求拒绝；P04 handshake/stateRevision 一致；bridge 未启/退出后不伪造 barrier；断线不显示 stopped；释锁后仍存活的旧 IPC 不被当 owner、不签新会话，下一 generation 可安全启动。
- **D01.H06**：drain 与任务受理/安装提交/下一模型片段竞争；关门后零新增受理/派发，已入场事务可解释提交或回滚。
- **D01.H07**：catalog、task、worker、storage、释锁和发现清理各阶段超时/失败；同预算传递，管理可查。释锁前 instance/锁保持；释锁后的失败不重开库、不删新 generation 记录，控制器正确区分 stopped 与 cleanup unknown。重复 exit 原 ID 且只推进未完成阶段。
- **D01.H08**：翻译/导出 checkpoint 与导入取消、安装回滚；上游已发未知结果不自动重发；任务服务 drain 失败不提前撤销必需观察者。
- **D01.H09**：强退确认过期/重放/残留变化/复用 PID；不误杀共享进程，不早释锁；正常超时从不触发 force。
- **D01.H10**：bootstrap 过期/重放/跨源/错域/重启与撤销；匿名/业务令牌不能安装、退出、读私有事件或产物；所有兼容别名/通用 call 无旁路。
- **D01.H11**：关窗任务继续；重复 launch/重开视图；未配对页面只提示配对；纯 serve 提示手动重启。
- **D01.H12**：授权后的旧业务 fixture 与新路径对照，Record/Snapshot 不漂移，导出零模型调用；保留旧匿名升级提示。
  MCP 配置另按 [RFC 验收 A](control-admission-rfc.md#验收与实施顺序) 对照保存值与实际入口。已保存开启时，`--no-mcp` 启动和普通重连均为关闭，无参数重启恢复开启。从已保存关闭出发，授权临时开启后重启仍关闭，显式保存开启后重启为开启。

## 10. 这次检查与尚待定案

本次只做静态源码核对、机器 schema/正反例、文档链接与 diff 检查，未运行新的宿主代码、真实跨进程/DSH/Windows 安装测试。执行结果见[设计检查记录](../../plan/0.1.x/evidence/host-control-design.md)。不据此标 D01、D05、P04 或 A 已完成。

A1 尚需运行验收的包括：§4 已定的 POSIX 私有目录/socket DAC 与 Windows pipe token/DACL 方案；DSH 元数据域及旧版拒写策略；文件身份、刷盘与恢复证据的具体实现。15 秒等待/60 秒凭证是候选值，平台测试可调整但不能减弱上述语义。桌面框架、外部业务授权全套、插件第二包与单文本冻结仍在各自工作包，不阻塞当前设计评审。
