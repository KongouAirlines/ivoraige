# W02 项目基础先行切片实施记录

- 核验时间：2026-12-02T16:31Z（本机 2026-12-03）。
- 分支：`codex/0.1.x-w02-project-foundation`；从本轮 fetch 的 `origin/main` `72ecba51128592fab052329c4312dd84f7dbf60d` 开始。
- 状态：项目基础分支实现与 Windows 验证可审阅。首次 Host/Web 阻塞保留为历史记录，后续复核及已有文档显式加入的证据见文末；不代表完整 W02、U01、W03 或桌面包交付。

## 接续核对与实现

基线已经有真实 Records、导入 Tasks、单 owner Host、`background: true`、欢迎页/文档页导入、`#/tasks/<taskId>` 恢复及成功结果打开。没有持久项目对象。本切片复用这些边界：

- 同一 DSH Records 域新增 projects 表；创建/列表/按 ID 查询真实项目，文档与独立导入任务保存 projectId。项目无删除/转移接口；旧行不回填项目。
- `Tasks.importDocument` 在明确项目上下文中始终异步受理。源尚未提交时只有 taskId，提交后原任务指向实际 documentId；失败或取消不产生假文档。
- 新项目页沿用 Upload、TaskCard、DocumentCard 和工作台。任务深链为 `#/projects/<projectId>/tasks/<taskId>`；项目页从后端范围查询取记录，不能靠浏览器设置归属。
- 最近聚焦任务仅保存地址提示，刷新或新页面仍读后端原任务。URL 可独立恢复，浏览器记录不参与后端归属判断；无归属任务及 `#/tasks`、旧工作台路径保留。
- 同源文档保持原去重键和单文档身份。归属不同（含未归属）时拒绝隐式复用。首个切片的 `addProjectDocument` 仅接收未归属文档并保留 ID、来源、修订和任务引用；项目页/文本工作台的后续 UI 接入见文末。
- scoped task 查询校验项目/任务关系，跨项目返回 NOT_FOUND；启动及中断导入恢复校验持久归属。恢复不重新提交源文件。
- HTTP 只映射已注册 operation，沿用 owner cookie / CSRF；新字段未传时保留旧导入受理语义。没有新增专用 CLI 子命令、MCP 工具或独立持久化 owner。

## 版本与兼容

