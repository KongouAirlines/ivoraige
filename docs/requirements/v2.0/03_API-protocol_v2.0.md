# ivoraige API 协议规格 v2.0

后续入口（2026-10-19）：[0.1.x 契约草案](../0.1.x/contracts.md)提出操作注册、跨域事件、适配器与兼容迁移目标。对应实现 PR 必须声明启用范围与旧协议兼容；本文版本及现有 `API_VERSION` 不因规划目录改名而改变。

版本：v2.0｜2026-10-03 审阅修订｜状态：协议设计，三入口（CLI/MCP/WebUI）与外部插件（Zotero）共同遵守；不代表已实现。

上位文档：[01_设计与验收基线 v2.0](01_design_v2.0.md)（下称《设计》）。本文只定义协议：端点、schema、错误码、SSE 事件、sidecar 协议、认证与安全。业务规则以《设计》为准；词库字段随词库结构研判调整，本文术语部分只锁定传输形状。

当前工作台只实现本文的一部分；下文明确标注“当前实现”的规则为该阶段的线上协议，其余仍是后续目标，不因当前尚未装配而删除。当前入口为 CLI、HTTP、WebUI 与 MCP（stdio／Streamable HTTP）；可选 BabelDOC sidecar 已支持原生文本英文 PDF 导入和中文单语 PDF 回放。EPUB、OCR、双语 PDF、跨引擎映射、RAG、Zotero 桥及非回环认证仍待实现。MCP 的当前用法见 [0.1.0 MCP 指南](../../plan/0.1.0/mcp-guide.md)；本节区分已注册工具与后续目标，不以代码存在代替客户端验收。

**0.1.0 实现边界**：翻译入口当前从 DSH 已保存的模型选择取路由，不接受请求级 `profileId`；§3.2 中携带 `profileId` 的字段属于后续协议。非 `none` 的术语约束集合没有可用的词库写入或组装 API；内部 `setConstraints` 只支持保存约束标识并做修订适用性检查，尚未实现按术语 scope 筛选、匹配和组装。下文完整术语 schema 与算法仍是 v2.0 设计目标。

## 1. 总约定

### 1.1 传输与版本

- HTTP API 前缀 `/api`，当前版本 `"apiVersion": "2.0"`。所有响应 JSON 顶层含 `apiVersion` 字段；CLI `--json` 输出与 REST 响应**同一份序列化结构**（schema 共用 zod 定义，CLI 只是换 stdout）。
- 破坏性变更升级 `apiVersion` 并保留旧版本端点至少一个次版本；新增可选字段不算破坏。
- MCP tools 的参数复用同一份 zod schema（当前使用 `@modelcontextprotocol/server` 2.4.0 注册），业务结果复用内核操作的 `apiVersion` 字段与数据结构，命名 `ivoraige_<verb>`，见 §6。

### 1.2 认证与安全（照搬 DSH 凭据体系）

- 默认绑定 `127.0.0.1`，此模式下**不要求 token**（回环即边界）。
- `--host` 放开非回环监听时：首次启动由 `dsh-credentials-local` 生成命名凭据 `ivoraige.local-token`（32 字节随机，hex）；客户端必须携带 `Authorization: Bearer <token>`，缺失或错误一律 `401`。
- WebUI 同源部署：页面引导时经 `/api/auth/bootstrap`（仅回环可访问）取 token 注入内存，不落 localStorage。
- **DNS rebinding 防护**：校验 `Host` 头，只接受 `127.0.0.1`、`localhost`、`[::1]` 或显式配置的主机名；不匹配返回 `403`。
- **CORS**：默认 `Access-Control-Allow-Origin` 不下发（即拒绝一切跨域页面调用）；仅当用户显式配置允许来源时才输出对应白名单。
- SSE 走同一认证；`EventSource` 不支持自定义头，故 SSE 端点额外接受 `?token=` 查询参数（仅非回环模式需要）。

**当前实现限制**：`serve` 只允许回环地址，传入非回环 `--host` 直接返回 `INVALID_ARGUMENT`；命名 token、`/api/auth/bootstrap` 与非回环 SSE 认证尚未装配。当前 HTTP 校验 Host 与同源 Origin，不下发跨域许可。上面的非回环规则保留为目标协议，不能据此宣称当前可安全对外监听。

### 1.3 错误信封与错误码

所有非 2xx 响应：

```json
{ "apiVersion": "2.0", "error": { "code": "NOT_FOUND", "message": "...", "details": { } } }
```

| HTTP | code | 含义 | CLI 退出码映射 |
|---|---|---|---|
| 400 | `INVALID_ARGUMENT` | 参数/用法错误（zod 校验失败在 details 给出路径） | 2 |
| 401 | `UNAUTHORIZED` | token 缺失或错误 | 2 |
| 403 | `FORBIDDEN_HOST` | Host 头不合法 | 2 |
| 404 | `NOT_FOUND` | docId/taskId/unitId 不存在 | 3 |
| 409 | `CONFLICT` | 并发写冲突（修订版本过期、同类任务在跑） | 3 |
| 412 | `PRECONDITION_FAILED` | 前置不满足（如无 accepted 译文而导出） | 3 |
| 502 | `UPSTREAM_FAILURE` | 模型/解析 sidecar 失败，details 含 stage 与上游摘要 | 4 |
| 503 | `COMPONENT_MISSING` | sidecar/权重等组件缺失，details 含安装指引 | 3 |
| 500 | `INTERNAL` | 未预期错误，details 含 traceId（对应日志行） | 4 |

任务被取消时，任务状态接口返回 `state: "canceled"`（200）；直接请求中的操作被取消返回 499 语义以 `UPSTREAM_FAILURE` + `details.canceled: true` 表达，CLI 映射退出码 5。

### 1.4 并发与写冲突规则（落实《设计》遗留缺口）

- **修订乐观锁**：写新译文带 `baseRevisionId: Id | null`，指该 `(unitId, targetLang)` 当前最新修订，无修订时为 null；不一致返回 `409 CONFLICT`，details 携带最新修订，由调用方决定合并或重试。
- **accepted 翻转**：接受／回退／取消接受带 `expectedAcceptedRevisionId: Id | null`，与当前 accepted 比较；要接受的版本由 URL 的 revisionId 指定，不能与乐观锁字段混用。两个入口同时改变同一 `(unitId, targetLang)` 的接受版本，后到者 409。接受旧修订仍须检查当前来源、上下文及目标约束，失效时返回 412，不因它曾被接受就绕过适用性检查。
- **同类任务互斥**：同一 docId 上 `translate`/`export`/`rag` 各允许一个在跑任务；重复提交返回 `409 CONFLICT`，details 含在跑 taskId，调用方可选择 `attach`（订阅已有任务）或取消后重提。
- **import 幂等**：`sourceId + 内容指纹` 命中已有 Document 时返回既有 docId 并置 `deduplicated: true`，不新建。
- **当前模型设置写入互斥**：有 `queued`／`running` 翻译任务时，模型路由／选择或命名凭据写入返回 `409 CONFLICT`；先暂停任务，再修改设置。翻译任务的提交／恢复与设置写入经过同一入场串行化，避免任务开始期间切换模型。

## 2. 核心 schema（zod 逻辑定义，字段名为线上形状）

```ts
// 公共
type Id = string;                       // nanoid，URL 安全
type ISODate = string;

interface Document {
  id: Id; sourceId: string; format: "pdf" | "epub" | "md" | "txt" | "docx";
  language: string;                     // BCP-47
  title: string; origin: "manual" | "zotero" | "cli" | "mcp";
  externalRef?: string;                 // Zotero item key 等
  unitCount: number; translatableCount: number;
  availableOutputs: string[];           // 已装输出实现与来源绑定共同决定
  warnings?: string[]; sourceCoverage?: Record<string, unknown>; // PDF 捕获覆盖与人工核对提示；新记录的 summary 含 unitCount、callbackCount、uncalledCount、auditOnlyLineCount、emptyUnitCount，旧记录可无 summary；后两项可与 uncalledCount 重叠
  importedAt: ISODate;
}

interface Unit {
  id: Id; docId: Id; order: number;
  kind: "heading" | "body" | "caption" | "formula" | "code" | "reference" | "other";
  sourceText: string; context?: string;
  locator?: Record<string, unknown>;    // 适配器自定义：{page, block} / {spinePath, elementIndex} ...
  translatable: boolean;
  targetLang: string;                   // 本次查询的译文视图，不是原文属性
  acceptedRevisionId?: Id; draftRevisionId?: Id;
}

interface Revision {
  id: Id; unitId: Id; targetLang: string; text: string;
  origin: "machine" | "human" | "imported";
  status: "draft" | "accepted" | "superseded" | "direct";
  copiedFromRevisionId?: Id;            // 从所选历史直接译文复制的草稿保留来源
  modelId?: string; promptVersion?: string; reuseKey: string;
  promptTrace?: { templateId: string; version: string; contentId: string; source: string;
    pluginId: string; featureId: string; configurationId: string; protocolVersion: string;
    fallback?: { from: string; reason: string } }; // 当前新增；历史修订可缺省
  createdAt: ISODate;
}

type TaskKind = "import" | "parse" | "translate" | "export" | "rag";
type TaskState = "queued" | "running" | "paused" | "succeeded" | "failed" | "canceled" | "abandoned";

interface Task {
  id: Id; kind: TaskKind; docId?: Id; targetLang?: string; state: TaskState;
  progress: { stage: string; done: number; total: number };
  mode?: "careful" | "direct";         // 直接翻译与补空白任务
  fillMissing?: true; retryFailedFrom?: Id; batchRetry?: true;
  cursor?: unknown;                     // 断点位置，种类自定义
  error?: { stage: string; unitId?: Id; message: string };
  stats: TaskStats;                     // 见下
  artifacts: Artifact[];
  warnings?: string[];                  // 已完成导出产物的非阻断提示，持久化且重启后可查
  promptSelection?: object;              // 当前逐单位翻译任务使用的提示词快照；旧任务可缺省
  label?: string;                        // 导入完成前标识来源
  result?: { document: Document; deduplicated: boolean; warnings: string[] }; // 成功的导入任务
  createdAt: ISODate; updatedAt: ISODate;
}

interface TaskStats {
  stageDurationsMs: Record<string, number>;
  llmCalls: number; reusedUnits: number; reuseRatio: number;   // reuseRatio = reused/(reused+llmCalls 对应单位数)
  tokens: Record<string, { input: number | null; output: number | null }>; // 按模型角色分；未知在线上传输为 null
}

interface Artifact {
  id: Id; docId: Id; contentMode?: "source" | "accepted-translation" | "direct-translation" | "current-translation";
  translationTaskId?: Id;              // 只用于直接翻译
  targetLang?: string; format: string; path: string;
  snapshotId: Id; revisionSetHash: string; createdAt: ISODate;
  warnings?: string[];                  // 对应本次输出的质量诊断，不改变冻结快照
}

interface ExportSnapshot {
  id: Id; docId: Id; contentMode?: "source" | "accepted-translation" | "direct-translation" | "current-translation";
  translationTaskId?: Id;              // 只用于直接翻译
  targetLang?: string;
  sourceBindingRef: string;             // 来源绑定标识（适配器私有）
  resourceVersions: Record<string, string>; // 输出所需资源的版本引用
  items: { unitId: Id; decision: { type: "revision"; revisionId: Id; status?: "draft" | "accepted" }
    | { type: "keepOriginal"; reason?: string } | { type: "skip" | "source" } }[];
  revisionSetHash: string;              // 创建时计算一次
  createdAt: ISODate;
}

interface RagChunk {
  id: Id; docId: Id; order: number; text: string;
  locator?: Record<string, unknown>;    // 与 Unit.locator 同形状，供"跳到原文"
  score?: number;                       // 仅检索结果携带
}
```

字段级规则：

- `tokens.*` 未知时 JSON 保留 `null`，界面显示“未知”，**绝不填 0**（沿用 ADR-0001 边界）。
- 单位查询与翻译／编辑／导出明确传 `targetLang`；accepted/draft ID 仅属于该语言视图，不在其他语言之间共用。按 revisionId 操作时从修订记录取得语言。快照引用不可变来源／译文清单，Artifact 的摘要不与任务结束时的最新记录比较。
- `locator` 是适配器自定义对象，但**必须**至少能回答"第几页/第几段"；协议不约束内部字段。
- 列表端点统一分页：`?cursor=<opaque>&limit=<n≤500>`，响应 `{ items: [], nextCursor?: string }`。万级 unit 列表不依赖全量拉取。
- 当前 HTTP 与 CLI 的列表响应在顶层另含 `apiVersion`，即 `{ apiVersion: "2.0", items: [], nextCursor?: string }`；适用于文档、单位、修订、任务、产物及快照列表。`nextCursor` 省略表示列表结束。

