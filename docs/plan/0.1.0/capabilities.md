# 0.1.0 能力与限制

本页描述 `0.1.0` 源码及自行构建的本地 npm 包；`v2.0` 是设计文档版本。此前的 Release 附件已撤下，当前从源码运行，PDF 使用 Windows 开发准备路径或已有本机组件。历史测试与版本差异见[实施记录](README.md)。

## 已合入能力与平台边界

| 能力领域 | 当前可用范围 | 主要边界 |
| --- | --- | --- |
| TXT / Markdown | 导入、翻译、人工编辑、接受修订、MD / JSON 输出 | Markdown 是已验证子集（支持文件开头有效的 YAML 映射头部原样保留，表格、内嵌 HTML 等仍拒绝）；完整科学或文学翻译质量未做系统评价 |
| PDF（可选 BabelDOC） | BabelDOC 自身捕获、受管理原件、来源页码与坐标、单语 PDF / MD / JSON 导出 | 英文→中文曾实测；中文→英文路由已实现但尚无真实引擎／Mac 视觉验收；没有扫描件 OCR、双语 PDF、跨引擎重建保证 |
| MinerU 解析与同引擎回放（实验源码包） | DSH profile 显式装配、本地 4.0.10 SDK 协议桥、完整 MiddleJson/资源保存、原文 MD/JSON/原件 PDF；严格单 span 的人工接受译文可由同一引擎冻结回放 PDF；Linux CPU/flash 原创原生与扫描样本实测 | 两个合成 PDF 不代表任意 PDF 或 OCR 质量；表格/公式有分类和文本覆盖缺口，PDF 英文字距不理想；未作 BabelDOC 同译文对照、完整安装闭包或跨平台运行验收；不自动下载权重 |
| 修订与复用 | 按语言保存草稿与接受版本，满足适用条件时零模型调用复用 | 模型调用后、落库前崩溃不能保证供应商没有执行请求；`zh` 与 `zh-CN` 为独立修订作用域 |
| 项目全文译稿 | [翻译空白段、就地修改、可选审校与导出](../0.1.x/evidence/document-translation-0.1.x.md)。历史直接译文可显式填入空白段。 | 未审校修订不会自动进入已接受译文。空白或已失效的段落需在导出前处理。首次写入此功能的数据需 Records v8。 |
| 历史直接翻译 | [按段保留原文和补译](../0.1.x/evidence/direct-recovery-0.1.x.md)，按五类查看已捕获内容，按所选任务冻结导出 | 仅对已识别的坏候选自动重试一次。无映射文字不自动翻译。真实 BabelDOC 重建和真实模型质量仍待验收 |
| 冻结导出与来源模式 | 同任务多格式共用快照，编辑不改变已有快照，导出不调用翻译模型；支持 `--content-mode source` 原文导出 | 不覆盖同名文件；格式可用性取决于已装插件与文档来源绑定 |
| 任务与产物生命周期 | 持久状态、进度、取消；翻译／导出暂停与恢复；失败任务 `abandon` 与产物记录／受管文件删除（`retain` / `delete-owned`） | PDF 导入可取消但不支持暂停续传；安装任务不续传下载；受管文件删除与清理写入会将记录存储单元升至版本 2 |
| 使用入口 | 浏览器工作台、Windows 桌面预览、Windows 独立托盘、CLI、HTTP/SSE、MCP stdio／Streamable HTTP 共享内核 | HTTP 本机回环监听；同一 SQLite 由单个内核进程持有；MCP 客户端具有该内核的编辑、设置和组件管理权限 |
| 模型与组件 | DSH 设置、凭据及模型访问；按需安装或挂载 BabelDOC | 公开组件源可匿名读取，或选择本地清单安装；在线模型会收到待译内容并可能计费；Index-Translate 是可选预设 |
| 逐单位翻译提示词 | 本地模板、按模型连接与功能绑定、文档及单次覆盖、修订追溯 | 仅 CLI／共享 operation 管理；无工作台编辑页、项目设置或其他模型功能；首次保存会将记录存储单元升至版本 3；见[提示词库](prompt-library-guide.md) |
| 平台支持 | Node.js 26.15.1 内核在 Linux、macOS、Windows 运行三平台 CI（Node 24 保留运行时兼容）；旧 `v0.1.0-dev.0` Windows x64 便携包与 PDF 组件曾在 Windows Sandbox 实测 | 新版 `0.1.0` Windows 本地候选介质已有[首启安装验收](../0.1.x/evidence/first-run-0.1.x.md#service-trial)，尚未核验正式签名发行物及在线更新通道；Linux/macOS 独立原生安装仍未交付 |

## 已合入的首次体验与服务验证

桌面和 Web 工作台可以[逐项试译已保存的服务](settings-guide.md#试译已保存的服务)，保留默认模型和任务记录。可通过设置接口显式选择 [Index-Translate 免密连接](settings-guide.md#index-translate)。[模拟验证](../0.1.x/evidence/first-run-0.1.x.md#02-index-translate)覆盖直接翻译、重试和导出。[一次在线试译](../0.1.x/evidence/first-run-0.1.x.md#service-trial)确认了当次请求和回显，未评估调用配额、价格、长期可用性或翻译质量。

## 项目与普通翻译

W02 项目基础已合入，[功能指南](../0.1.x/project-foundation-guide.md)：持久项目、项目内异步导入、任务归属及恢复，项目页和文本工作台可显式加入未归属的已有文档及译稿。Windows 真实 Host/HTTP、状态刷新及浏览器验证见[实施证据](../0.1.x/evidence/project-foundation-0.1.x.md)；基础工作流模板、实例和独立普通翻译页（U01）均已合入。即时预览默认关闭，使用当前编辑器服务与模型；启用仍需用户确认。高级节点编辑、精译与完整术语管理待后续交付。

## 尚未交付的规划范围

- **术语库与格式扩展**：项目术语与基础 PDF 工具已有局部实现；完整术语资源管理、跨项目能力、EPUB、Zotero、RAG 等仍需完善。
- **0.1.x 拟议改造**：[0.1.x 计划](../0.1.x/README.md)中的独立插件安装与回滚、BabelDOC 与 MinerU 同类插件及桌面生命周期已有实现；更广样本质量、正式发行依赖闭包与跨平台成品验收仍待完成。

## 使用指南导航

[安装与首次启动](installation-guide.md) · [文本与 Markdown 工作台](workbench-guide.md) · [PDF 工作台](pdf-guide.md) · [模型与组件设置](settings-guide.md) · [提示词库](prompt-library-guide.md) · [MCP 客户端接入](mcp-guide.md)