API 仍为 2.0；document/record/snapshot 载荷版本、绑定、修订、reuseKey、旧任务 ID 沿用。DSH `ivoraige_records` 存储单元首次项目写入按需升级到版本 4，未使用项目的旧库维持已有版本。新增空表不批量改写存量行，项目写入后的旧程序回退须恢复一致备份，不能仅降版程序。协议详见[v2 项目补充](../../../requirements/v2.0/03_API-protocol_v2.0.md#project-foundation)，操作见[项目指南](../project-foundation-guide.md)。

## 已运行的验证

环境为 Windows、Node **26.12.1**（支持范围内，非默认固定 26.13.0）。通过 `npm ci` 安装仓库锁定依赖，DSH 源码固定为 `639ed015397290b3745d163aafe02ffee4aa3f84`。没有放宽安装脚本审批、owner 权限门禁或登录设置。

| 验证 | 观察结果与边界 |
| --- | --- |
| `npm run build` | 最终构建通过；DSH 与 WebUI 构建成功 |
| `node --test test/projects-domain.test.mjs` | 5/5 通过：真实 DSH SQLite/Records、Tasks 和 operation catalog；按需 v4 升级、重开项目与原 task/document、空 TXT 失败、排队取消、显式加入与跨项目冲突、未知项目受理前拒绝、无模型调用。测试独立挂载业务服务，**不覆盖 Host ownership/HTTP** |
| `node --test test/project-pages-ui.test.mjs test/welcome-import-recovery.test.mjs test/upload-ui.test.mjs` | 7/7 通过：离线 API 夹具下创建、重复 change 不重复提交、项目后台导入、重开同一任务、成功结果链接、跨项目错误与失败无假文档；旧首页/文档导入、旧任务书签和域范围恢复保持 |
| 上述两个集合最终合跑 | 12/12 通过；本地日志 `.test-tmp/w02-targeted-0.1.x.log` |
| 真实 Host/Web 新增测试 | `test/projects.test.mjs` 与 `test/project-recovery-ui.test.mjs` 共 4 项均在 owner ACL 前置检查失败，未进入真实项目业务；本地日志 `.test-tmp/w02-host-web-0.1.x.log` |
| 完整 `test/*.test.mjs` | 实施中运行，884 项：401 pass、470 fail、1 canceled、12 skipped；未通过。大量现有测试同样先于业务在 ACL 检查失败，另有 Windows helper/并发超时。独立重跑 `components.test.mjs` 的 `a failed upgrade preserves` 超时项后通过，不能把所有失败归为项目回归或声称全套绿色。本地日志 `.test-tmp/w02-full-suite-0.1.x.log` |
| Orca 浏览器合成预览 | 仅含标明“离线界面检查”的合成项目/任务，检查项目列表、日夜主题和 390px 窄屏；窄屏 document scrollWidth 为 390px。修正长名称挤压刷新按钮后重新查看截图。不是实际 owner/持久恢复验收，预览服务与临时页已关闭 |
| 机械与提交检查 | UI detector 无发现，`git diff --check` 通过；未改文案草稿、私有评估数据或环境审批 |

## 首次验证的阻塞与后续验收

真实启动返回 `PRECONDITION_FAILED`，details.reason 为 `owner-permissions-unverified`。Windows ACL worker 报测试目录祖先存在 `replaceable ancestor`，包括临时 registry 和测试注册目录。保留门禁，没有改祖先 ACL、伪造 owner、降级传输或把测试标记跳过。

在符合既有安全要求的 Windows 测试环境恢复执行后，先运行：

```text
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/projects.test.mjs test/project-recovery-ui.test.mjs
```

该 HTTP/DOM 集成测试使用真实 startHost、session 交换、HTTP handler 和 SQLite，计划覆盖：Web 创建项目→一次上传 TXT→保持真实队列待处理→关页并清空页面存储后从原地址重开→相同 taskId→完成后实际 documentId→原文工作台；另验跨项目、失败及旧 `#/tasks`。本机尚未跑到这些断言，也尚无真实浏览器 owner、SSE 多页面同步、Node 26.13.0 或其他平台证据。随后补全既有整套回归，再决定是否接受切片。

完整模板/实例工作流、Git 保存、托盘、正式安装包和独立普通翻译页保持原工作包规划。未新建、推进或关闭 follow-up ID。

## 复核：受保护临时目录与真实 Host/HTTP

- 另建只允许当前 Windows 账号访问的测试临时目录，未修改现有目录 ACL 或放宽 owner 门禁。第一次复跑有两条真实 Host 用例通过；另有一次 Windows pipe 超时。Web 用例的授权请求已返回 200，但供测试运行的 Node fetch 拒绝另一 JS 环境的 JSDOM AbortSignal。统一测试夹具使用 Node 的 AbortController/AbortSignal，不修改业务代码。
- 随后在同一隔离 Windows 环境、Node 26.12.1 串行复核：16/16 通过，包含真实 owner + HTTP + SQLite + JSDOM 的创建项目、一次 TXT 提交、关页后原任务恢复、打开实际结果文档，以及跨项目、失败和旧任务链接。
- 上述集成不是实机浏览器或 WebView2 验收。完整回归和其他平台结果须单列，不以 16 项专项通过取代。

## 已有文档显式加入与项目内导航

2026-12-02T17:31Z 起复核；接续基线为首次 Host/HTTP 复核后的实现，保留它的 Node/JSDOM signal 修复与前次文档调整。本轮没有改后端 wire、Records schema、Host 权限或模型配置。

项目页增加真实未归属文档选择器；文本工作台提供选择目标项目的同一操作，已有译稿不要求先重建或重新导入。两处共用 `ProjectDocumentJoin`，只调用既有 `addProjectDocument` HTTP 映射，成功后读回/应用后端归属。候选读取失败时禁止提交；已有其他归属的文档不进入候选，过期选择的跨项目冲突刷新候选并显示错误。加入不会自动保存或接受当前编辑；工作台的所属项目链接在存在未保存修改时先确认离开。

项目列表沿用后端 updatedAt 排序，加入后读回真实项目与成员；不新增“最近项目”持久化或浏览器归属真相。项目内已有任务的 ID 不变，链接进入该项目内详情；工作台的已归属任务沿相同项目上下文导航。旧全局文档/任务书签及未归属恢复保持，不增加新的全局任务入口。

独立普通翻译页目前不存在；现有文本导入、翻译任务、人工草稿和接受修订都承载在真实 Document/Records 上，已经可通过此入口加入。未来 U01 复用同一加入操作，不把当前工作台称为已实现的独立普通页。未实现流程选择/运行、W02.admission-text、完整 W01/W03、Git 或托盘。

### 本轮验证

Windows、Node 26.12.1，构建沿用固定 DSH。仅在测试进程内将 TEMP 和 TMP 指向本次指定的受保护临时目录；没有修改现有 ACL、批准或登录设置。

| 验证 | 观察结果 |
| --- | --- |
| `npm run build` | 通过 |
| 串行专项（下列命令） | 19/19 通过，0 跳过、0 失败；本地日志 `.test-tmp/w02-membership-serial-0.1.x.log` |
| 实际 Host/HTTP + JSDOM | 项目页加入、双页面真实 SSE 失效后重读候选、刷新/重开成员、项目列表排序、原任务导航、旧全局深链、跨项目过期选择冲突均通过 |
| 文本翻译成果与模型边界 | 可控模型经现有翻译 Tasks 首次调用 1 次，随后保存人工草稿；加入与重开后仍为 1 次。除 document.projectId 外，完整记录深比较一致，来源、接受修订、草稿、任务引用保留；未保存编辑及取消离开确认也保持 |
| 独立浏览器 + 真实 Host | 在 Orca 浏览器分别从项目页和文本工作台加入两份原创合成 TXT，任务深链进入所属项目，工作台仍显示未保存编辑。收尾时对照后端记录，2 份文档除归属外均完全保留，文档总数仍为 2、总模型调用 0。本地对照 `.test-tmp/w02-membership-browser-0.1.x.json`，项目页/工作台夜间截图为同目录 `w02-membership-project-night-0.1.x.png` / `w02-membership-workbench-night-0.1.x.png` |
| Edge 优先检查 | 浏览器连接器报 native pipe / browser access host 不可用。另尝试原生 UIA，新测试标签页未保持为活动页；停止交互，未覆盖正在使用的其他页面。**Edge 的应用路径未验收**；以上浏览器结果仅属于 Orca，不能替代 Edge 或 WebView2 |
| UI 机械检查 | detector 返回空结果；`git diff --check` 通过 |

```text
node --import ./test/fixtures/host-test-env.mjs --test --test-concurrency=1 --test-timeout=180000 test/projects.test.mjs test/projects-domain.test.mjs test/project-recovery-ui.test.mjs test/project-pages-ui.test.mjs test/workbench-selection-ui.test.mjs test/welcome-import-recovery.test.mjs
```

完整回归按相同 TEMP/TMP 使用 `--test-concurrency=2`，结果补记于下方。真实翻译提供商、独立 U01 页面、其他平台、正式包与 Edge/WebView2 本轮没有验收；不据此扩大项目基础切片范围。follow-up ID 无新增、推进或关闭。

最终代码（含所属项目链接的未保存编辑保护）在串行专项后完整复跑：**894 项，880 通过、14 跳过、0 失败、0 取消**，耗时 340.20 s。本地完整日志 `.test-tmp/w02-membership-full-0.1.x.log`；14 项跳过不计为已验证能力。

```text
node --import ./test/fixtures/host-test-env.mjs --test --test-concurrency=2 --test-timeout=180000 test/*.test.mjs
```

## 审阅修复：中断导入与 v4 存储布局

2026-12-02T17:47Z 起复核，在文档加入功能完成后处理首轮独立审阅的两项发现。以下结果追加保存，不替代前述 894 项回归、真实 SSE 或 Orca 浏览器证据，也不把 DOM 测试称为 Edge 实机验收。

- **提交文档后加入项目、任务尚未完成**：恢复不再把旧任务缺失的 projectId 当作“文档必须仍未归属”的约束。已提交文档在此窗口显式加入项目后，恢复保留原 taskId、原 projectId 缺失状态、来源和修订；项目内查询通过实际结果文档关联该任务。任务显式保存的项目仍须与目标完全一致，显式项目不符或目标不存在仍失败，不移动/重新加入文档，不重新导入或调模型。
- **避免拒绝的复用被误当作可恢复提交**：已有目标和并发创建中的目标先通过原有归属检查，再给复用任务写入 preparedDocId。新建目标仍在提交前记录检查点，并在等待该检查点落盘前预留同源创建 promise，保持并发去重。归属冲突的无项目重导入不能留下一个重启后会被误报成功的目标标记；没有新增 schema 字段或放宽正常导入的归属检查。
- **残缺 v4 库**：`verifyLayout` 对 unit version 4 强制要求项目表存在，预检在创建 DSH storage context 之前返回 PRECONDITION_FAILED，不自动补空表。回归确认失败后表仍不存在、版本仍为 4、SQLite 字节不变。v1/v2/v3 的合法缺表库继续打开，旧记录不改写；首次创建项目后才升至 v4。不存在的文件、空 SQLite 与尚无 Records 单元的 DSH 库也可正常初始化。

构建通过。新增回归在修复前复现 4 项失败（合法加入恢复、两条冲突检查点路径、v4 缺表），另有 4 项旧/新库兼容案例通过，本地日志 `.test-tmp/w02-review-reproduction-0.1.x.log`。修复后相关串行回归 **60/60 通过、0 跳过、0 失败**，覆盖 Records、项目、存储门禁及既有 PDF 提交/恢复路径；日志 `.test-tmp/w02-review-serial-0.1.x.log`。其中并发回归将创建者阻塞在检查点写入之前，同时发起同项目与无项目请求，验证只插入一份文档、合法复用保留 ID、被拒绝请求不写准备目标。

```text
node --import ./test/fixtures/host-test-env.mjs --test --test-concurrency=1 --test-timeout=180000 test/projects.test.mjs test/projects-domain.test.mjs test/retention-domain.test.mjs test/pdf-import-tasks.test.mjs test/records.test.mjs
```

本轮继续使用 Windows / Node 26.12.1 和既有指定的受保护 TEMP/TMP；未改 ACL、批准或登录设置。修复不改变 UI、HTTP 字段、API 2.0 或存储版本；Edge/WebView2、其他平台和真实翻译提供商的未验证范围保持原记录。follow-up ID 无新增、推进或关闭。

在上述串行验证之后，以并发度 2 完整复跑：**902 项，888 通过、14 跳过、0 失败、0 取消**，耗时 296.53 s。相较上一阶段新增 8 项针对性回归；本地日志 `.test-tmp/w02-review-full-0.1.x.log`。这次完整回归不替换此前 894 项记录，也不增加实际浏览器或平台的验收声明。

## 审阅修复：迟到响应与项目时间戳

- 创建项目和项目内导入保留已有业务操作，仅在仍处于提交时的页面访问时自动跳转。导入在读取文件前记录这次访问；离开后再返回同一路径也不会被旧响应拉走。
- 项目更新时间用于列表排序。在任务、结果文档或显式加入已写入后，更新时间写入失败不影响主操作的应答或任务入队。仍使用原任务/文档 ID；不更改 API 2.0、记录与存储版本、项目归属规则。

新增 3 项回归在原提交 `d1e4c67` 均复现（两项迟到跳转、一项注入更新时间写入失败）。Linux / Node 26.13.0 构建通过，项目 API/域、浏览器夹具、欢迎页和上传、设置及编辑、Records、存储门禁及 PDF 导入共 10 组 **82/82 通过**。其中 SQLite 故障注入覆盖入队、文档写入、显式加入及重开后的持久状态。另尝试 5 项真实 owner WebUI 集成测试，云环境拒绝 Unix socket 监听（EPERM），未进入应用验证；不替代实际浏览器或 Edge/WebView2 验收。

加入候选列表按 Owner 快照中实际影响候选的字段刷新，任务进度不触发候选分页重读。Windows 下实际 Owner HTTP/SSE 与构建后 WebUI 的双入口回归确认：任务进度更新后两个候选读取计数不变；另一客户端创建项目或改变文档归属仍会刷新。手动重试和冲突后的刷新保留。

## 阶段 2a 组合复核

2026-12-08 的阶段 2a 组合在项目列表读取失败时提供只读重试，并区分导入操作是否可用与任务运行时是否启用。仅启用 Records 的项目仍通过项目范围的任务列表读取历史任务详情，不调用需要 Tasks 的等待接口，也不显示不可用的任务操作。任务兼容入口仍可达，侧栏不设独立任务页。未改变 API、存储或归属规则。

云 Linux / Node 24.22.3（兼容版本）重新构建 WebUI，`project-pages-ui.test.mjs` 和 `projects-domain.test.mjs` 合计 **15/15** 通过：前者使用构建后 WebUI 和模拟 owner API，后者使用真实 DSH、SQLite 与 operation catalog。旧首页和文档入口的排队导入与恢复、PDF 上传选择另以 `welcome-import-recovery.test.mjs` 和 `upload-ui.test.mjs` 验证 **5/5** 通过，导入响应由测试夹具提供。这些测试不覆盖套接字或实际浏览器。本组合未据此宣称通过 Windows、真实 owner HTTP/SSE 或 Edge/WebView2 验收；以上历史分支结果不替代组合验收。