## 3. REST 端点

### 3.1 文档与单位

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/api/documents/import` | `{ path?: string, contentBase64?: string, format?: string, adapterId?: string, projectId?: Id, background?: boolean, language: string, sourceId?: string, externalRef?: string, title?: string, origin?: string, requestId?: UUID }`（JSON 中 path 与 contentBase64 二选一。二进制传输见下文。`language` 必填且不得为 `auto`） | 同步来源：`{ document: Document, taskId: Id, deduplicated: boolean, warnings: string[] }`；排队来源：立即返回 `{ taskId: Id }`，完成后从 Task.result 读取同一导入结果 |
| GET | `/api/documents` | `?origin=&format=&cursor=&limit=` | 分页 Document[] |
| GET | `/api/documents/{docId}` | — | `{ document: Document }`，项目文档详情可包含 `document.savedTargetLanguages`，按普通修订从新到旧列出已保存的目标语言。列表及状态事件不展开这些语言。 |
| GET | `/api/documents/{docId}/units` | `?targetLang=<必填>&filter=all\|untranslated\|draft\|accepted&cursor=&limit=` | 分页 Unit[]（含该语言 accepted/draft 修订 id，不内嵌全文） |
| GET | `/api/documents/{docId}/units` | `?view=current&targetLang=<必填>&limit=`，可选 `aroundUnitId` 或 `cursor`，仅允许 `filter=all` | `{ items, targetLang, outputFormats, coverage, retryGroups, previousCursor?, nextCursor?, firstFailureCursor?, nextFailureCursor?, firstOutdatedUnitId? }` |
| GET | `/api/units/{unitId}` | `?targetLang=<必填>`；可选 `docId`、`projectId`、`translationTaskId`（指定任务时前两项必填） | `{ unit: Unit, accepted?: Revision, draft?: Revision, directSuggestion?: { translationTaskId: Id, text: string } }`，只返回本项目、本文档、该语言的已完成直接译文；不创建、保存或采纳修订 |
| GET | `/api/units/{unitId}/revisions` | `?targetLang=<必填>` | 该语言 Revision[]（版本翻看数据源） |

当前内置来源接受 UTF-8 TXT／Markdown，以及在装配 PDF 组件时接受二进制 PDF；`format` 也接受已装配来源插件声明的格式标识符，可由路径识别。`adapterId` 可在同一格式有多个实现时显式指定来源适配器；省略时按匹配分数选择，并列最高分返回 `CONFLICT`。`contentBase64` 保留原始字节，PDF 不作 UTF-8 解码；HTTP JSON 请求体最多 10 MiB。`background: true` 将所选来源交给既有导入队列，受理即返回 `taskId`，可按该 ID 查询进度和最终文档。省略或传 `false` 时沿用适配器的原有受理方式。默认情况下，内置 TXT/MD 有界解析在请求内完成，返回已持久化的完成态 import Task。内置 PDF 解析异步执行，Task 在完成前无 docId，成功时 `result` 包含 document、deduplicated、warnings；可取消，失败后重新提交来源，不提供续跑。调用方须明确原文语言，当前没有自动检测。`path` 是服务端可访问的路径；浏览器小文件上传使用 `contentBase64`。原始 PDF 的受管理副本随 store 保留，供冻结快照重放。

**二进制导入**　宿主通过 `resourceLimits.binaryImportBytes` 声明此可选传输。仅 `POST /api/documents/import` 接受 `Content-Type: application/octet-stream` 的原始字节，`Content-Length` 必须为 1 至 67,108,864，且与实际长度一致。不可带查询参数。请求头 `X-Ivoraige-Import` 为 `encodeURIComponent(JSON.stringify(metadata))`，`metadata` 是导入参数对象，禁止再给 `path`、`content` 或 `contentBase64`。HTTP 层将字节转为同一操作的 `contentBase64`。沿用原有持有者认证、同源和 CSRF 校验、项目归属、受理结果、取消方式及错误封装。无效长度或元数据返回 `INVALID_ARGUMENT`。

工作台仅在服务端声明该能力且 PDF 超过 7 MiB 时选择二进制传输，最高 64 MiB。TXT/Markdown 及不支持此能力的旧宿主仍限制为 7 MiB。可用 PDF 插件的目录项可声明 `preferredForImport: true`，用于工作台选择默认项并显式发送 `adapterId`，用户的选择优先。命令行、MCP 与未指定适配器的操作仍按既有匹配规则执行。

<a id="project-foundation"></a>

### 3.1.1 W02 项目基础先行切片

该切片沿用 API 2.0；不是完整工作流协议。`Project = { id, title, createdAt, updatedAt }`，名称去除首尾空白后为 1–160 字符。Document 和独立导入 Task 可带可选 `projectId`。项目、成员和任务归属由同一 Records/SQLite owner 持久化，浏览器保存的路由不是归属依据。

| 方法 | 路径 | 请求 / 响应 |
| --- | --- | --- |
| POST | `/api/projects` | `{ title }` → `{ project: Project }` |
| GET | `/api/projects` | `?cursor=&limit=` → 分页 Project[]，最近更新优先 |
| GET | `/api/projects/{projectId}` | `{ project: Project }` |
| GET | `/api/projects/{projectId}/documents` | `?cursor=&limit=` → 仅所属项目的分页 Document[] |
| GET | `/api/projects/{projectId}/tasks` | `?cursor=&limit=` → 仅所属项目的分页 Task[] |
| GET | `/api/projects/{projectId}/tasks/{taskId}` | `?waitSeconds=` → `{ task: Task }`；与 `getTask` 一样需要 Records 和 Tasks，只有 Records 时仍可列出项目任务历史；任务不属于该项目时 `NOT_FOUND`，不返回任务内容 |
| POST | `/api/projects/{projectId}/documents` | `{ docId }` → `{ document: Document }`；显式加入尚无归属的文档，同项目重复加入幂等，其他归属 `CONFLICT` |

既有 `/api/documents/import` 增加可选 `projectId`。指定时须先验证项目存在，始终使用现有异步队列并返回 `{ taskId }`，即使 `background` 为 false；任务成功后查询其真实 `result.document` / `docId`。未指定时保留原受理方式、无归属语义和全局查询。所有新增路由沿用现有 owner cookie / CSRF 和 generic operation 的授权，不增加匿名旁路或其他用户的访问权。

同源去重命中文档时，只有归属完全相同才可返回原 documentId；不同项目或无归属与有归属不一致均报 `CONFLICT`，不隐式接收或复制旧文档。显式加入保留来源、修订与原任务 ID；已有无归属任务可通过结果文档关联被项目列出，原行不回填项目。失败、取消或尚未提交的导入无虚构结果文档。

重启恢复时，任务显式保存的 projectId 必须与已提交目标完全一致；缺失目标或显式上下文不符仍失败。原本无项目声明的任务，可恢复已提交后被显式加入项目的文档，保留原 taskId 与缺失的 task.projectId，不把加入动作回填为原导入上下文。新建目标仍先保存 preparedDocId 再提交文档；已有/并发目标复用则先核验归属，再记录 preparedDocId，防止拒绝的复用在中断后误报成功。尚未落库的来源仍不支持续传，不自动再次导入。

共享 operation 名称对应为 `createProject`、`listProjects`、`getProject`、`listProjectDocuments`、`listProjectTasks`、`getProjectTask`、`addProjectDocument`。本切片只接 WebUI/HTTP 和既有 generic operation；没有新增专用 CLI 子命令或 MCP 工具。`#/tasks`、`#/tasks/<taskId>` 与旧工作台深链保留，新增 `#/projects/<projectId>/tasks/<taskId>` 不替代它们。存储门禁与实际验收边界见[项目基础指南](../../plan/0.1.x/project-foundation-guide.md)。

