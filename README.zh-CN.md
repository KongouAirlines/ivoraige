<div align="center">

# ivoraige

**供人和 AI 共用、可自由组合的翻译与文件处理基础设施。**

把需要的工具放进同一个工作空间，完成翻译、审校和后续文件处理。

[English](README.md) · **简体中文**

[开始使用](#开始使用) · [当前能力](#当前能力) · [未来方向](#未来方向) · [文档导航](docs/README.md)

</div>

---

ivoraige 将分散的翻译和文档工具组合成可以按需选择的工作流。面向学习者、学生、科研用户，以及为爱发电的翻译者，涵盖学习笔记、论文、小说和日常阅读等场景。

我们希望为人和 AI 提供共同的基础：选用需要的能力，审阅处理结果，让已有工作在不同工具和输出格式之间延续。

![v1.4 淡彩审校工作台，左侧目录以短竖笔标出当前段，中央对照中文物候札记和英文草稿](docs/assets/0.1.0/workbench.jpg)

*0.1.0 源码工作台采用 v1.4 淡彩界面。图中正在审校一份物候札记的第二段，英文草稿由人工录入。*

打开 **设置 → 通用 → 界面语言**，可选择跟随系统、简体中文或英语。主页、文档库、项目导入和文本翻译使用这项偏好。主工作台与独立设置窗共用选择。文档的原文和目标语言在翻译编辑器中设置。在 macOS 上，英文正文使用 Georgia，中文正文使用宋体。工作台随包提供界面用的 Inter 和段号用的 IBM Plex Mono。

在**服务**中添加 OpenAI 模型时，可选择 GPT-6.2 Sol、Astra 和 GPT-6.1 Sol、Terra。新建 OpenAI 预设会先选中 GPT-6.2 Sol。选中模型后可以查看目录默认容量和可用推理强度。

WebUI 的「插件」统一管理可选组件。BabelDOC 和 MinerU 是普通插件条目，可以都不安装；旧 PDF 设置书签仍可定位 BabelDOC。

浏览器和 Windows 桌面预览中的首页、文档、任务、审校与设置共用日夜主题。审校时，左栏用衬线字显示原文摘要，用等宽数字显示段号，短竖笔标出当前段落。圆角搜索框可按原文或 `#3` 这样的段号筛选。[界面设计规范](docs/requirements/0.1.x/ui-style.md) · [图解规范（PDF）](docs/assets/0.1.x/ui/watercolor-ui-spec.pdf)

## 组合适合自己的流程

W02 项目基础为 WebUI 增加持久项目和项目内后台导入。文档在所属项目内导入、打开和导出，不再有独立文档列表。项目内打开文档即可翻译全文、阅读和导出该次任务的译文，无需逐段接受；逐段审阅是另一条路径。文本翻译仍免建项目，也可显式把当前文本加入已有项目，不重新导入或翻译。创建或导入完成前若已经切页，迟到的响应不会打断当前页面。重开项目或任务书签可继续处理；无归属旧任务和 `#/tasks` 继续可用。独立普通翻译页无需建项目，支持显式生成、修改与复制译文，也可按需开启即时预览。翻译服务和模型在编辑页选择；设置中可选下次打开时「记住上次」或「固定服务」。设置也可选新开文本的默认原文和目标语言，恢复已保存的文本时保留原有语言方向。即时预览随编辑器当前服务，不另选模型，只从设置开启或关闭。预览连接的支持范围见[第 2 阶段验收指南](docs/plan/0.1.x/phase2-local-acceptance.md)。见[项目指南](docs/plan/0.1.x/project-foundation-guide.md)与[验证记录](docs/plan/0.1.x/evidence/project-foundation-0.1.x.md)。 离开文本翻译页时会提示确认是否放弃未保存的文字，打开设置或服务不会清空文本。

- **按需增加能力。** 从文本和 Markdown 开始，需要处理 PDF 时再安装可选组件。
- **需要时指定实现。** `--format` 表示文档或输出格式，`--adapter ID` 显式指定已安装的适配器。未指定时按兼容输入视图的最高匹配分选择，同分需要显式选择。排队任务固定所选实现及版本，期间变化则报错并提示重试。只接收文本的实现不会替代处理 PDF 文件或二进制上传所需的可选组件。
- **保留人工判断。** 对照原文与译文、保存草稿、接受修订，随时继续已有工作。
- **核对翻译范围。** 新模型请求仅以当前原文单元为翻译目标，相邻单元只供参考。模型若完整回显内部请求 JSON，翻译任务会在创建修订前失败；查看任务错误、检查模型后重试。导出前仍需检查短标签和段落是否有其他字段回显或相邻正文重复。既有接受译文和冻结产物不会被改写。
- **选择翻译提示词。** 本地[提示词库](docs/plan/0.1.0/prompt-library-guide.md)提供内置默认、可编辑副本、按连接绑定以及文档／单次覆盖，可通过 CLI 操作管理。编辑副本会创建新版本，修订记录实际使用的提示词；工作台目前没有提示词编辑页。
- **复用已接受译文。** 从同一冻结快照导出支持的格式，导出不会再次调用模型翻译。导出任务受理冲突时，本次尝试不会留下新快照，已有快照仍可使用。
- **保留原文结构。** CLI 使用 `--content-mode source` 可在没有目标语言或已接受译文时导出 Markdown/JSON；已导入的 PDF 也可复制经过校验的受管原件。默认仍需 `--target-lang` 导出已接受译文。
- **有意识地释放任务与产物。** `abandon TASK_ID` 结束失败任务的重试占用并保留错误历史；`artifacts DOC_ID delete ARTIFACT_ID` 默认只删除记录并保留文件字节，仅在需要清理内核默认导出目录中的受管文件时追加 `--file-action delete-owned`（显式 `--out` 外部文件不可使用该动作）。文件清理失败后可通过 `artifacts DOC_ID cleanup` 查看原因并对同一产物 ID 重试删除。备份与恢复边界见[开发指南](docs/plan/0.1.0/development-guide.md)。
- **升级记录前先备份。** 已有存储无需批量转换即可读取；首次执行归属、清理或 `abandon` 写入会将 DSH 记录存储单元升级到版本 2，首次保存提示词选择或追溯会升级到版本 3，创建项目会升级到版本 4，旧版程序随后会拒绝打开。回退须恢复完整 SQLite 和导出文件备份。
- **选择使用方式。** 可以打开浏览器工作台或 Windows 桌面预览，也可以使用 CLI，或通过 MCP 将 AI 客户端连接到共享内核。[MCP 指南](docs/plan/0.1.0/mcp-guide.md)
- **保存前纠正设置错误。** 模型兼容开关若不适用于路由中任何模型的协议，或推理参数无效，会按输入错误返回；CLI `settings --set` 的 JSON 格式错误或非对象根值（如 `null`、数组）在本地和远程模式均返回 `INVALID_ARGUMENT`，退出码 2。

## 开始使用

### 从源码快速启动

**从源码运行 0.1.0。** 按[安装指南](docs/plan/0.1.0/installation-guide.md)准备并启动。此前的 Release 及附件已撤下，预构建下载包延后提供。源码仓库现已公开。

默认使用 Node.js **26.13.0**（`.node-version`）和 npm。Node 24 仅保留兼容，支持范围仍为 `>=24.22.1 <25 || >=26.12.1 <27`。源码运行可使用这两个受支持主版本内更新的稳定补丁版；Node 25 和未来主版本暂不在支持范围内。CI 仅在 Linux、macOS 和 Windows 上验证 Node.js 26.13.0；Node 24 仍在支持范围内，但不再单独运行 CI。DSH bundle 的构建目标为 Node 26；Windows 便携包要求固定的官方 Node.js 26.13.0 可执行文件和对应许可。

Windows owner IPC 还需要内置 Windows PowerShell 5.1 与 .NET Framework，并允许 FullLanguage 与 `Add-Type`。内置命令不改变执行策略，仍受组织应用控制约束。无法核验原生命名管道权限或连接方身份时拒绝连接；详见[owner 控制指南](docs/plan/0.1.x/host-control-guide.md)。

1. 打开工作台，导入 TXT 或 Markdown 文件。
2. 需要机器翻译时配置模型，也可以直接录入自己的译文。
3. 审校并接受修订，导出结果。

配置、调试与贡献代码请看[开发指南](docs/plan/0.1.0/development-guide.md)。详细指南目前以中文为主。

启动器通过仅使用一次的 URL fragment 为本机浏览器配对；复制普通服务地址不能读取文档或设置。CLI 按 `--store`（或默认数据目录）连接已有 owner；stdio MCP 必须附加到该 owner。`--url` 仅核对其 HTTP origin，不能单独远程连接。CLI 相对 `--path` 和 `--out` 按调用者工作目录转为绝对路径后交给 owner。附加模式不支持 `--json-events`，请轮询 `task`。HTTP MCP 默认关闭，须显式使用 `serve --mcp-enabled`。中断附加请求会停止等待，不会停止 owner，也不证明已提交的工作已回滚。大响应分块发送在业务处理完成后限时 30 秒；发送停滞会关闭连接，不会重放操作。启动、鉴权、取消、drain 与退出行为见[本机宿主指南](docs/plan/0.1.x/host-control-guide.md)。

Windows 源码构建完成后，可运行 `npm run desktop`，在 Tauri 3/Wry 窗口中打开同一个欢迎页。首次编译窗口需有 Cargo、MSVC C++ 构建工具、Windows SDK 和 WebView2。在首页选择文件后，先选已有项目再确认，导入由宿主在后台继续处理。主题和水纹在**设置 → 外观**。重新开窗可回到同一任务，完成后打开结果文档。[桌面启动与恢复](docs/plan/0.1.x/host-control-guide.md#windows-desktop-preview)

桌面浏览器打开程序失败时，启动器会提示警告，但保留本地 owner 供 CLI/MCP 使用。请在有浏览器的会话中重新运行启动器进行配对。Linux 沙箱浏览器可能无法读取私有配对页，该桌面路径仍待实测，详见[主机控制指南](docs/plan/0.1.x/host-control-guide.md#browser-opener-limits)。

### 可选 PDF 与独立来源插件

处理 PDF 时，先按 [PDF 开发参考](docs/plan/0.1.0/pdf-development.md)准备 Windows 可选环境，再按 [PDF 指南](docs/plan/0.1.0/pdf-guide.md)操作。默认在线组件源目前没有可下载的 Release。

- **派生 BabelDOC 0.7.1+ivoraige.3 运行时与 Pillow 13.0.0。** 配套 PDF sidecar 需明确标识的 **BabelDOC 0.7.1+ivoraige.3** 源码派生桥，保留安全解析限额，并仅在同基线 ASCII 标识符中窄范围修正下划线分行；原样官方 0.7.1 wheel 缺少按位置回放所需的回调身份。旧 0.6.4、`0.7.1+ivoraige.1` 与 `.2` 记录仍可读取，但译文 PDF 回放需重新导入并明确核对接受修订。见[构建与迁移指南](docs/plan/0.1.x/babeldoc-0.7.1.md)；此派生版本已测 Linux x64/glibc 2.34，Windows/macOS 成包尚未验证。PDF 运行时锁现需 **Pillow 13.0.0**，请重新安装完整 lock 并重建冻结组件（编辑 lock 或历史快照不会更新已安装可执行文件；见[依赖验证和待验收范围](docs/plan/0.1.x/evidence/pillow-13.0.0.md)）。
- **语言路由（`en` ↔ `zh`）。** 本分支配套源码 sidecar 可将声明为 `en` 的 PDF 路由到 `zh`／`zh-CN`／`zh-Hans`，将声明为 `zh`／`zh-CN`／`zh-Hans` 的 PDF 路由到 `en`。请选择实际原文语言；程序不会自动识别。中文→英文 PDF 排版尚待真实 BabelDOC 与 Mac 目检，需使用本分支配套 sidecar（已有安装组件可能仍只支持英文来源）。原件 PDF 的来源模式导出不需要目标语言。
- **捕获清单、占位符上限与排版策略。**
  - 新导入的 BabelDOC PDF 会在工作台与冻结 JSON 摘要中显示捕获单位、翻译回调请求、未进入回调但保留的单位、行审计补录及空文本单位。这些是来源清单数量，不能证明原件文字全部捕获或翻译；行审计与空文本单位可能和保留单位重叠。
  - 新导入 PDF 的占位符对齐若达到搜索上限，会保留可用的公式 payload 或可见占位符，并记录警告。已有来源绑定不变；这不代表页面排版已经核验。
  - 新捕获的 PDF 固定 `fit-box-v1` 排版预检策略：回放可在重新检查可用空间后一起复用预试排的框与比例，再执行 BabelDOC 原有的 fit 检查。同时记录 `ascii-alnum-base-v1` 策略，在临时分行时保留明确夹在邻近、同样式横排 ASCII 字母或数字之间的低下划线，不移动字形或全局排序。旧引擎绑定需重新导入后才能回放译文 PDF，不能只升级元数据；其他公式和页面布局仍须核对。
- **PDF Markdown 导出与链接校验。**
  - PDF 的 Markdown 导出将已捕获的标题统一表示为未分级的小节，并将提取到的符号、标识符和未解出的占位符作为可见字面文本保留。文档标题和小节标题中的换行（含 Unicode 行分隔符、段分隔符）统一压平为空格。其他捕获单位仍为段落；导出无法恢复缺失文字、表格单元格、图片或准确的标题层级。行首空格和 Tab（包括混合前缀）仍是可见正文，不产生代码块。
  - 识别出的链接保留可见文字与跳转地址，包括紧邻标识符的 URL 和 `www` 地址、尖括号包围且保留末尾地址字符的 URL、ASCII 或 Unicode 标点（含中文标点）位于引号内或引号外的邮箱及 IPv6 主机；正文转义不会成为地址的一部分。邮箱按完整候选校验，支持 ASCII dot-atom 名称和使用 ASCII 句点分隔的 DNS/Unicode/Punycode 域名（域名经 IDNA 规范化，名称中的 URI 分隔符编码为地址数据）。无效的 `www` 候选和无效或不支持的邮箱候选保持纯文本，不会回退到较短地址。详见 [PDF 指南](docs/plan/0.1.0/pdf-guide.md) 的支持范围与边界规则。
- **任务配额与本地诊断。** 组件安装与文档任务共享有限后台任务配额：安装期间受理的文档任务排队等待；文档任务执行时提交安装会提示冲突，可在任务结束后重试。配套源码 sidecar 的 PDF 失败会保留有界本地诊断，公开错误不附加诊断 traceback；兼容行为与限制见 [PDF 开发参考](docs/plan/0.1.0/pdf-development.md)。
- **可选 MinerU 4.0.10 与独立来源插件。**
  - 源码包含可选的 MinerU 4.0.10 包，可通过 DSH profile 加载本地副本，保存原件、完整 MiddleJson 和图片资源，不配置翻译模型也能导出原文 MD/JSON 和逐字节原件 PDF。实验性同引擎 renderer 能从冻结快照回放人工接受的文本，无需调用翻译模型，也不借用 BabelDOC renderer。Linux CPU/flash 已用原创原生与纯图片扫描合成 PDF 完成真实导入、OCR 和同引擎回放，但表格／公式有文本漏项，PDF 字距也不理想，不能据此认定任意文档质量或独立分发已验收。使用已自行准备的本地 MinerU 环境前，请先阅读 [PDF 指南](docs/plan/0.1.0/pdf-guide.md)。
  - 独立本地来源插件通过停机后的 `ivoraige-plugins` 入口安装、禁用及恢复。MinerU 的 MIT 桥接包与主体分开打包，不包含原生运行时或模型。参见[离线插件安装](docs/plan/0.1.0/installation-guide.md#offline-independent-source-plugins)和 [P05 开发说明](docs/plan/0.1.x/plugin-delivery-development.md)。
  - 可选独立 BabelDOC 来源/输出包 `0.1.1`（对应引擎 `0.7.1+ivoraige.3`）：见[安装与兼容边界](plugins/babeldoc/README.md)。运行时准备及 PDF 质量仍需分别验证。

## 当前能力

**首个正式源码版本：`0.1.0`。** 功能和界面仍在持续完善。

| 领域 | 已有范围 |
| --- | --- |
| 文本与 Markdown | 导入、翻译任务、人工审校、Markdown/JSON 导出；Markdown 支持范围有单独说明。 |
| PDF · 可选 | 配套源码 sidecar 的原生文本英文→中文、中文→英文 PDF 路由，包含来源页码定位与 PDF/Markdown/JSON 冻结导出；中文→英文版面待真实引擎核验。 |
| 保存工作 | 持久保存文档、修订、任务和导出快照。 |
| 使用入口 | 本地浏览器工作台、可选 Windows 桌面源码预览、CLI、HTTP/SSE，以及 stdio 或 Streamable HTTP MCP。 |
| 平台 | Node.js 内核曾在 Windows、Linux、macOS 测试。PDF 开发准备已在 Windows x64 验证；目前不提供预构建下载包。 |

上述能力对应 `0.1.0` 源码，也可自行构建本地 npm 包。组件管理支持公开源匿名访问和私有源显式授权，但原默认 Release 已撤下。

扫描件 OCR、双语 PDF、EPUB、可复用术语库、Zotero 集成和通用文件处理工具仍属未来工作。在线模型会接收待译文本，并可能向你的供应商账户计费；本地工作台并不意味着翻译完全离线或免费。详细范围见[能力与限制](docs/plan/0.1.0/capabilities.md)。

### 适配器可用性与可读输出

缺件来源仅根据声明格式和兼容输入类型分类，不执行 matcher。导出发现与受理共用来源视图相容性检查：所选输出的 `requiredViews` 需要文档绑定的来源适配器、兼容的实现/schema 版本及声明的投影方法。缺件返回 `COMPONENT_MISSING`，版本或投影不相容返回 `PRECONDITION_FAILED`，均在创建快照或任务之前拒绝。全局格式描述已安装能力，文档 `availableOutputs` 和状态摘要按该文档冻结来源筛选；当服务齐备且至少一种输出在支持的内容模式下可用时，`exportDocument` 才报告可用。`requiredViews: []` 的输出仍可在无 Parse 时使用。受理成功后才撤销组件仍可能导致执行失败，失败任务保留冻结快照供恢复后重试。公开输入格式列表统一将 `markdown` 规范化为 `md`。JSON/Markdown 可读导出要求来源显式提供 `readableText` 投影；TXT 和 Markdown 声明原样投影，不请求来源视图的二进制输出仍独立可用。输出枚举与选择共用可用性规则，并可传入内容模式：disabled/failed 输出不可用，unavailable 输出仅可通过 `canRunUnavailable` 明确允许特定模式。显式输出版本必须是非空字符串，省略版本仍兼容为 `unversioned`。

进程内调用的显式输出版本约束会在导出受理前及执行时校验。恢复任务时，先按冻结快照的来源绑定、来源版本信息、内容模式及持久化适配器/版本检查尚未完成的输出，再将 paused/failed 改为 queued；已完成产物保留检查点，无需重新安装其原输出适配器。来源导入的发现、自动/显式选择和排队执行统一排除 unavailable、disabled、failed 状态。

## Q02 任务与导出文件保留

失败任务仍可重试，也会保留它引用的导出快照。需要放弃重试时，明确执行 `abandon TASK_ID`：状态变为 `abandoned`，原错误与任务历史仍可查询；`cancel` 不能代替该操作。排队、运行或暂停中的任务不能放弃。

`artifacts DOC_ID delete ARTIFACT_ID` 默认只删除产物记录，并返回保留文件的 `retainedPath`；显式 `--out` 文件以及没有归属标记的旧产物只能这样处理。只有确定要删除内核默认导出目录中的受管文件时，才加 `--file-action delete-owned`。内核会核对目录归属、原文件摘要、其他产物引用以及任务和读取租约。删除失败后，使用 `artifacts DOC_ID cleanup` 查找持久清理记录，排除原因后对原产物 ID 重试相同的删除命令；清理完成前不能复用该路径或释放相应快照。已经删除的文件只能从自己的备份恢复。

HTTP 和 MCP 有相同语义；参数、恢复步骤及备份边界见[开发指南](docs/plan/0.1.0/development-guide.md)。新建库将 DSH `ivoraige_records` 存储单元标为版本 2。已有版本 1 库仍可读取和进行普通写入；首次所有权、清理或 `abandon` 写入前，内核先同步将存储单元标为版本 2，再保存对应的 schema 3 记录，其他文档不会被批量改写。旧程序随后会在打开库时因单元版本不匹配而拒绝，不能只退回程序代码；需要恢复写入前的完整 SQLite 与导出文件备份。即使记录保存失败，单元也可能已升为版本 2，这是阻止旧程序写回的保守状态。本阶段没有迁移真实用户库。

### 共享产物文件身份

物理删除受管文件时，文件符号链接按完整规范目标计入共享引用，即使链接位于另一目录或使用不同文件名。无法确定目标的悬空链接会保守阻止物理删除。默认只删记录仍保留文件，且不要求文件系统身份查询。目录别名及实际卷的大小写语义继续保留；外部输出文件、链接路径本身不因此获得受管删除权限。既有外部并发替换边界不变。

受管文件在目录归属检查、摘要读取或删除期间消失，也会完成清理；权限、归属及文件内容变化错误仍保留为可重试的失败。

如果其他产物路径因目录权限被收回或悬空符号链接等原因无法检查，物理删除会返回 `CONFLICT`，并给出阻塞文档／产物 ID 及恢复指引。恢复访问或修复链接后重试，也可用默认保留文件操作删除阻塞记录；共享引用检查成功前不会改动两个文件。

### 组合宿主中的任务读取

进程内宿主可注册一次操作，并通过可独立选择的 CLI、REST 和 MCP 入口提供。工作台随操作变化刷新状态；产物读取共用归属和大小限制。见[组合用法](docs/plan/0.1.0/development-guide.md#p04-operation-and-entry-composition)及 [P04 验证记录](docs/plan/0.1.x/evidence/foundation-p04.md)。

提交任务或长时间执行的操作使用通用 CLI `call` 时，需要由同一 store 选定的常驻宿主，或调用方提供的 app；自建临时宿主会在创建工作前拒绝调用。本地可使用既有 CLI 别名等待任务完成并取得最终退出码。

`delete-owned` 需要资源访问和导出服务。缺少任一服务时，调用会在修改制品记录或建立清理标记之前返回 `COMPONENT_MISSING`；仅删除记录仍可由 Records 服务执行。MCP 会列出已经注册的工具；所需服务尚未挂载时，调用返回 `COMPONENT_MISSING`，服务就绪后同一工具可调用。`events: false` 仅关闭状态流；`/api/events` 任务流仍需 owner 鉴权。附加的 CLI 暂不提供任务事件流，请轮询任务。`components`、`exportDir` 和 `maxArtifactBytes` 配置需要 `store`。

Operations 可以先于 Records/Tasks 挂载。所需服务完成挂载后，即时任务查询及等待会使用请求开始时的 Records，并在该次等待内保持同一存储实例。缺少所需服务仍返回 `COMPONENT_MISSING`，默认 `createApp` 挂载顺序继续支持。

### MCP 请求取消

MCP HTTP 任务轮询断连会释放该请求的订阅，不取消持久任务。并行轮询互相独立；关闭入口会中止该入口尚未完成的请求。

## 未来方向

0.1.x 界面路线的第一步已打通共享欢迎页、文档导入与任务恢复，并在浏览器和 Windows 源码窗口完成实测。WebUI 继续作为独立入口维护，桌面端按页面和平台逐步验证、交付。[实现与平台验证记录](docs/plan/0.1.x/evidence/desktop-welcome-0.1.x.md)

1. **项目基础、普通翻译和设置并行推进。** 项目将记录文档与任务的归属。独立的普通翻译页支持免建项目使用，设置按导航、模型连接和预览选项逐项接入。
2. **把文档、审校和输出接入项目。** 文档加入项目时保留原文和修订历史，继续支持按文档导出，并能凭任务编号找回先前的任务。
3. **补齐项目工作流。** 在项目归属和记录稳定后，逐步支持保存流程、复用模板及局部重跑。[逐页迁移路线](docs/plan/0.1.x/desktop-ui-roadmap.md#页面迁移与功能改造同步交付)

可选格式与文件处理工具、持久术语、更丰富的审校流程，以及 KT、Zotero 等软件联动按各自依赖推进。后续方向还包括专门支持 Index-Translate 官方 API，以及优先级较低的 DSH 插件化安装探索。[0.1.x 工作包](docs/plan/0.1.x/work-packages.md) · [此前的 0.1.0 路线图](docs/plan/0.1.0/roadmap.md)

## 了解更多与参与

[工作台使用](docs/plan/0.1.0/workbench-guide.md) · [模型、连接及全局运行设置](docs/plan/0.1.0/settings-guide.md) · [开发指南](docs/plan/0.1.0/development-guide.md) · [问题反馈](https://github.com/KongouAirlines/ivoraige/issues)

欢迎告诉我们你想翻译或处理什么、在哪一步遇到困难，以及希望组合哪些工具。可以复现的反馈与原创或可分享的样本尤其有帮助。

维护者可以使用 [Codex issue 分类与重复初筛](docs/plan/0.1.x/issue-triage.md)，通过 OpenAI API 建议现有分类标签和可能重复的问题。重复候选由人判断，不会自动关闭 issue。

样本库开发在需授权访问的独立私有仓库 [translate-source-lib](https://github.com/KongouAirlines/translate-source-lib) 进行。参见[仓库分工与验证说明](docs/plan/0.1.x/sample-library.md)，了解当前已合并基线、样本使用权限，以及样本检查和实际 ivoraige 运行的区别。外部贡献者请先通过 issue 说明问题、公开来源与许可依据，不上传私人正文。

已有授权样本库检出的开发者可按上述说明运行离线跨仓库 smoke：用原创 Markdown、人工修订和冻结 JSON 导出核对重启重放，再交给 samplelib 检查库存。该检查不运行翻译模型、PDF 引擎或 OCR。

参与前请阅读[贡献指南](CONTRIBUTING.md)及[安全报告说明](SECURITY.md)。核心采用 **LGPL-3.0-or-later**，[LICENSE](LICENSE) 列出的自有业务模块采用 **MIT**。可选 BabelDOC Python 插件采用 **AGPL-3.0-only**，单独打包分发。贡献提交需附 DCO 签署。

基于 Cordis 与 DSH 构建，可选接入 BabelDOC。参见[第三方致谢](THIRD_PARTY.md)。