### 3.2 翻译与编辑

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/api/documents/{docId}/translate` | `{ targetLang: string, unitIds?: Id[], mode?: "fast" \| "careful" \| "direct", fillMissing?: true, retryFailedFrom?: Id, retryFailedTaskIds?: Id[], documentContext?: true, termPreviewKey?: string, modelRef?: ModelRef, routesRevision?: number, requestId?: UUID }`，默认快速模式 | `{ taskId: Id }` |
| GET | `/api/documents/{docId}/direct-translations/{taskId}/units` | `?cursor=&limit=`，默认 100，最多 500 | `{ items, targetLang, outputFormats, coverage, nextCursor?, firstFailureCursor?, nextFailureCursor? }` |
| POST | `/api/operations/inspectDocumentTerms` | `{ projectId, docId, targetLang, cursor?, limit?, scanId? }`，仅宿主所有者 | `{ items, total, flagged, partial, chapters, canSetContext, reviewKey, refresh, scanId, nextCursor? }` |
| POST | `/api/operations/confirmDocumentTerm` | `{ projectId, docId, targetLang, reviewKey, source, target, scope: "source" \| "project" }`，仅宿主所有者 | `{ libraryId, revisionId, entryId }` |
| POST | `/api/operations/applyDirectTranslation` | `{ projectId, docId, translationTaskId, targetLang }` | `{ added, existing, outdated, preserved }`，分别表示新增草稿、已有译文、已失效和保留原文的数量 |
| POST | `/api/translate-text` | `{ text: string, sourceLang?: "auto" \| string, targetLang: string, profileId?: string }` | `{ documentId: Id, unitId: Id, revision: Revision }`（文本翻译页首轮） |
| POST | `/api/translate-text/regenerate` | `{ unitId: Id, targetLang: string, profileId?: string, previousRevisionId: Id }` | `{ documentId: Id, unitId: Id, revision: Revision }`（同一原文生成新修订，不改旧） |
| PATCH | `/api/units/{unitId}` | `{ targetLang: string, baseRevisionId: Id \| null, text: string }`；写 human 草稿修订，不自动接受 | `{ revision: Revision }`；baseRevisionId 过期→409 |
| POST | `/api/revisions/{revisionId}/accept` | `{ expectedAcceptedRevisionId: Id \| null }`（无 accepted 时为 null） | `{ accepted: Revision }` |
| POST | `/api/units/{unitId}/unaccept` | `{ targetLang: string, expectedAcceptedRevisionId: Id \| null }` | `{ accepted: null }`；保留修订历史 |

翻译操作沿用 API 2.0。快速和精细模式省略 `unitIds`、`fillMissing` 和 `termPreviewKey` 时选择全部可译单元。直接翻译初次处理整篇，禁止传入 `unitIds`。请求级 `profileId` 尚未装配。项目术语按受理时的选择冻结，无法装配的约束显式失败。独立的 `/api/translate-text` 与 regenerate 路径仍是设计目标。

**当前译稿**　能力 `current-translation` 启用以下增量。无 `view` 的单位列表、既有任务、修订锁、SSE 事件形状及默认导出模式保持原义。

- `listUnits` 的 `view: "current"` 返回当前语言的最新普通修订，必要时回退到已接受修订。每项带 `unit`、可编辑的 `text`、`decision`，按需返回 `origin`、`outdated`、保留原文的 `taskId` 和来源适配器提供的 `sourceText`、`readableText`。未翻译项标为 `{type:"missing"}`，其原文仅供阅读。覆盖总数在下述五项外另计 `missing` 与 `outdated`，失效修订不重复计入 `translated`。指定 `aroundUnitId` 时返回该段所在页，不允许同时提供游标。未知段落返回 `NOT_FOUND`。
- `mode: "careful", fillMissing: true` 只允许在有 `retryFailedFrom` 时传 `unitIds`。没有指定补译来源时只选择空白段以及未完成任务遗留、没有单独补译入口的失败段。并发保存时优先保留仍适用的同段修订。任务检查点与普通草稿一起写入，接受映射不变。对不合格响应沿用直接翻译的一次额外尝试和原文保留规则。凭据或传输失败仍会中止任务。
- 支持 `document-context` 的宿主允许在项目文档首次 `careful + fillMissing` 时传 `documentContext: true`。不得搭配补译。当前目标语言已有修订或任务时返回 `CONFLICT`。未显式设置约束的标题与正文将同章上下文写入原有 `effectiveContext`。省略标记保持旧行为。
- `inspectDocumentTerms` 不请求模型。前端仅在打开术语检查时扫描；翻页续用返回的 scanId，不重扫文档。已过期或作用域不同的 scanId 返回 CONFLICT，需重新检查。普通翻译通过当前译稿页的 canSetContext 元数据独立判断是否可启用上下文。`limit` 范围为 1–50，默认 12。每项含 `source,kind,count,chapters,expected,variants,issue,missing,examples,editable` 和可选的 `entryId,scope`。例句以 `unitId` 和从零起算的 `order` 定位。`issue` 为 `variants`、`mismatch`、`conflict` 或 `null`。`partial` 表示候选扫描触及大小限制。未归属所选项目的文档返回 `NOT_FOUND`。
- `confirmDocumentTerm` 要求同一次检查的 `reviewKey`，选择已列出的可编辑词形和 1–240 字符的译法。默认界面传 `source`，同时限制项目与来源。`project` 在当前项目内使用。修订或词库变化、规则不可编辑或试图改变已有条目范围均返回 `CONFLICT`。保存不提交翻译。
- `refresh` 带 `key,count,orders,protectedCount,protectedOrders,firstProtectedUnitId?,conflictCount`。数量按全文计算，两个序号列表各最多 12 个，均从零开始。宿主声明 `document-term-refresh` 后，向原翻译操作传 `mode: "careful"` 和 `termPreviewKey: refresh.key`，可传本次模型引用与超时。不能混用 `unitIds`、补空白、补译、`documentContext` 或显式提示词模板。范围为空或过期返回 `CONFLICT`，字段组合非法返回 `INVALID_ARGUMENT`。共用原任务状态，任务视图返回 `termRefresh: true`，不返回内部逐段校验数据。
- `retryGroups` 按已完成的补空白任务返回 `{taskId,count}`。补译时将 `retryFailedFrom` 设为该编号，传相同模式、标记和语言，沿用原模型、提示词及术语，跳过已经手改或成功补译的段落。没有可处理的段落返回 `PRECONDITION_FAILED`。
- `capabilities.features` 中的 `ordinary-text-requests` 表示宿主支持普通文本的可查询请求号。工作台可据此启用恢复。导入和直接翻译各自在发送前生成独立的 `requestId`（UUID，按小写处理）。导入限 `origin=manual`、`format=txt`、内联非空 `contentBase64`，不能同时指定 `projectId`、`path`、`sourceId`、`externalRef`、`adapterId` 或 `background=true`。翻译仅限 `mode=direct`。未带请求号时沿用原有任务编号。
- 同一数据目录内，导入任务号是 `import.text-{requestId}`，翻译任务号是 `{docId}.text-{requestId}`。同一作用域的请求正在受理或任务已入库时，重号返回 `CONFLICT`，不会改写任务或重复入队。回包丢失后按原号只读查询，未确认送达时不自动重发。
- `routesRevision` 取自确认目的地时 `getSettings` 返回的 `settings.revisions.routes`。指定时在同一次模型受理锁内核对，版本改变则返回 `CONFLICT`，重新确认前不向任何地址发送原文。
- 宿主声明 `draft-segment-retry` 时，补空白任务的补译请求可再传 `unitIds`（非空、无重复）。受理时每一项必须仍是该文档、目标语言和原任务的未修复失败段。任一不符即整体拒绝，返回 `PRECONDITION_FAILED`，不发模型请求。省略时处理该组全部剩余失败段。CLI 可用 `translate DOC --target-lang LANG --mode careful --fill-missing --retry-failed-from TASK --units ID`，MCP 使用相同的 `unitIds`。直接翻译继续拒绝选段。
- 宿主声明 `draft-batch-retry` 时，`careful + fillMissing` 可传 `retryFailedTaskIds`，列出至少两个不同的同文档、同目标语言的已完成补空白任务。可附 `unitIds` 精确选择非空且仍失败的段集合；与 `retryFailedFrom`、模型、超时及提示词覆盖互斥。参数冲突报 `INVALID_ARGUMENT`，未知或非本文件的草稿任务报 `NOT_FOUND`，来源未成功、语言不符或已无失败段报 `PRECONDITION_FAILED`。只收下指定任务仍持有的未解决失败段。如果任何冻结服务不可用，返回 PRECONDITION_FAILED（details.reason 为 blocked-retry-segments），列明每组不可用来源及段号，并提供 availableUnitIds。这次请求不创建任务；用户确认后可用 unitIds 只补译可用段。经本机 IPC 附加到旧宿主，或完整选择超出 1 MiB 单帧预算、未通过校验时，可能只收到错误原因。此时不要自动重试或推断可用段。CLI 使用 `translate DOC --target-lang LANG --mode careful --fill-missing --retry-failed-tasks A,B`，MCP 使用同名数组字段。
- 后台返回一个 `taskId`，任务视图用 `batchRetry: true` 表示逐段使用原配置的补译。按文档顺序推进同一个游标，暂停、恢复、取消及进度事件沿用原协议。失败段归入新的已完成任务，可用其编号单独或分组再补，仍沿用各段的原始设置。宿主重启后须显式恢复，关闭页面不影响宿主内已受理的工作。
- 当前译稿和直接结果的单元列表可带 `warning`。提示与产生修订的任务检查点对应。表格可恢复时先保留不合格单元格的原值，重新校验通过再提交修订和任务提示。导出只读冻结文本，人工写入仍须直接通过校验。
- `applyDirectTranslation` 检查所选项目、文档、成功的直接翻译任务及目标语言，只为没有普通修订且仍适用的译文建立机器草稿。保留 `copiedFromRevisionId`，不改变原任务和接受映射，不调用模型。重复应用不会重复新增修订。

**译稿检查**　通过操作目录的 `POST /api/operations/{id}` 供所有者使用，均需 `projectId,docId`。不向 MCP 注册，不改已有任务、SSE、快照或导出参数。

- `checkDocument` 再传 `targetLang,category?,cursor?,limit?`，默认 25、最多 100。返回 `total,counts,pageCount,canInspect,items,nextCursor?`。总数按提示项计，每项可含多个 `codes`。按类别码过滤，`segments` 可浏览全部可译段。单元项可带 `unitId,order,excerpt,translation?,values?,baseRevisionId,basisKey`。页项可有 `page,region?,more?`。页从 1 起，选区为原页左上角起的归一化 `[left,top,right,bottom]`。未提供适配器时文字检查独立可用，缺少精确定位时省略区域。
- `inspectSourcePage` 再传 `page,region?`，返回 `png,width,height`。只有带选区时执行本机 OCR 并附 `text`。不接收客户端文件路径。无查看能力返回 `COMPONENT_MISSING`。
- `suggestSegmentTranslation` 和 `saveSegmentCorrection` 再传 `unitId,targetLang,baseRevisionId,basisKey`，无普通修订时基准为 null。前者可带 `modelRef` 和代表整段的 `reading`，返回 `{text}`，不自动持久化。后者另传 `text`，按来源结构校验并返回 `{revision}`。基准修订或适用条件摘要不符时报 `CONFLICT`。保存沿用普通修订锁，不更新接受映射。

**直接翻译的补译与覆盖**　使用相同文档、`targetLang`、`mode: "direct"` 和 `retryFailedFrom` 指向已完成且存在失败段的直接任务。创建新任务时沿用原模型、超时、提示词和术语，拒绝覆盖这些参数。CLI 为 `translate DOC --target-lang LANG --mode direct --retry-failed-from TASK`。MCP 使用 `translate` 和 `direct_translation_units_list`。补译的进度只计入本次处理段，结果包含沿用的成功段。

- `coverage.total` 是已捕获单元总数，等于 `translated`（有译文）、`unchanged`（无需翻译）、`failed`（失败保留原文）、`excluded`（范围外非空）与 `empty`（空结构）之和。存在失败时可用 `firstFailureCursor` 和可选的 `nextFailureCursor` 跳到相应页，翻页保持相同的 `limit`。
- 原文保留决定为 `{ type: "keepOriginal", reason? }`。可译单元必须有原因，`not-needed` 表示无需翻译。失败原因包括 `request-envelope`、`context-echo`、`placeholder-mismatch` 和 `model-failure`（空答复或截断）。范围外和空结构沿用无原因的保留决定。直接模式在已识别的坏答复后最多额外请求一次，可能计费。失败保留原文会产生任务警告。`succeeded` 代表处理完成，调用方应另行检查 `coverage.failed`。
- `unit.completed` 的字段保持不变，表示已保存本段处理结果。保留原文不会生成修订。已完成的直接任务及其补译关系可跨重启读取。

文本入口首轮即建立持久 Document 和一个承载当前输入的 Unit，修订引用该 unitId；语言检测先解析为实际语言再落库。重新生成从已有 Unit 取原文，校验 previousRevisionId 属于该单位／语言；输入原文改变时走新的文本导入，不把不同原文混入同一版本组。版本翻看、接受和进入工作台复用上表接口及 documentId，无需二次搬迁临时状态。

### 3.3 输出与 RAG

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/api/documents/{docId}/export` | `{ contentMode?: "source" \| "accepted-translation" \| "direct-translation" \| "current-translation", targetLang?: string, outputs: { format: string, adapterId?: string, out?: string }[], snapshotId?: Id, translationTaskId?: Id, onMissingAccepted?: "fail" \| "skip" }` | `{ taskId: Id, snapshotId: Id }` |
| GET | `/api/documents/{docId}/artifacts` | — | Artifact[] |
| GET | `/api/documents/{docId}/snapshots` | `?targetLang=` | ExportSnapshot[]（发现可用快照；CLI `--snapshot` 的 id 来源） |
| GET | `/api/documents/{docId}/snapshots/{snapshotId}` | — | `{ snapshot: ExportSnapshot }` |
| DELETE | `/api/documents/{docId}/snapshots/{snapshotId}` | — | 无引用时 200；有引用 409 |
| POST | `/api/documents/{docId}/rag/build` | `{ chunker?: string, embedModel?: string }` | `{ taskId: Id }` |
| POST | `/api/documents/{docId}/rag/query` | `{ q: string, k?: number ≤ 50 }` | `{ chunks: RagChunk[], degraded: boolean }`（degraded=向量扩展不可用走退化路线） |

省略 `contentMode` 仍默认 `accepted-translation`。指定 `current-translation` 时冻结普通修订的编号和当时的 `draft` 或 `accepted` 状态，以及明确的原文保留决定。不允许传入 `translationTaskId` 或 `onMissingAccepted`。缺少译文或翻译条件发生变化时返回 `PRECONDITION_FAILED`，包含首个需处理的 `unitId` 和 `missing`、`outdated` 数量。回放已有快照时仍以冻结决定为准。

原文导出不传 `targetLang`，三种译文导出均需目标语言。仅直接译文导出使用 `translationTaskId`，它与已有 `snapshotId` 二选一，禁止传入 `onMissingAccepted`。当前译稿或直接译文的多格式导出受理后若单项失败，其他格式仍可生成。任务以 `failed` 记录失败项的序号和格式，`artifacts` 保留已完成项及 `outputIndex`，恢复时只补缺项。导出不请求模型。

首次导出在受理时生成冻结清单，outputs 内所有格式共用它；单格式也是长度为 1 的 outputs。`outputs[].adapterId` 可显式选择该格式的输出实现；省略时若有多个兼容实现则返回 `CONFLICT`。传 snapshotId 时复用原清单，并检查它属于该 docId／targetLang；缺项策略沿用该清单，不允许覆盖。省略 snapshotId 则按当前适用版本创建新清单。清单保存来源绑定、原文与资源版本以及各 unit 的选定 revision／保留原文决定，之后编辑不会改变它。

快照生命周期：只存引用与逐 unit 决定，默认永久保留，不自动过期。删除语义：`DELETE /api/documents/{docId}/snapshots/{snapshotId}` 在无 Artifact 引用时允许；有引用返回 `409 CONFLICT`，details 列出引用方 artifactId。来源资源由 import 记录钉住，快照删除不影响资源存续。

### 3.4 任务

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/tasks?state=&kind=&cursor=` | 分页 Task[] |
| GET | `/api/tasks/{taskId}` | `{ task: Task }` |
| POST | `/api/tasks/{taskId}/cancel` | 取消信号贯穿到在途模型调用 |
| POST | `/api/tasks/{taskId}/pause` / `/resume` | 暂停在 unit 边界生效；恢复从 cursor 续跑，校验持久化完成记录的适用性后跳过（包括尚未接受的精翻草稿）；未完成 unit 再做复用检查 |
| GET | `/api/tasks/{taskId}/events` | SSE，事件见 §4 |
| GET | `/api/events` | 全局 SSE（任务列表页用），事件同 §4 |

翻译修订、接受指针（快速模式）与 unit 完成记录／cursor 必须原子提交。启动恢复将遗留 `queued`／`running` 任务转为 `paused`，由用户显式续跑；`failed` 任务也可从已提交断点重试。完成记录失去当前适用性时，恢复返回 `PRECONDITION_FAILED`，不静默重译已完成段落。仅已提交结果具备不重复调用保证；请求已被供应商执行但本地尚未落库时崩溃，恢复可能再次请求该 unit。模型调用计数在调用前持久化，表示内核已登记的调用尝试；重试或未完成请求无法确认的 token 用量继续为 `null`。

上述断点恢复适用于翻译任务。PDF 导入任务独立于文档运行，完成前以 `label` 标识来源；`result.document` 只在成功后存在。导入失败或进程中断须重交来源，暂停／恢复不适用。

### 3.5 术语（形状锁定，字段随词库研判扩展）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/terms?library=&status=&q=` | 分页条目 |
| POST | `/api/terms/{entryId}/confirm` | 候选→已确认 |
| PATCH | `/api/terms/{entryId}` | 编辑；`baseRevision` 乐观锁同上 |

### 3.6 Zotero 桥（落实"RAG 构建挂什么附件"）

| 方法 | 路径 | 行为 |
|---|---|---|
| POST | `/api/zotero/translate` | `{ zoteroItemKey, pdfPath, targetLang, mode?, bilingual? }` → import(externalRef=zoteroItemKey) → translate → export；`{ taskId }` |
| POST | `/api/zotero/rag` | 同上前缀 → rag build → **额外产出两个可附文件**：`<title>.rag-manifest.json`（chunk 清单：文本、locator、嵌入模型、向量维度、构建时间；**不含向量本体**）与 `<title>.rag-report.md`（人类可读摘要：文档结构、chunk 数、检索入口说明）。RAG 索引本体留在内核存储，附件是"索引的可搬运描述"。 |
| POST | `/api/zotero/rag-translate` | rag 与 translate 并行，汇合后 export；附件 = manifest + report + 译文文件 |
| GET | `/api/zotero/task/{taskId}` | `{ task: Task, attachments: { path: string, suggestedName: string }[] }`（Zotero 插件按此挂附件） |

### 3.7 当前工作台能力与模型设置

下列端点已用于 TXT/Markdown 工作台，返回 JSON 时均遵循 §1 的 `apiVersion`／错误信封。它们补充当前实施子集，不改变后续 profile、词库及资产管理的目标协议。

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| GET | `/api/capabilities` | — | `{ features: string[], settingsPages: { id, label, order }[], inputFormats: string[], outputFormats: string[], components?: object }`；`settingsPages` 是已装配插件通过生命周期注册的有序纯数据描述，按 `order`、`id` 排序；非空时 `features` 才含 `settings`，卸载插件后页面消失。PDF 组件状态 `components.babeldoc` 为 `unchecked`／`ready`／`unavailable`，可带 `message`；已装配但不可用仍注册 PDF 设置页。配置只表示可尝试，首次操作前不能声称已就绪 |
| GET | `/api/settings/modelconfig` | — | `{ settings: { selected: { provider, model, timeoutMs } \| null, savedModels: { provider, model, timeoutMs }[], presets, publicPresets?: { id, label, model, baseURL }[], routes, credentials, revisions: { routes, selected } } }`；凭据只返回状态，不返回值；presets 提供固定版本目录候选；各候选可附带目录默认 `contextWindow`、`maxTokens` 与可选 `reasoningLevels`。客户端应容许字段缺省，账号可用性由服务商决定 |
| PATCH | `/api/settings/modelconfig` | `{ provider, model, api?, baseURL?, credentialRef?, contextWindow?, maxTokens?, reasoning?, compat?, reasoningEfforts?, timeoutMs?, select?, selectOnly?, newConnection?, allowCredentialDestinationChange?, routesRevision?, selectedRevision? }` | `{ settings: ... }`；`select: false` 只保存到模型列表，默认 `select: true` 保持旧版保存并选择行为；`selectOnly: true` 仅切换已保存模型，此时只接受 provider、model、selectOnly 和两个 revision 字段；`newConnection: true` 时须提供非空的 `api`、`baseURL` 及当前 `routesRevision`、`selectedRevision`，成功时 `settings.createdConnectionId` 返回系统分配的新连接 ID；DSH schema 校验，显式 revision 过期返回 409。修改路由及模型选择分两次 DSH 写入；若路由已持久化而第二次失败，错误 `details.partialSave` 为 `{ persisted: "routes", failed: "selected", revisions: { routes: number \| null }, connectionId?: string }`；其中 `selected` 指第二次 DSH 写入（保存模型列表及可选的当前选择）。新增连接发生此类部分保存时，`details.partialSave.connectionId` 是已持久化的新连接 ID，可在重新 GET 后用它定位连接。`savedModels` 读取时也会从已保存路由推导模型，因此失败后仍可能显示新模型，不能把列表显示视为第二次写入成功。已知内核错误码及冲突详情保留，其他第二次写入错误映射为 `UPSTREAM_FAILURE`。客户端须重新 GET 后核对，不能假设事务或自动重试旧 revision |
| POST | `/api/settings/modelconfig/preset` | `{ presetId, confirmed: true, routesRevision, selectedRevision }` | `{ settings }`。用户明确同意后选择 `publicPresets` 中的默认翻译服务。只复用同一预设、地址、模型和协议的免密连接，否则新建独立连接。无探测或生成。沿用上述冲突、在途任务保护和 `partialSave` 语义。若宿主未提供该操作则隐藏相应选项 |
| POST | `/api/operations/trialTranslation` | `{ modelRef: { connectionId, model }, sampleId, confirmed: true, routesRevision, selectedRevision }` | 宿主按能力公开，`ownerOnly`、`cancellable: request`，不注册 MCP 工具。仅接受[内置例句](../../../src/setup-samples.mjs)的 ID（`sunrise`、`weather`、`greeting`、`train`）。显式选择已保存的连接与模型，校验版本后经 DSH 发送固定指令、语言对和该例句。返回 `{ text, tokens: { input, output } }`，未报告的用量为 `null`。过期返回 `CONFLICT`，缺失引用返回 `PRECONDITION_FAILED`，生成失败返回 `UPSTREAM_FAILURE`。不创建任务、修改设置或自动重试。停止等待不能撤回已送达的请求 |
| PATCH | `/api/settings/modelconfig/preview` | `{ reference: { connectionId, model } \| null, selectedRevision, routesRevision? }` | `{ settings }`；兼容旧客户端而保留的引用元数据；不选择当前预览模型、不触发预览，也不阻止移除模型或连接 |
| GET | /api/desktop-preferences | — | 已配对的本机常驻宿主返回 {preferences}。同一用户会话与数据目录无可用托盘时值为 null。可用时包含 desktop、web 能力，startup 选择与下列布尔开关。login 表示 Windows 用户启动文件夹中存在该域的快捷方式 |
| POST | /api/desktop-preferences | 同源、会话与 CSRF 校验后仅接受一个字段。startup 取 desktop、web 或 tray，其余 login、autoHost、startMinimized、hide、minimize、desktopOnly 只接受布尔值 | 设置绝对值并返回托盘读回的 {preferences}。无托盘时返回 COMPONENT_MISSING，参数错误为 INVALID_ARGUMENT，保存失败或超时为 CONFLICT。拒绝自定义路径和宿主操作。超时后重新读取，不自动重放写操作 |
| GET | `/api/settings/locale` | — | `{preference}`，从 DSH 的 `locale.preference` 读取界面语言。原值为语言标签，缺省返回 `null` |
| PATCH | `/api/settings/locale` | `{ preference, expected? }`，新值可取 `zh`、`en` 或 `null`。`expected` 为原语言标签或 `null` | 返回已保存的 `{preference}`。`null` 清除显式选择。所有窗口经既有 `settings.changed` 失效通知重读。成功写入按宿主提交顺序生效 |
| GET | `/api/settings/first-run` | — | `getFirstRun` 返回 `{ progress }`，含步骤、版本和派生状态 |
| PATCH | `/api/settings/first-run` | `{ action, windowId, subscriptionId? }` 或 `{ action: "save", revision, changes, windowId? }` | `updateFirstRun` 返回同一结构。版本或窗口占用冲突返回 409 |
| GET | `/api/settings/translation-entry` | — | `{ preference: { mode, fixed, last, languages } }`；读取文本翻译进页偏好，`mode` 为 `remember` 或 `fixed`，`fixed`、`last` 是 `{ connectionId, model }` 或 `null` |
| PATCH | `/api/settings/translation-entry` | `{ mode?, fixed?, last?, languages?, expectedLanguages? }` | `{ preference }`；仅更新提供的字段。偏好在现有宿主配置中持久化，不改变正式默认、凭据或预览授权；引用失效不会阻止移除服务 |
| GET | `/api/ordinary/preview` | 查询参数 `connectionId`、`model` 一起提供或都不提供 | `{ preview }`；只读当前精确连接与模型的实际目的地、配置修订和上限等信息，或不可用原因；省略引用时仅解析正式翻译默认，不读旧预览引用 |
| POST | `/api/ordinary/preview` | `{ modelRef?: { connectionId, model }, revision, confirmed: true, sourceText, sourceLang, targetLang }` | `{ text }`；使用同一目标重新核验修订，过期返回 409，显式引用失效不回退。预览只发送允许的输入，不跟随重定向 |
| GET | `/api/settings/runtime` | — | `{ settings: { revision, translationTimeout: { overrideMs, effectiveMs, source, builtInMs, maximumMs } } }`；读取正式翻译全局请求超时；`revision` 是不透明字符串 |
| PATCH | `/api/settings/runtime` | `{ timeoutMs: number \| null, revision: string }` | `{ settings }`；正整数不得超过运行时计时器上限，`null` 恢复内置默认，不影响在途或历史任务；设置变更或宿主重启后的旧修订返回 409，须重新读取，不自动重试旧草稿 |
| POST | `/api/settings/modelconfig/impact` | `{ connectionId, model?, candidateBaseURL? }` | `{ impact }`；只读，列出关联模型、现用及旧版预览元数据引用、已有任务引用和移除阻塞；包含两项设置修订；候选端点若改变实际来源，仅返回确认要求及来源，不回传凭据值或 URL 详细成分 |
| PATCH | `/api/settings/modelconfig/connection` | `{ connectionId, api?, baseURL?, credentialRef?, reasoning?, compat?, allowCredentialDestinationChange?, routesRevision, selectedRevision }` | `{ settings }`；只写共享连接，省略项不改，`null` 恢复继承或清除，校验 DSH 路由；可能将凭据改送到另一来源时需显式提供 `allowCredentialDestinationChange: true` |
| POST | `/api/settings/modelconfig/remove` | `{ connectionId, model?, routesRevision, selectedRevision }` | `{ settings }`；未传模型时是移除整个连接，已用默认与宿主继承阻止移除，不改凭据或历史；第二步路由移除失败时报告 `details.partialSave: { persisted: "selected", failed: "routes" }`，重新读取后核对 |
| POST | `/api/settings/modelconfig/clear-selection` | `{ selectedRevision }` | `{ settings }`；仅清除当前翻译模型，不改预览引用或连接 |
| PUT | `/api/settings/credentials` | `{ ref, value, expectedConnection?: { connectionId, model, routesRevision } }` | `{ configured, source?, writable }` 等 DSH 凭据状态字段；秘密仅写入 `dsh-credentials-local`，响应不回显 `value` |
| GET | `/api/artifacts/{artifactId}/download` | — | 产物文件流；文件下载是 §1.1 JSON 规则的二进制例外 |

首次使用进度的读写仅对本机 Owner 入口开放，不投影为 MCP 工具。首次使用进度按设置目录保存。可写字段和枚举见[步骤表](../../../src/first-run-choices.mjs)，各字段第一项为缺省值。`changes` 只接受非空的字段子集。`revision` 是宿主本次挂载内的版本令牌，冲突或重启后重新读取并核对变更。`busy` 表示已有窗口占用引导，`translated` 按持久直接翻译结果计算，缺少记录服务时为 `null`。两者均只读。

更新 `setup`、`tour` 需要先以独立的窗口 UUID 发送 `claim`，保存时附同一个 `windowId`。活动窗口在 45 秒内用 `renew` 续期，退出用 `release` 主动释放。工作台还可在 `claim` 时带上当前已配对的状态流 `subscriptionId`。绑定的流结束即视为窗口不再占用。重连后同一窗口用新的订阅重新申请，已被其他窗口接手时让出引导。无状态流时沿用超时释放。占用只在当前宿主中有效，不作为鉴权。读写遵守原配对和请求校验。进度变更沿用 `settings.changed` 通知，读取结果不含窗口标识、用户文本、连接或凭据。

首次设置在保存语言时可传 `expected`（包括明确的 `null`），保存翻译方向时可传 `expectedLanguages: { source, target }`。两者分别比对操作前读到的值，任一项不符时对应写入返回 `CONFLICT`，保留另一窗口的修改。省略校验字段时沿用原有的按字段更新。

首次设置新建连接或补录缺失密钥时，`setCredential` 携带 `expectedConnection`。宿主在模型设置锁内检查路由版本、连接与模型、凭据引用的唯一归属和未配置状态。冲突时拒绝写入。路由保存成功但后续步骤失败时，入口重新读取设置以识别已保存的连接，不自动重发密钥。未携带该字段的常规凭据管理仍可更新已有密钥。

界面语言操作名为 `getInterfaceLocale`、`updateInterfaceLocale`。宿主装配设置时提供操作和通用设置页。旧宿主或无设置的内核组合使用浏览器语言显示已覆盖页面。设置页描述可增加可选字段 `labels`（语言键到文案的映射），原来的 `id`、`label`、`order` 保持有效。界面读取未知偏好时按系统语言回退，原值保留至用户主动修改。翻译参数、项目记录、导出快照和 API 版本沿用原协议。

初次启动可无模型配置，`selected` 为 `null`；若发起翻译时仍无选择，`POST /translate` 仍先返回 taskId，执行时模型服务抛出 `COMPONENT_MISSING`，任务随后记为失败。模型配置只存命名凭据引用，例如 `DeepSeek_API_TOKEN`；密钥值走凭据端点。`GET` 的 `credentials` 以提供商路由名为键，值是 DSH 的存在性与可写性描述，不是密钥。

模型配置 `PATCH` 中字段省略表示保留原值；`api`／`baseURL`／`credentialRef`／`reasoning`／`compat` 显式 `null` 表示删除对应路由覆盖。`contextWindow` 与 `maxTokens` 必须成对提供正整数，或同时为 `null` 以移除该模型的目录容量覆盖；`reasoningEfforts: null` 移除该模型的推理档位覆盖。未知自定义模型须声明实际容量，不能用清空来制造无声明模型；目录路由没有显式 models 列表时仅允许选择已收录模型，未收录模型用独立自定义路由声明。不满足声明条件返回 `INVALID_ARGUMENT`，不写入路由或列表。

`timeoutMs: null` 使模型继承全局超时；新模型未显式设置也继承，已有模型字段省略则保留原来的继承或显式模式。正式翻译在接受任务时保存有效超时及来源与配置身份，应用默认的后续变化不会影响已接收的任务。没有公布并发或重试配置。

路由与模型列表／当前选择分别属于 DSH 的两个可编辑插件条目。`PATCH` 保存配置时先保存路由，再保存列表和（如需）选择；每步由 DSH config-editor 持久化并热更新，但这两个条目之间不是一个跨条目原子事务。若第二步失败，已成功的路由写入仍保留，客户端应重新 `GET` 后修正。纯切换只修改选择、不写路由。`PATCH` 只接受表中列出的字段，未知字段返回 `INVALID_ARGUMENT`。`routesRevision` 与 `selectedRevision` 在写前检查，后者也保护 savedModels 列表。旧配置的显式 route.models／modelOverrides 和当前选择在读取时补入列表，读取优先级为显式 savedModels、当前选择、推导路由；下次保存配置时随列表持久化。同一提供商标识下的模型共享路由级端点／凭据／推理设置；不同端点或账号使用不同提供商标识。内置目录模型的单项容量调整使用 modelOverrides，避免用显式 models 列表意外收窄目录；已存在显式 models 列表的语义不变。设置和凭据更新继续遵守 §1.4 的运行任务互斥，包括仅保存非当前模型的请求。

### 3.8 官方组件安装（0.1.0）

capabilities 的 `dataDirectory` 为可选的本机数据根目录，供首次引导展示。组件安装由可选 `ivoraige.components` 服务提供；未装配时以下操作返回 `COMPONENT_MISSING`。装配时 capabilities 的 `features` 增加 `component-installation`，即使未安装 PDF 也注册 PDF 设置页。安装不是文档翻译任务，不进入文档任务 SSE。

| 方法 | 路径 | 请求／返回 |
|---|---|---|
| GET | `/api/components` | `{ installed, unavailable, credentialConfigured, repository, releaseTag, restartRequired, task }`；不返回令牌。installed 为安装元数据及本机路径，未安装为 null；task 为本进程最近一次安装任务或 null |
| POST | `/api/components/credential` | `{ token }` → DSH 凭据描述；只保存用户显式提供的 GitHub 凭据，私有源需具备 Contents read 权限 |
| DELETE | `/api/components/credential` | `{}` → DSH 凭据描述；显式移除保存的组件令牌以切换匿名访问。若环境仍提供该凭据，返回 `PRECONDITION_FAILED` |
| POST | `/api/components/catalog` | `{}` → `{ catalog: { repository, releaseTag, components: [{ id, version, platform, arch, protocolVersion, size, assetsIncluded }] } }`；size 为压缩包及资源总字节数 |
| POST | `/api/components/install` | `{ id: "babeldoc" }` → `{ taskId }`；固定 Release tag，按当前平台架构选择官方组件 |
| POST | `/api/components/local` | `{ path }` → `{ taskId }`；path 为服务端 `components-manifest.json` 路径，归档位于同目录，复用在线安装校验与激活流程 |
| GET | `/api/components/tasks/:taskId` | `{ task: { taskId, state, progress, result, error, restartRequired } }` |
| POST | `/api/components/tasks/:taskId/cancel` | `{}` → `{ task }` |

任务状态采用 DSH jobs 的 running／stopping／completed／failed／killed；queued 仅为前端收到 taskId 时的临时展示。通过上述端点轮询。发布版本目录及保存配置属于最终激活边界，进入后取消返回 CONFLICT；退出时取消尚未激活的任务并等待清理，已进入激活边界则等待完成。重启后不续传下载；已激活版本通过 DSH settings 持久保存。安装失败不替换已有版本；完成后需手动重启服务使 PDF 装配生效。首次实际 PDF 操作才执行 sidecar 握手，安装成功不等于解析质量已验证。

在线目录和安装允许匿名访问公开 Release；已保存凭据时继续由 DSH 解析并仅发送给 GitHub API，请求无凭据时完全省略 Authorization，Release 附件重定向不转发凭据。已存令牌失效时可由用户显式移除，再匿名重试；不会自动降级，也不会自动使用本机 `gh` 登录。401 提示凭据失效或需要授权；404 提示源或版本不存在或不可访问；403 区分权限与可识别限流，429 提示限流后重试。失败信息不回显凭据或签名下载地址。

CLI 对应 `components status|catalog|credential --token-env NAME|credential-clear|install|local --path MANIFEST|task ID|cancel ID`，共同参数沿用 §5。`install`／`local` 默认等待，完成退出 0、失败 4、取消 5；服务模式 `--url` 可使用 `--no-wait`。安装过程不支持 `--json-events`。令牌从指定环境变量读取，不要求在命令行明文传递。

0.1.0 清单契约：`version` 必须是严格 SemVer（允许 prerelease 与 build metadata，不接受 `v` 前缀、范围或不完整版本），每个 `(id, platform, arch)` 只允许一个候选版本；不同平台可并列。catalog 和本地／远程安装均在读取清单时拒绝重复候选，不由数组顺序隐式选版本。入口仍不提供版本选择参数。普通安装在下载／激活前按 SemVer 优先级比较当前有效已选组件，拒绝更旧版本并保留原选择；允许升级和同版本修复。build metadata 不改变优先级。未提供显式降级／rollback 操作。

独立启动器默认使用用户数据目录，`--data-dir` 可覆盖；同一目录已有工作台时复用实例。当前启动器不提供 `GET /api/instance`；owner 发现和配对由本机宿主注册与认证机制完成，服务仍仅监听本机回环地址。

### 3.9 当前逐单位翻译提示词库（0.1.0 增量）

共享 operation 入口 `POST /api/operations/{operation}` 增加 `getPromptLibrary`（空请求，返回 `{ library: { features, templates, bindings, selectedModel } }`）、`copyPrompt`（`sourceId?`, `sourceVersion?`, `name?` → `{ template }`）、`updatePrompt`（`id`, `expectedVersion`, `style?`, `name?` → `{ template }`）、`bindPrompt`（`pluginId`, `featureId`, `configurationId`, `docId?`, `templateId` → `{ binding }`）、`restorePrompt`（前述身份字段但无 `templateId` → `{ restored: true }`）与 `resolvePrompt`（身份字段及可选 `templateId` → `{ selection }`）。CLI 对应 `prompts list|copy|update|bind|restore|resolve --set JSON`；`prompts` 等于 `prompts list`。这些操作复用当前 CLI／HTTP／MCP operation schema 和错误信封，不新增 API 版本。

当能力声明含 `translation-run-overrides` 时，`translate` 可任选本次运行的 `modelRef: { connectionId, model }` 和正整数毫秒 `timeoutMs`。未传参沿用配置默认及继承规则；不会改变全局默认，也不改变编辑器的进页服务偏好或另行授权预览。连接与模型必须已配置，不能提交 URL 或凭据。受理时冻结实际选择、连接配置摘要和超时；更换全局默认不影响显式引用，所选连接或模型本身变化或失效时停止而不暗换。已有适用修订仍按原复用规则处理。

现有 `translate` 请求允许可选 `promptTemplateId`；CLI 对应 `translate ... --prompt TEMPLATE_ID`。旧请求无需新增字段；未指定本次模板时依次采用文档绑定、全局绑定、兼容内置默认，仅在没有自定义绑定时直接采用内置默认。绑定按插件、功能和模型连接配置摘要确定；当前支持全局与文档绑定，不声明尚未实现的项目模型。优先级是本次、文档、全局、兼容内置默认。失效绑定回退同功能内置默认，并在 selection 记录 `fallback`；显式本次模板失效返回 `NOT_FOUND` 或 `PRECONDITION_FAILED`。缺少插件功能返回 `COMPONENT_MISSING`。任务开始处理第一个单位时保存实际模板内容，恢复沿用该内容；连接变更则失败而不改用另一配置。修订的 `promptTrace` 记录模板 ID、版本、内容摘要、来源、连接配置摘要和翻译协议版本；无该追溯的既有机器修订不作为带提示词追溯的新调用的复用来源。冻结快照与历史修订语义不变。

Records 域的 prompt 字段写入前先将 DSH unit 版本从 1／2 提升到 3，包含任务的单次模板 ID、固定选择及修订追溯；旧读者不能将新增字段剥除后写回。只读旧记录和普通旧字段写入仍按原版本运行。提示词库单独使用同一 SQLite 中的 DSH 域，不另建并行状态文件。

### 受管工作台更新

本机已配对工作台通过 `GET /api/desktop-updates` 读取受管更新状态。未配置时返回 `{available:false}`。已配置时返回当前版本、组合、候选版本、阶段、检查时间、回退记录、错误标记与下载、安装、提醒和 Windows 通知偏好。`POST /api/desktop-updates` 需要同源会话及 CSRF，只接受一个 `action` 字段。允许 `check`、`download`、`install`、`web`、`desktop`，以及 `download`、`nextStart`、`remind`、`windows` 各加 `-on` 或 `-off`。安装仅安排下次安全启动。浏览器不能传入密钥、路径、下载地址，也不能立即切换、移除工作台或回退。见[受管更新](../../plan/0.1.x/evidence/managed-update-0.1.x.md)。

## 4. SSE 事件类型

`data:` 行为 JSON，`event:` 为类型名：

| event | data | 时机 |
|---|---|---|
| `task.queued` / `task.started` | `{ taskId, kind }` | 入队/开跑 |
| `task.progress` | `{ taskId, stage, done, total }` | 节流至 ≤2 次/秒；阶段切换必发 |
| `unit.completed` | `{ taskId, unitId, targetLang, reused: boolean }` | 每单位；工作台实时刷新对照视图 |
| `task.paused` / `task.resumed` | `{ taskId, cursor? }` | — |
| `task.failed` | `{ taskId, stage, unitId?, message }` | 失败即终态 |
| `task.canceled` | `{ taskId }` | — |
| `task.succeeded` | `{ taskId, artifacts: Artifact[], stats: TaskStats, warnings?: string[] }` | 摘要区持久展示的数据源；导出提示也可从 Task／Artifact 查询 |
| `settings.pages.changed` | `{ settingsPages: { id, label, order }[] }` | 设置插件页面挂载或卸载时发出；客户端重新读取 `/api/capabilities`，刷新可用导航和组件状态。新连接仍以 capabilities 为准 |

断线重连协议：客户端先 `GET /api/tasks/{id}` 拉快照，再续订 SSE；服务端不重放历史事件（快照即真相），只在响应头给 `X-Event-Id` 供日志对齐。

## 5. CLI 输出协议

附加本机后台时，`text` 对超过 700 KiB 的输入使用仅当前用户可访问的临时 TXT 文件，导入完成或失败后清理。原始输入上限仍为 7 MiB。命令行在提交直接翻译前生成请求号，等待中断时可检查该任务。

`ivoraige text [TEXT] [--from LANG] [--to LANG]` 接受一个参数或 UTF-8 标准输入，按 TXT JSON 上传限额校验。省略的方向取自 `getTranslationEntry`，服务使用 `getSettings` 返回的正式选择。按 `importDocument`、`translate(mode=direct)` 的受理结果等待 `getTask`，通过 `listDirectTranslationUnits` 逐页读取。沿用既有任务和存储协议。`ivoraige text --task ID` 只等待和读取原任务，不接受文本或语言覆盖，无需默认服务。

`text` 的成功输出是 UTF-8 译文，段落间两个 LF，末尾一个 LF。仅在全部分页读取完成且 `coverage.failed` 为 0 时写入。失败、用法和恢复提示写标准错误，中断等待返回 5，部分翻译失败返回 4。不支持 `--no-wait`、`--json-events` 或 JSON 成功输出。其他命令原有输出不变。

0.1.x 新增 `ivoraige web [--data-dir DIR | --store FILE]`。选择当前数据域，启动或复用常驻宿主，通过一次性配对页打开浏览器。与 `serve` 一样，标准输出只有不含凭据的本机地址。浏览器无法启动时将重试提示写入标准错误，后台仍可用，附加命令返回 4。新启动的宿主留在前台直到停止。命令行不带命令仍显示帮助，`serve` 不打开浏览器。Windows 受管安装的稳定入口 `ivoraige-cli.exe` 保留参数、工作目录、标准流和退出码，图形入口 `ivoraige.cmd` 继续转发到启动器。


Windows x64 另提供独立启动命令 `ivoraige desktop|tray --binary FILE [--data-dir DIR]`。入口名放在首位，各自的 `--help` 输出用法。它们不接受业务选项或 `--json`，不在 stdout 打印会话信息。托盘命令成功表示已创建进程，桌面命令等待原生程序结束。配对、同代次退出和 HTTP MCP 开关使用[本机控制协议](../0.1.x/host-control-contract.md)。

- `--json` 时 stdout 输出与该操作对应的 REST 响应体**逐字节同构**（同一序列化函数）。
- 自持本地内核的长任务：`ivoraige translate --json-events` 输出 NDJSON，每行一个 §4 事件对象；附加到常驻 owner 时不支持 `--json-events`，应轮询 `task`。CLI 相对 `import --path`、`export --out`、`components local --path` 由 CLI 按调用者工作目录转为绝对路径后传给 owner。`--store` 选择本机 owner；`--url` 仅核验其 HTTP origin，不能单独远程连接。
- 退出码映射见 §1.3；stderr 只写人类可读提示，脚本不应解析。

项目译稿使用 `translate DOC --target-lang LANG --mode careful --fill-missing`。补译追加 `--retry-failed-from TASK`。用 `units DOC --target-lang LANG --view current` 读取译文和覆盖数，用 `export DOC --target-lang LANG --content-mode current-translation --format md,json` 生成同一快照的两种输出。

## 6. MCP tools 映射

已配对的工作台可在 `GET /api/entries` 返回 `mcp.available: true` 时请求 `GET /api/entries/mcp/configuration`，得到 `{ configuration: { mcpServers: { ivoraige: { command, args } } } }`。路径取自宿主的实际安装和当前 store，命令与各参数独立传递。该操作不写客户端配置、不启动传输、不返回凭据，也不注册为 MCP 工具。安装或组件缺失、活动目录已变更时返回 `COMPONENT_MISSING`，需要检查安装并重新打开工作台。HTTP 地址仅在 `enabled` 且非 `busy` 时显示，复制地址不授予访问权。

**当前实现（0.1.0 开发阶段）**：CLI `mcp --stdio --store FILE` 仅附加已有常驻 owner；`serve` 的 Streamable HTTP `/mcp` 默认关闭，可由 `--mcp-enabled` 在启动时开启，也可经已配对设置页或本机托盘控制当前驻留宿主的入口。两种传输使用同一内核操作和参数 schema。MCP tool 成功结果以 `structuredContent` 返回完整业务对象，并在文本 content 中提供其 JSON；业务失败设置 `isError: true`，`structuredContent` 为与 REST／CLI 共用的 `{ apiVersion, error: { code, message, details } }`。输入 schema 不符由 MCP SDK 返回协议级校验错误，不保证包装为业务错误。资源读取失败返回 MCP 协议错误，并附公开的业务错误信息：`NOT_FOUND` 映射为 `-32002`，`INVALID_ARGUMENT` 映射为 `-32602`，其余失败映射为 `-32603`；业务错误对象保留在协议错误的 data 中。

MCP 是可选入口服务 `ivoraige.mcp`，不拥有文档或 PDF 业务逻辑。能力插件通过 `registry.registerTool(name, { description, inputSchema, invoke(input, { signal }) })` 与 `registry.registerResource(name, { template, metadata, read(uri, variables) })` 注册，并把注销函数交给 Cordis `ctx.effect()`；插件卸载时已注册能力从后续查询中移除。stdio 通过连接内 SDK 通知；现代 HTTP 协议通过 SDK 的 `subscriptions/listen` 通道向已订阅客户端推送工具／资源列表变化，注册表订阅随 HTTP 服务关闭而释放。旧协议无状态 HTTP 不支持跨请求通知，声明 `listChanged: false`，客户端应主动重新查询列表。`createApp({ mcp: false })` 不装配此入口；`serve` 的 `mcp: false`／CLI `--no-mcp` 关闭 HTTP 挂载。当前文档／任务工具由内核操作插件贡献，组件工具由可选组件插件贡献；格式能力仍由既有输入／输出适配器提供，MCP 运行时不识别特定 PDF 引擎。

注册表通知监听器的同步异常记录到 stderr，不回滚已完成的注册／注销，也不阻止其他监听器接收通知。stdio SDK 的带外 `onerror` 只报告错误；会话在 stdin EOF／关闭、传输实际关闭或退出信号时结束，诊断日志不得写入协议 stdout。

| 当前 tool（均加 `ivoraige_` 前缀） | 对应内核操作 | 备注 |
|---|---|---|
| `capabilities` | `capabilities` | 已安装格式、组件、数据目录 |
| `import` | `importDocument` | `path` 与 `contentBase64` 二选一；TXT／Markdown 可同步完成，PDF 返回持久任务 |
| `documents_list` / `document_get` | `listDocuments` / `getDocument` | 文档列表与元数据 |
| `units_list` / `unit_get` / `revisions_list` | `listUnits` / `getUnit` / `listRevisions` | 源单位与语言范围内的修订 |
| `unit_update` / `revision_accept` / `unit_unaccept` | `writeRevision` / `acceptRevision` / `unaccept` | 分别使用 `baseRevisionId`、`expectedAcceptedRevisionId` 乐观锁；冲突后重读 |
| `translate` / `export` | `translate` / `exportDocument` | 补空白和直接翻译可传 `retryFailedFrom`，跨任务补译限补空白并使用 `retryFailedTaskIds`，导出模式见 §3.3。 |
| `direct_translation_apply` | `applyDirectTranslation` | 用选定直接译文补空白，见 §3.2。 |
| `direct_translation_units_list` | `listDirectTranslationUnits` | 按 `docId` 和 `translationTaskId` 读取正文页、全文覆盖数和失败页游标。 |
| `artifacts_list` / `snapshots_list` / `snapshot_get` / `snapshot_delete` | 同名列表、读取、删除操作 | 删除只允许未被引用的快照 |
| `tasks_list` / `task_status` / `task_pause` / `task_resume` / `task_cancel` | `listTasks` / `getTask` / `pauseTask` / `resumeTask` / `cancelTask` | `task_status` 支持 `waitSeconds≤60`；断开等待不取消持久任务 |
| `settings_get` / `settings_update` / `credential_set` | `getSettings` / `updateSettings` / `setCredential` | 仅在设置服务装配时注册；写设置和凭据须有用户明确授权 |
| `settings_select_preset` | `selectModelPreset` | 用户明确确认后，以 `settings_get` 返回的预设和版本选择免密默认服务 |
| `runtime_settings_get` / `runtime_settings_update` | `getRuntimeSettings` / `updateRuntimeSettings` | 正式翻译的全局请求超时；与 HTTP 复用设置和修订 |
| `settings_preview_update` | `updatePreviewSettings` | 旧版预览设置元数据，写入不会选择或启用预览 |
| `settings_model_impact` / `settings_connection_update` / `settings_model_remove` / `settings_model_clear_selection` | `getModelReferenceImpact` / `updateModelConnection` / `removeModelReference` / `clearTranslationModel` | 与 HTTP 共享操作；改动前先核对影响，不发起模型调用 |
| `component_status` / `component_catalog` / `component_credential` / `component_credential_clear` / `component_install` / `component_local` / `component_task` / `component_cancel` | 对应 `component*` 操作 | 仅在组件服务装配时注册；安装、令牌写入或移除须有用户明确授权 |

resources：`ivoraige://docs/{docId}`、`ivoraige://docs/{docId}/units/{unitId}?targetLang={language}`、`ivoraige://tasks/{taskId}` 返回包含对应 JSON 的 Markdown；`ivoraige://artifacts/{artifactId}` 返回已存产物的 MIME 类型与 base64 二进制内容，读取不会重建或翻译。资源模板不提供枚举，先用列表工具取得 ID。

**后续目标**：`ivoraige_translate_text`、`ivoraige_rag_build`／`ivoraige_rag_query` 与词库工具尚未注册。原目标中的术语与 RAG 协议仍由相关章节定义，不应在当前客户端显示为可用能力。

## 7. Python sidecar 协议

进程管理沿用 DSH 的 subprocess 模式（同 dsh mcp-client 的 spawn + 超时 + 取消链路）。传输：**NDJSON 编码的 JSON-RPC 2.0 over stdio**，每行一个完整消息。

### 7.1 握手与方法

```
→ {"jsonrpc":"2.0","id":1,"method":"handshake","params":{"protocolVersion":1}}
← {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"capabilities":{"parse":["pdf"],"rebuild":["pdf"]}}}
```

| method | params | result | 说明 |
|---|---|---|---|
| `handshake` | `{ protocolVersion }` | capabilities | 版本不匹配 → 内核报 COMPONENT_MISSING 并提示升级 sidecar |
| `configure` | `{ modelDirs: Record<string,string>, options }` | `{}` | 权重目录在此注入（§8），sidecar 不自行下载 |
| `parse` | `{ path, options }` | `{ doc: ParsedDoc }`（现有 BabelDOC）；独立来源插件可声明私有落盘引用结果 | 大文档通过 `progress` 通知报进度 |
| `rebuild` | `{ docRef, revisionsRef, out, format }`（现有 BabelDOC）；独立输出插件可声明私有参数 | `{ path }`（现有 BabelDOC）；独立输出插件可声明私有结果 | BabelDOC 输入为内核落盘的临时 JSON 文件路径（避免 stdio 传大对象） |
| `shutdown` | `{}` | — | 内核退出/释放时调用 |

通知：`{"method":"progress","params":{"stage","done","total"}}` → 映射为 `task.progress` 事件。

MinerU 插件沿用协议版本 1 的 `handshake → configure → parse/rebuild → shutdown` 与同一进程/取消边界。`handshake.capabilities` 声明 `parse:["pdf"]` 和 `rebuild:["pdf"]`；`configure` 核对本地 MinerU 4.0.10 与决定保存结构的 DocVortex 0.6.21，设置 Hugging Face/Transformers 离线开关并在 Python 层拦截常用 socket 入口，不自动安装或下载权重；这些措施不保证阻断所有网络路径，也不是操作系统级网络沙箱。其 `parse` 使用 `options:{outputDir,tier,ocrMode,ocrTier?}`，`outputDir` 是宿主为单次导入创建的临时目录。响应中的 `doc:{engineVersion,schema,schemaVersion,projectionVersion?,pagePlan?}` 是**该插件的私有已保存结果引用确认**，不是 BabelDOC 的 `ParsedDoc`，也不能直接作为通用 IR；Node 来源插件核对响应与已保存 MiddleJson 的 producer 版本后读取 `outputDir` 的完整 `middle_json.json`、`structured_content.json`、`markdown.md`、原件与 `images/`，检查块身份，再投影通用 units 和资源清单。成功持久化后，插件将其转入按 store 隔离的受管目录；失败/取消只在 sidecar 子进程确认退出后清理本次临时目录。资源完整性与受管路径在来源插件边界校验。

**MinerU 原页检查**　同一配置后的私有方法 `inspectPage({path,sha256,page,rotation?,region?})` 从经验证的来源目录读取 source.pdf 或 repaired.pdf。旋转按已保存的页计划。校对区两边至少占页面 0.5%。返回不含路径的 PNG Base64、像素宽高（最长边 1350）及可选的选区文本（最多 32768 个字符）。校对图禁用批注。导出适配器在生成成品后可附加 `pdf_layout_small_text`、`pdf_layout_text_overlap`、`pdf_layout_image_text`、`pdf_layout_outside_page`、`pdf_inspection_partial`，沿用零基 warningPages。诊断不可用不改变已生成文件。

**MinerU 新导入**　可选的 `ocrTier:"basic"` 只用于显式 OCR 或按页选定的 OCR 路径，省略时沿用 `tier`。插件生成投影 3、4 或 5 时，响应同时声明对应的 `projectionVersion` 和 `pagePlan`，存档的 `projection.json` 保存同一计划与按源页、块、子项物理位置索引的可编辑内容。计划使用零起始页号，包含 `ocr`、`uncertain`、`scripts`、可选的 `deskewed`、`unconfirmed`、`tagged`、`overlap`、`rotations:[[pageIndex,absoluteDegrees],...]`、`normalized`、`repaired`。`rotations` 的绝对角度取 0、90、180、270。`deskewed` 是 `ocr` 的子集，表示导入时已在临时副本中纠偏的纯扫描页。排版读取保存的块和插图，不再次校正。`unconfirmed` 表示大图内可能有正文，补识别无法确认时保留首次解析的页号，与 `ocr` 不相交。`tagged` 表示对照带标签原件调整了分栏或插图的页，`overlap` 表示仍有疑似跨栏重叠的页。二者可同时标记同一页，均与 `ocr` 不相交。插件确认页号范围、唯一性、受管文件清单和计划的一致性。结构修复副本 `repaired.pdf` 仅在 `repaired` 为真时存在。原件始终为 `source.pdf`。按页策略用 `parseOptions.preparation` 区分缓存。新导入默认 `pages-v2`，有 `tagged` 或 `overlap` 页时使用 `pages-v3`。选项另存非空的 `unconfirmed`、`tagged`、`overlap` 列表，避免后续成功补识别或调整分栏时复用不完整的缓存。包括 `pages-v1` 在内的旧来源不重写。无法读取的加密件、无法确认页树的损坏件及缺少修复组件分别传递固定原因 `locked`、`damaged`、`repair-unavailable`。

**跨页表格的投影 4**　此版本只用于包含可确认拆行的存档。增加 `parseOptions.tableProjection:4` 以分开保存同源存档。投影文件保留全部物理 `items`，另附按页排列的非空 `tableJoins:[{from,to,headers,headerSpans,cells}]`。两端为相邻页的 `"pageIndex/blockIndex"`，后表须有 `continues_prev:true`。`headers` 为重复表头行数，`headerSpans` 元素为 `[row,column,rowspan,colspan]`，起点从 0 计。`cells` 仅含接合后的边界行。必须核对列数、表头形状、原文分片及数字归属。表格大小沿用最多 2,500 个位置和 12,000 个字符的限制，跨页候选按物理分表合计检查。

Node 将连续表格投影为首表位置的一个单元。`locator.headerSpans` 记录合并表头。`locator.continuations` 中每一项保留后表物理位置和 `headers`，另有按合表从 1 计且不含 Markdown 分隔行的 `row`、只在后页有值的零起始列号 `carried`、跨页文字格的 `splits:[{column,left,right}]`。左右长度以 UTF-16 码元计。修订和文本输出保留一份完整表格。自动恢复的单元格位置在原有 `R行C列` 前增加 `P页`，按每页物理表格从 1 计。PDF 回放先将首表及所有续表位置与受管投影逐项核对，再为每个源块生成完整的物理替换项。未修改的跨页文字保留原断点。修改后的跨页文字须能在词界分开。不得只替换同一修订的一部分页面。

**投影 5**　新导入使用 `parseOptions.layoutProjection:5` 分开保存。沿用物理 `items`，表格增加 `layout:{headers,spans}`，`spans` 为零起始的 `[行,列,行数,列数]`，投影至 `locator.gridLayout`。表格续行沿用 `tableJoins`，无续行传空数组。`pagePlan` 可附零基页号数组 `readingOrder`、`recoveredTables`（限 OCR 页）、`layoutSkipped`。布局恢复只在导入执行。原件字节不改动。

- `textJoins:[{from,to}]` 只允许相邻页末首的普通正文各用一次。首段保留 `locator.nextPage` 和一个不可删的 `<f0>` 页界，左右均非空。文字输出去掉页界。回放时分成两项，Python 从存档重算投影，拒绝单边替换。行内带上下标的短表达式可作为一个固定标记，回放恢复原始 span。
- `figureLabels` 按 `"pageIndex/blockIndex/childOrder"` 保存顺序数组 `[{text,box,fill}]`。仅绑定带受管图片的图像或图表主体。`box` 是相对于主体的归一化左、上、右、下边界，区域不得重叠。`fill` 保存原浅底 RGB。替换以 `part:"label"`、`childOrder`、`itemIndex`、页内归一化 `childBbox` 和原文定位。核对位置、数字和单行内容后按实际图片布局裁剪绘制。坐标及颜色取自受管存档。没有图中文字时传空对象。

MinerU 私有 `rebuild` 参数为 `{bundlePath,files,replacements,outputPath,layout:"original",projectionVersion?,rotations?}`，结果为 `{sha256,size,warnings?:string[],warningPages?:Record<string,number[]>}`。`warningPages` 只允许以本次 `warnings` 中的代码为键，值为同一代码对应的不重复、零起始页号。宿主校验范围后转成从 1 开始的页码提示，沿用已有任务及产物 `warnings`。原文模式直接返回受管原件。当前译稿、已接受译文、历史直译均只使用冻结单位，未替换的内容保留原文。Node 校验来源归属、文件清单、单位原文和定位。Python 复核 MinerU 4.0.10、DocVortex 0.6.21、`docvortex.middle` 2.0、文件摘要和源块。旧投影 1/2 保留单个纯文本 span 规则。投影 3/4/5 的 `rotations` 必须等于受管计划，对同一位置的重复替换一律拒绝。

投影 3/4/5 的替换项在原有 `pageIndex/blockIndex/index/bbox/sourceText/text` 上可带 `markers`、`affixes`、`grid`。图题和脚注保留原子项序号与身份。嵌套条目通过 `part:"item"`、`itemPath`、子项类型及原始位置定位。样式和链接的成对标记必须保序且不可清空，公式和上下标的固定标记不可删除。目录前后缀从原件恢复。表格校验行列、分隔行、空白和数值，支持同一日期的日月英文到中文转换。导出时由插件从已验证的源块恢复样式、目标链接和公式，图片仅由清单内的 `asset_resolver` 提供。若图片读取失败或收到 `pdf_image_unavailable`，在写文件前拒绝成功。仅允许返回固定的 `pdf_*` 排版提示，Node 复核临时文件大小与摘要后写入产物。此增量不改变 BabelDOC 参数、共享快照、协议版本或翻译调用边界。

MinerU runner 对已知运行时版本错误以 `-32002` 返回私有 `error.data:{component:"mineru"|"docvortex",reason:"missing"|"incompatible"}`。宿主只将这组枚举映射为固定公开消息；其他诊断与原始路径仅保留在本地错误原因中。这个数据字段不改变其他 sidecar 的错误契约。

当前 BabelDOC `rebuild` 响应的 `evidence.warnings: string[]` 经输出适配器传给内核，随成功写入的 `Artifact.warnings` 和 `Task.warnings` 原子持久化；`task.succeeded` 事件也携带提示。CLI 的任务 JSON、HTTP 任务／产物查询及 WebUI 任务／产物提示均可读取，重启后保留。提示不使任务失败，不改写快照。内核输出适配器兼容原有字符串／Buffer 返回值，也接受 `{ content: string | Buffer, warnings?: string[] }`，没有提示的文本输出无需变更。

BabelDOC `rebuild` 的冻结单位中，进入翻译回调的单位接受 `revision` 或 `skip` 决策；`skip` 的 `text` 必须等于绑定的原始请求文本，回放保留原文而不补译。未进入回调的单位仍要求 `keepOriginal`。这些决策继续参与来源与占位符完整性检查。

BabelDOC `parse` 按来源位置关联回调与完成后的 tracker payload；tracker 缺失或请求不一致时不关联 payload，并记录警告。占位符显示优先采用可唯一确定的原文对齐；否则使用 BabelDOC 公式 `formula_chars`、富文本成对 token 的空显示，未知 token 保留其字面形式，并以页码、位置及 token 记录回退警告。映射不确定不阻止导入或翻译。`rebuild` 对照原始引擎请求校验占位符顺序，与持久化显示映射是否完整无关；旧记录的 null／缺失显示按字面 token 用于可读诊断。回放遵循 BabelDOC 自身的文本处理，包括连续标点缩写。输出文本核对包含公式展开文本；页级提取缺失只作为未验证证据和目检提示，不阻止 PDF 输出，也不能代替布局验收。来源位置、请求文本及冻结决策不匹配仍须拒绝。

内核为每次 sidecar 启动创建独占临时目录，通过 `configure.options.workDir` 传入。用户配置的 workDir 是这些目录的父目录。取消／关闭等待子进程退出后只清理该专属目录；不会删除工作根或扫描其他会话。父进程被强杀、断电后的历史残留回收不属于当前保证。

错误：JSON-RPC error 对象的 `code` 自定义区间 `-32001` 解析失败、`-32002` 权重缺失、`-32003` 重建失败；内核映射为 `UPSTREAM_FAILURE`/`COMPONENT_MISSING`。`-32001` 或 `-32003` 携带 `data.code=PRECONDITION_FAILED` 时映射为同名内核错误。

错误对象可附带可选 `diagnostic: string`，它是本地进程协议的私有诊断扩展，不放入 `data`。BabelDOC 将本次异常 traceback 的末尾最多 4096 字符与同一 `id` 的错误一起发送，并继续记录 stderr。内核再次限制长度，只写入本地 `Error.cause`，不转发到公开错误消息、details 或任务记录。原有 message/data 的映射不变；这不是对其内容新增通用脱敏保证。protocolVersion 仍为 1：旧内核忽略该附加字段；旧 sidecar 不提供时立即返回原有错误且没有逐请求 cause，不再从无请求关联的会话 stderr 猜测原因。

stdout 与 stderr 独立，无法以写入顺序推断接收顺序。成功和常驻进程的错误响应均不等待 stderr 或进程退出。无响应的崩溃、超时、协议错误沿用已有终止／清理等待，在 `close`（stdio 已关闭）后把会话 stderr 尾部作为本地 cause；这是会话级尽力诊断，可能含先前日志，不表示逐请求关联，也不保证强杀前尚未刷出的数据。已有底层 cause 优先保留。取消和主动关闭保留原有干净错误。崩溃消息只含退出状态，不含 stderr 内容。

当前 BabelDOC sidecar 在源码环境使用单独 Python 3.13 环境及 `--pdf-config`，Windows 独立发行使用 PyInstaller 目录组件，由组件设置记录装配；两者共用同一 stdio 协议。PDF 组件首次操作时验证，缺失不妨碍文本工作台启动。进程常驻复用，崩溃后单个请求最多重新启动一次，仍失败则任务 failed。可选 MinerU 源码包由另一 Python runner 提供解析及实验性同引擎回放，但未有独立发行组件；将解析与重建做成可分别缺失、独立升级的组件仍是后续目标。BabelDOC 保持原生文本捕获与单语 PDF 回放；双语和跨引擎回放均不是已公布能力。

#### 0.1.x 身份与能力扩展门禁（待实现）

[四接口 RFC](../0.1.x/control-admission-rfc.md#首版-pdf-的身份就绪与版本保留)需要证明实际组件/引擎身份与细分能力。现有 v1 已返回 `capabilities.parse/rebuild`，但没有实际 BabelDOC 版本或完整语言路由声明；本段不改变当前请求/结果 schema 或 `PROTOCOL_VERSION`。

- 优先评估兼容的可选结果字段或独立探测，并将身份与已校验包内容绑定；字段名称/schema 在实现 PR 固定。额外字段本身不要求版本递增；旧宿主必须实测能够忽略，新宿主不能在旧侧车缺字段时猜测能力。
- 新 host + 旧 sidecar：保留有证据的 v1 既有能力；需要精确身份/新增能力而证据缺失时明确 unavailable/恢复阻塞。新 host + 新 sidecar：核对清单、实际内容和探测结果，冲突拒绝。旧 host + 新 sidecar：仅在既有 v1 方法、结果与错误语义兼容的证据下允许；不能把新增必需语义伪装成可选字段。
- 改变必需字段、方法或旧语义且不兼容时，另定协议版本、兼容范围与升级提示。版本不匹配仍在业务副作用前拒绝；不静默降级。缺字段、未知字段、未知能力、来源冲突、版本不匹配和旧/新两端组合均为实现验收项。

### 7.2 与内核 IR 的对齐

`parse` 返回的 ParsedDoc 包含通用原文单位、locator 与适配器私有来源绑定；API Unit 中的 targetLang 和译文 ID 是内核查询时附加的视图，不由解析器生成。核心校验通用结构，工具专用字段交来源适配器校验。`rebuild` 的 docRef／revisionsRef 必须来自同一冻结清单；MinerU 块不能直接当作 BabelDOC 回放绑定，跨引擎关联未实现时只开放该来源实际可用的出口。

## 8. 模型权重资产管理（复用边界）

`dsh-attachment` + `dsh-attachment-local` 可复用文件存储能力，但固定版本未提供 HTTP 下载／Range 续传管理器，也不自动产出工具需要的权重目录树。下载优先选已有实现，目录装配作为具体工具适配；本节是待验证方案，不声称已能直接照搬完整能力。

0.1.0 独立发行走 §3.8 的官方组件安装：Release 中的 `components-manifest.json` 固定组件版本、平台架构、协议版本和两个 `.tar.gz` 资产的名称／字节数／SHA-256。运行时与字体模型资产分包，在用户选择 PDF 时安装到同一版本根目录；每个平台每个 tag 发布一个官方 BabelDOC 版本。下载使用 GitHub Release asset API，公开源允许匿名访问，私有源可用显式保存的凭据；安装阶段校验一次，运行时不重扫资产摘要。首期可取消、失败后重试，但不支持 Range 续传。下面的跨引擎细粒度 `assets pull/remove` 仍为后续设计，不是现有命令。源码开发者可运行 `node scripts/setup-pdf.mjs`，由脚本调用 BabelDOC `--warmup` 准备本地缓存。

1. **资产清单**：内核内置 `assets.json`（随版本发布），每项 `{ name, urls[], sha256, sizeBytes, requiredFor }`（如 `mineru-layout`、`mineru-ocr`、`doclayout-yolo`）。
2. **下载**：`POST /api/assets/{name}/pull` 建任务（复用任务系统，进度=字节数），由所选下载实现处理 HTTP／Range，完成时校验 digest 后标记可用；不一致清理该次残留并 failed。内容寻址入库可复用附件组件，不将下载能力归给它。
3. **注入 sidecar**：适配器将资产装配为引擎需要的目录，并经 `configure` 注入。普通任务复用已就绪路径与已有校验结果，不逐次重新读取／哈希整个权重；附件组件的读取接口有 digest 校验，不能机械地放到每次模型加载的热路径。缺少权重时返回 `-32002` → `COMPONENT_MISSING`，提示 `ivoraige assets pull <name>`。
4. **CLI/界面**：`ivoraige assets list`（名称、大小、已就绪/缺失）、`assets pull/remove`；WebUI 设置页"组件与模型"区块展示同一清单，PDF 处理设置区对缺失权重直接给"下载"按钮。
5. 用户自备权重：资产清单允许 `path` 覆盖（settings 中配置），跳过下载与校验。

## 9. 验收口径（协议层）

1. 同一操作在 REST 响应、CLI `--json`、MCP tool 返回三者中字段名与值完全一致（用同一 fixture 做三入口快照比对）。
2. §1.3 每个错误码至少有一个可触发路径的测试（含 409 并发冲突：两个客户端同时 PATCH 同一 unit）。
3. SSE 断线重连后任务页进度与服务端一致（快照对齐测试）。
4. sidecar 握手版本不匹配、权重缺失、进程崩溃三类故障各映射为规定的错误码与提示。
5. 权重下载任务：断网中断后 Range 续传完成，digest 校验失败有明确 failed 状态。
6. 导出期间接受新译文，已有多格式任务仍输出同一 snapshotId 的内容；显式复用该快照增加格式不调用模型。上下文、同名风格预设或相关术语变更后，不得仅凭旧 reuseKey 复用不适用译文。

For source exports, omit targetLang; the frozen snapshot records contentMode: source and source decisions. Existing snapshots without contentMode mean accepted translation and retain their stored target language. A source snapshot cannot be replayed as accepted translation, or vice versa.
Version-one records from the known built-in TXT/Markdown source bindings upgraded on first write retain their persisted fingerprint and derive source IR identity from recoverable units plus their contractually empty chapters/resources. Unknown or custom bindings, including those declaring TXT/Markdown format, and version-one PDF records retain an approximate legacy identity because their chapter and resource inventory cannot be proven or recovered. Approximate identity must not be compared as a full source IR identity.


### Q02 retained artifacts and failed-task abandonment (0.1.x additive operations)

`POST /api/tasks/{taskId}/abandon` accepts only `failed` (idempotently also `abandoned`) and returns the task in `abandoned` state with its original error and history. It is not cancellation and cannot resume. An export snapshot remains pinned by queued/running/paused/failed tasks, artifact records, active snapshot leases, and pending file cleanup; an abandoned task alone no longer pins it.

`DELETE /api/documents/{docId}/artifacts/{artifactId}` accepts optional `fileAction=retain|delete-owned` (default `retain`). It removes the artifact record and the terminal task's embedded artifact checkpoint together. `retain` leaves bytes at the returned `retainedPath`, including for an external `out` file. `delete-owned` requires an artifact marked as created at the kernel-managed default path and a matching file digest. It rejects active/failed task references, snapshot or artifact read leases, shared paths and paths outside the managed export root. Old records without the ownership marker and explicit `out` are ineligible. `GET /api/documents/{docId}/artifact-cleanup` lists durable cleanup tombstones. If unlink fails, the delete response reports `recordDeleted: true`, `fileDeleted: false`, `cleanupPending: true`, `retainedPath` and `cleanupError`; retry the same DELETE with `fileAction=delete-owned` after addressing the cause. A pending cleanup continues to pin the snapshot and block same-path artifacts until resolved. An absent file on retry counts as completed cleanup.

The matching CLI forms are `abandon TASK_ID`, `artifacts DOC_ID delete ARTIFACT_ID [--file-action delete-owned]`, and `artifacts DOC_ID cleanup`. MCP tools are `task_abandon`, `artifact_delete`, and `artifact_cleanup_list` with the same parameters and responses. Artifact downloads and MCP resource reads hold a read lease until the read ends. No operation translates or rebuilds an artifact.

Records mark a document with `schemaVersion: 3` on its first Q02 ownership, abandonment or deletion write; untouched v1/v2 records remain as stored. A v1 first write still synthesizes the established source IR. The payload schema is separate from the DSH storage unit version: before the first retention write, the pinned-layout adapter fences the store by promoting its existing unit from 1 to 2; a fresh store starts at unit 2. Older 0.1.0 binaries reject that unit version before writing. Ordinary legacy unit-1 reads and non-retention writes remain at unit 1; rolling back code alone is unsupported after retention activation. Restore the complete pre-upgrade SQLite backup and retained export files to roll back. No real user-library migration is performed in this stage.

Q02 relocated-root recovery: a missing original artifact file or parent directory completes cleanup on explicit retry without unlink; a still-existing file under an old root remains protected when the configured managed root changes.

Q02 event and entry detail: `task.abandoned` carries `{ taskId }` after a failed task is explicitly abandoned. It is a terminal event alongside `task.succeeded`, `task.failed`, `task.paused`, and `task.canceled`; clients should refresh task lists and snapshot references on receipt. `task_abandon`, `artifact_delete`, and `artifact_cleanup_list` map to `abandonTask`, `deleteArtifact`, and `listArtifactCleanup` on the shared operation facade. The matching HTTP endpoints and response semantics are specified above; these are available through the MCP tool registry as `ivoraige_task_abandon`, `ivoraige_artifact_delete`, and `ivoraige_artifact_cleanup_list`.


### P04 current entry projection

The existing API_VERSION `2.0`, CLI aliases, HTTP REST aliases and MCP tool names are preserved. A registered operation is validated once by the kernel catalog, including MCP argument errors; result payloads are checked as JSON data against the operation result schema. The internal generic invocation adapters are CLI `call OPERATION --set JSON`, HTTP `POST /api/operations/{operationId}` and MCP `ivoraige_op_{operationId}` for contributed operations without an existing alias. They do not establish the complete stable external client/authentication API.

The facade owns the top-level `apiVersion` field and sets it to `2.0` after validating the business result; a contribution cannot replace it through its result schema or payload. A self-owned local generic CLI call refuses operations declared long-running or task-cancellable before admission (also with `--no-wait`); use a waiting CLI alias or a resident owner selected by `--store` / a caller-supplied app. HTTP path identifiers use one percent-decoding boundary; malformed encodings return `400 INVALID_ARGUMENT`.

A paired workbench sends its original `X-Ivoraige-Generation` on API fetches and CSRF refresh. A mismatch returns `401 UNAUTHORIZED` before dispatch or token rotation. The header is optional for existing clients and never grants access. An EventSource cannot set this header, so the page checks the generation in `state.ready` before reading the snapshot. See the [owner session contract](../0.1.x/host-control-contract.md).

`GET /api/events/state` accepts optional `docId`, `taskId` or `componentId` scope and first emits `state.ready` with `{subscriptionId,generation,scope,barrierRevision}`. The live session is read through `GET /api/state?subscriptionId=...`, returning the v2 envelope plus the same identity and `{stateRevision,state}`. `state.invalidated` notices above the applied revision trigger refetch on the same session. `resync-required`, disconnect, changed generation/scope and bounded-buffer overflow require a new subscription and snapshot. Transport backpressure pauses writes until `drain`, then resumes from the bounded session buffer without repeating accepted frames; buffer overflow still requires resynchronization. State is a public summary, not replayable events or a complete atomic workbench text copy. The previous task SSE endpoints retain their existing `{type,data}` projection.
