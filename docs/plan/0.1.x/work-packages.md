# 0.1.x 工作包与依赖

先读目标 ID 的一行，再打开对应领域详情、契约章节和验证 ID。版本范围见[候选分期](releases.md)；领域详情不重复维护进度。

## 状态与证据

本表维护当前工作包的执行状态及实现/验收证据。“草案”表示尚未实施；分支通过后记录提交与未完成范围，集成验收后再标完成。当前交付能力见[能力表](../0.1.0/capabilities.md)。历史报告及审计映射仅是固定来源，纳入规划不等于修复；已有 follow-up 保留自身事项身份与结案条件，不另复制工作包进度。

子交付以 `父包.名称@契约版本` 引用，定义与责任见[I01 子交付](packages/formats-integrations.md#共享子交付)、[U03.terms@1](packages/ui.md#u03-terms)、[W03.publish-ui@1](packages/workflows.md#w03-publish-ui)。它们不是新顶层工作包；实现/验收证据按子 ID 写入本表所属父包行，不能把某个子交付通过当作父包全部完成。

## 执行状态与依赖（唯一表）

| ID | 目标 | 前置 | 状态 / 实施与验收证据 | 详情 |
| --- | --- | --- | --- | --- |
| Q01 | 导出受理冲突的快照原子性/补偿 | 按现有契约先复现；可独立于 P01 | 已合入 #46（f4858d0）；修复提交 `4e929478`，本地专项验证见 [Q01 证据](evidence/foundation-qfix.md#q01--export-admission)；[PR #46 旧 head CI](https://github.com/KongouAirlines/ivoraige/actions/runs/39927549289) 不覆盖本次修复 | [基础契约与正确性](packages/foundation.md#q01) |
| Q02 | 产物、失败任务与快照引用释放 | P01 固定删除/恢复边界 | 已合入 #51（7eb5ad9）；[证据](evidence/foundation-q02.md#unresolvable-shared-artifact-references-2026-10-31)，[PR #51](https://github.com/KongouAirlines/ivoraige/pull/51) | [详细契约及退化](packages/foundation.md#q02) |
| Q03 | 设置值/缺件错误与 CLI 非法 JSON/根值 | 当前协议；可独立于 P01 | 已合入 #46（f4858d0）；PR #46 的基础修复 `4e929478`、原生 DSH CAS 修复 `76758b9` 与 compat 完整修复 `a2d1fd1`；本地验证见 [Q03 基础证据](evidence/foundation-qfix.md#q03--settings-and-cli-errors)、[部分保存与 CAS 证据](evidence/foundation-qfix.md#46-cas-review-correction--native-dsh-settings-conflicts)、[compat 证据](evidence/foundation-qfix.md#46-protocol-specific-compat-review-correction)、[CLI 根值验证](evidence/foundation-qfix.md#q03-cli-json-root-validation)；[完整代码 head a2d1fd1 的 CI](https://github.com/KongouAirlines/ivoraige/actions/runs/40057038484) 已通过 | [基础契约与正确性](packages/foundation.md#q03) |
| Q04 | 需求/协议差异及源码交付元数据收口 | 相关需求/协议与当前交付元数据；按文档域并行 | [Windows PDF 构建记录与源码](evidence/windows-pdf-component.md)与[双 EXE、更新站和签名证据](evidence/windows-update-channel.md)已在分支核实，[CI 选择与历史回放](evidence/ci-scope.md)、[回归取舍与测量](evidence/regression-cost.md)、[随包帮助](maintenance-review.md#docs)、[安装版联验](evidence/windows-product-validation.md)、[13B 测试成品和许可文件核对](evidence/windows-13b-0.1.1.md)、[升级样本](evidence/windows-upgrade-baseline.md)和[原需求去向](#原需求去向)已有记录，发布授权、完整依赖告知和协议差异仍待核实 | [基础契约与正确性](packages/foundation.md#q04) |
| P01 | DSH/Cordis 契约、最小宿主边界与护栏 | 本规划评审 | 已合入 #45（d48ec15）：[固定 pin 证据](evidence/foundation-runtime.md)、[PR #45](https://github.com/KongouAirlines/ivoraige/pull/45)、[CI](https://github.com/KongouAirlines/ivoraige/actions/runs/39909072802)；[候选隔离 PR #47](https://github.com/KongouAirlines/ivoraige/pull/47) 未进入合并链 | [基础契约与正确性](packages/foundation.md#p01) |
| P02 | 解析产物、原文快照及旧记录兼容 | P01、Q01 | 已合入 #48（cc36393）：[证据](evidence/foundation-p02.md)、[PR #48](https://github.com/KongouAirlines/ivoraige/pull/48)、[CI](https://github.com/KongouAirlines/ivoraige/actions/runs/39910273600) | [基础契约与正确性](packages/foundation.md#p02) |
| P03 | 适配器身份/格式分离与导入编排 | P01、P02 | 已合入 #49（e1c5d7d）：[证据](evidence/foundation-p03.md)、[PR #49](https://github.com/KongouAirlines/ivoraige/pull/49)、[PR 检查](https://github.com/KongouAirlines/ivoraige/pull/49/checks) | [基础契约与正确性](packages/foundation.md#p03) |
| P04 | 操作注册、跨域事件及入口收口 | P03；删除入口依赖 Q02 | 已合入 #52（9aad4db）；[分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-operation-entries)、[首次体验候选产物联验](evidence/first-run-0.1.x.md#11-候选产物联验)、[MCP 首次连接](evidence/first-run-0.1.x.md#07-mcp-首次连接)、[CLI 初始化](evidence/first-run-0.1.x.md#05-cli-初始化)、[CLI 直接翻译](evidence/first-run-0.1.x.md#04-cli-直接翻译)、[证据](evidence/foundation-p04.md#indexed-resource-ownership-and-review-corrections-2026-10-31) |  [基础契约与正确性](packages/foundation.md#p04) |
| P05 | 独立官方插件包与安装恢复 | P04；兼容范围定案前完成运行时基线复评（不要求升级） | [#97](https://github.com/KongouAirlines/ivoraige/pull/97) 的离线安装和崩溃恢复已合入；[格式 2 程序包](evidence/windows-component-inputs.md)已分离用户插件。[插件交付](plugin-delivery-development.md)中的 [Windows 实测](evidence/windows-plugin-delivery.md)已验证桌面、Web 和 CLI 的本地安装、重启激活、停用与恢复，[17A](rollout.md#首发还需完成的改造) 已在 Windows 本地验证旧 Profile 升级、共享、重启、配置重载及禁用 Markdown 后 TXT 可用。17B 的[设置模板](../../../bundles/ivoraige-model-settings/cordis.patch.yml)保留旧包名。Windows 上已从本地 npm 包离线安装，验证两次启动、设置和 Markdown 可用，合成凭据仍在原 Profile。18A 从包声明生成插件目录。18B 在 CLI 增加[启动故障恢复](../0.1.0/installation-guide.md#插件导致程序无法启动时)，复用现有停用和回退事务，保留原 CLI、HTTP、MCP 插件接口。[19E 受管插件更新与恢复](rollout.md#首发还需完成的改造)在 Windows 分支通过跨版本原快照回放。[13B](evidence/windows-13b-0.1.1.md) 已在新装和升级后验证按需安装、重启和同引擎重建，公开源仍待核对 | [基础契约与正确性](packages/foundation.md#p05)；[局部证据](evidence/mineru-source-p05-p06.md) |
| P06 | MinerU 纯解析插件 | P05、验证 V01–V04 | Linux 两样本及 macOS 混合扫描、旋转、纠偏、空白、损坏结构、大文件和带标签跨栏段落实测。跨平台安装和通用质量待验 | [PDF 与独立分发](packages/pdf.md#p06)；[原生等式与冻结导出](evidence/mineru-native-equations-0.1.x.md)、[扫描列与图内文字](evidence/mineru-layout-recovery-0.1.x.md)、[原页与选区](evidence/document-pdf-checks-0.1.x.md)、[局部证据](evidence/mineru-source-p05-p06.md)、[复杂 PDF](evidence/mineru-complex-pdf-0.1.x.md) |
| P07 | 第二同类插件与主体稳定性证明 | P06 后冻结的契约 | [#98](https://github.com/KongouAirlines/ivoraige/pull/98) 的独立 BabelDOC 来源包已合入；分支冻结后的独立安装/双来源同链证据保留；[.1历史证据](evidence/babeldoc-source-p07.md)、[.2兼容同步](evidence/babeldoc-source-p07-ivoraige2.md)；PDF质量仍分项待验 | [PDF 与独立分发](packages/pdf.md#p07) |
| P08 | PDF 依赖闭包与独立分发 | 首发先验一个引擎，成包依赖 P05 | [19A 选型与来源核对](pdf-distribution-closure.md#011-首个独立插件的选择)优先验证 MinerU。[4.5.8 Windows x64 依赖与实装](evidence/mineru-4.5.8-0.1.x.md)沿用用户主动获取第三方资源的方式。[13B 归档核对](evidence/windows-13b-0.1.1.md)确认独立适配器不捆绑引擎和模型。BabelDOC 0.7.1 派生来源桥、Pillow 13.0.0 和原生 fit-box-v1 已合入 #95（1bba00c）并保留本地集成候选验证；[Windows x64 引擎和资源归档](evidence/windows-pdf-component.md)在分支通过断网单页回放，[独立插件联验](evidence/windows-plugin-delivery.md)从桌面安装、导入、保存译文并下载 PDF，CLI 在两个库中验证原件及重装回放。完整许可、跨平台成包及真实文档验收未完成。[来源桥证据](evidence/babeldoc-0.7.1.md)、[Pillow 证据](evidence/pillow-13.0.0.md)、[原生集成证据](evidence/babeldoc-native-fit-0.1.x.md)、[PR #95 整合回归](evidence/pdf-pr95-integration-0.1.x.md) | [PDF 与独立分发](packages/pdf.md#p08) |
| P09 | MinerU 自身重建及同译文 PDF 对照 | P06；受影响包依赖 P08 | [4.5.8 Basic 与 Flash](evidence/mineru-4.5.8-0.1.x.md)在分支验证，待整合。早期同引擎回放覆盖 macOS 英中长文、固定词表续篇和复杂 PDF，另测中文断行、双栏续表行距、跨页拆行与多层表头、13 页公开出版物排版及手工对齐的 BabelDOC 正文对照。通用质量与成本验收仍未完成 | [PDF 与独立分发](packages/pdf.md#p09)；[原生等式与冻结导出](evidence/mineru-native-equations-0.1.x.md)、[图表、公式与跨页正文](evidence/mineru-layout-recovery-0.1.x.md)、[成品排版检查](evidence/document-pdf-checks-0.1.x.md)、[局部证据](evidence/mineru-renderer-p09.md)、[排版与重放](evidence/mineru-complex-pdf-0.1.x.md)、[表格局部恢复](evidence/mineru-complex-pdf-0.1.x.md#单元格恢复与日期)、[续表位置](evidence/mineru-complex-pdf-0.1.x.md#续表位置与字号)、[跨页拆行](evidence/mineru-complex-pdf-0.1.x.md#跨页拆行与合并表头) |
| P10 | 跨引擎来源映射与 PDF 重建 | P07、P09；单独批准实验范围 | 草案 | [PDF 与独立分发](packages/pdf.md#p10) |
| P11 | 基础 PDF 工具：书签重建、OCR 可搜索副本 | 文档阶段接现有文档入口与任务/产物能力；可复用 U03 预检，不要求整个 U03、P09/P10 或特定 OCR 后端先完成 | 已纳入第 3 阶段，未实现；[#111](https://github.com/KongouAirlines/ivoraige/issues/111) | [交付边界](packages/pdf.md#p11) · [专项验收](validation/pdf.md#p11) |
| D01 | 桌面 HostSession/任务/worker/退出契约探针 | P01；集成依赖 P04 | [契约](../../requirements/0.1.x/host-control-contract.md)对应宿主与入口实现已合入 #127–#136，仍按子项验收；[Windows 本机通信与分发](evidence/host-native-0.1.x.md)替换脚本宿主，[只读附加及退出确认](evidence/host-controller-0.1.x.md)接通 CLI 和托盘桥接，[安装版本切换互斥](evidence/host-maintenance-0.1.x.md)沿用宿主写锁，[桌面配对与同代次退出](evidence/shell-session-0.1.x.md)已验证，[macOS 桌面退出](evidence/macos-desktop-quit-0.1.x.md)记录退出控制测试与图形会话验收边界，[选装入口与 MCP 控制](evidence/entry-controls-0.1.x.md)接通跨端协议，见[三端架构、发行门槛与分支接续](evidence/host-architecture-0.1.x.md)；[生命周期](evidence/host-control-lifecycle.md)、[Windows pipe 边界](evidence/host-windows-pipe.md)、[入口验证及未完成门禁](evidence/host-owner-entries.md)：`4882a83c` 历史三平台全套/安装包 smoke 通过；上游安全/生命周期修正接续中，[域恢复](evidence/host-domain-review.md)与[传输/会话](evidence/host-transport-review.md)见各层证据，新组合按[入口及成品记录](evidence/entry-controls-0.1.x.md)和对应提交的三平台 CI 核验，跨账户维护及正式发布介质验收仍未完成；[分块发送期限回归](evidence/host-owner-entries.md#bounded-chunk-delivery-lifetime-2026-11-16)已在分支验证；[后续接线边界](evidence/host-owner-entries.md#integration-handoff)，D01 不标完成 | [桌面生命周期](packages/desktop.md#d01) |
| D02 | WebUI 草稿日志及恢复 | 可先用 D01 草案做夹具；接线依赖 D01/P04 | 草案 | [桌面生命周期](packages/desktop.md#d02) |
| D03 | 首页先行、UI session 客户端、既有编辑迁移与事件定向失效 | P04/现有 Records；既有编辑不等待 W01/W02；测量与设计可并行 | [#107](https://github.com/KongouAirlines/ivoraige/pull/107) 修订与批量接受已合入，作为迁移基线；[首次体验候选产物联验](evidence/first-run-0.1.x.md#11-候选产物联验)、[交互介绍与清单](evidence/first-run-0.1.x.md#10-页面介绍与首次翻译)、[初始设置](evidence/first-run-0.1.x.md#09-工作台初始设置)和[首页语言球面](evidence/first-run-0.1.x.md#08-首页语言球面)已在分支实测。共享欢迎页、按 ID 恢复和浏览器验收已有[分支实测](evidence/desktop-welcome-0.1.x.md)。首页、文档、任务、审校与设置已在分支共用 [v1.4 淡彩控件](evidence/desktop-welcome-0.1.x.md#v14-淡彩控件)，[v1.5 首页与阅读样式](evidence/workflow-ui-0.1.x.md)和[全局象牙白配色修订](evidence/ui-ivory-0.1.x.md)已在分支复核，其余页面按交付矩阵验收 | [桌面生命周期](packages/desktop.md#d03) |
| D04 | 现有 host/browser 性能和故障基线 | [测量协议](desktop.md)；可并行 | [Windows 安装版](evidence/windows-upgrade-baseline.md)已记录短时资源、开窗与退出，[测试用时](evidence/regression-cost.md)另计。长时负载、故障和其他平台仍待测 | [桌面生命周期](packages/desktop.md#d04) |
| D05 | Tauri 3 桌面版、独立托盘与原生集成 | 探针并行；最小窗口接所需 D01/D03 接口，各交付按实际功能、平台引用 D01–D04 相关证据，见[渐进路线](desktop-ui-roadmap.md) | [本轮成品复测](evidence/windows-product-validation.md)从资源管理器双击走到系统卸载、重装和数据恢复。按需入口见[组件](evidence/windows-component-inputs.md)、[稳定命令](evidence/windows-installed-entries.md)和[运行协调](evidence/windows-launch-lifecycle.md)。[向导](evidence/windows-setup-wizard.md)、[维护](evidence/windows-maintenance.md)、[回退](evidence/windows-update-channel.md)与[中文界面](evidence/windows-wizard-recovery.md)各有专项结果。原故障见[离线 GUI 复现](evidence/windows-setup-journey.md)，旧安装布局、窗口与托盘探索见[历史索引](https://github.com/KongouAirlines/ivoraige/blob/7b089272a628238088dd99194113ada0211a036f/docs/plan/0.1.x/work-packages.md#状态与证据)。[成品矩阵](validation/desktop.md#windows-product)中的跨账户验证与其他平台原生体验仍待完成 | [桌面生命周期](packages/desktop.md#d05) |
| W01 | 能力/产物/来源契约与默认链的真实组合证明 | P02、P03、P04；独立插件证据接 P05 | 草案 | [可组合工作流](packages/workflows.md#w01) |
| W02 | 项目基础、可保存模板/实例版本、运行追溯与局部重跑 | [项目基础](packages/workflows.md#项目基础切片) 接 P02/P04 和现有 Records/Tasks，不等完整 W01；完整工作流依赖 W01，复用 P02/P04/P05；[admission-text@1](packages/workflows.md#w02-admission-text) 先行仅需现有 Records/Tasks/P04，外部另接 I01.shared | [#116 基础工作台已合入](https://github.com/KongouAirlines/ivoraige/pull/116)，[分支恢复、取消和局部重跑验证](evidence/workflow-ui-0.1.x.md)、[直接翻译局部恢复与补译](evidence/direct-recovery-0.1.x.md)、[可编辑全文译稿与可选审校](evidence/document-translation-0.1.x.md)、[单段与跨页补译](evidence/document-translation-0.1.x.md#按段补译与跨页恢复)、[跨任务后台补译](evidence/document-translation-0.1.x.md#跨任务后台补译)、[同章上下文与按词库变化重译](evidence/document-term-consistency-0.1.x.md)，其余按切片验收 | [可组合工作流](packages/workflows.md#w02)；[W-V02.admission-text](validation/workflows.md#w-v02-admission-text) |
| W03 | 新增项目/工作流内容工作台与卡片/参数编辑（既有编辑迁移属 D03） | W01、W02、D03；发布管理 UI 子交付 W03.publish-ui@1 另接 I01.callable@1；自动销毁另依赖 D02 | 草案 | [可组合工作流](packages/workflows.md#w03) |
| W04 | 高级节点图编辑与无损视图切换 | W02、W03；不作为真实组合保存的前置 | 草案 | [可组合工作流](packages/workflows.md#w04) |
| U01 | 独立普通翻译、可选即时预览、局部候选与修订交互 | P04；仅预览切片另需 U02 模型/连接与预览设置交付（[U-V02.preview-settings](validation/ui.md#u-v02-preview-settings)），普通页不等 U02；保留既有 Records/翻译服务；预览使用当前编辑器的服务和模型，内置引擎/语言包及 #39 非前置，转项目另接 W02 项目基础 | [示例、直接译文和失败重试](evidence/first-run-0.1.x.md#10-页面介绍与首次翻译)已合入 #140–#152 首启链；其余按子项验收 | [普通翻译与管理 UI](packages/ui.md#u01) |
| U02 | 分组导航、五类设置（含文本翻译进页服务偏好和即时预览启停）、模型/连接管理与插件配置归属 | 导航/模型设置依赖 P04；插件管理另接 P05；项目区接 W02，资源准备接 P08/对应插件 | [按服务试译](evidence/first-run-0.1.x.md#service-trial)、[服务选择、重看和隐藏清单](evidence/first-run-0.1.x.md#10-页面介绍与首次翻译)、[公共预设模拟验证](evidence/first-run-0.1.x.md#02-index-translate)、[流式直连验证](evidence/index-translate-0.1.1.md)、[首次使用进度与首译判断](evidence/first-run-0.1.x.md#01-共享进度)、[界面语言及 OpenAI 模型目录已在分支验证](evidence/workbench-i18n-0.1.x.md)，[未保存编辑与切换语言](evidence/navigation-guard-0.1.x.md)、[离开页面保护](evidence/shell-session-0.1.x.md)、[跨窗口偏好、术语草稿保护及 HTTP MCP 开关同步](evidence/entry-controls-0.1.x.md)，[逐段审阅中英文验证](evidence/workflow-ui-0.1.x.md)，[插件页安装、重试与重启生效](evidence/windows-plugin-delivery.md#断网复测)、[系统卸载后重装并回放译稿](evidence/windows-product-validation.md#从首次双击到重装)，其余按子项验收 | [普通翻译与管理 UI](packages/ui.md#u02) |
| U03 | 术语后端、术语页、数据与存储设置子页及可解释预检切片 | U03.terms@1 仅需 P01/P02 及现有翻译接点，不等 U02/UI；术语页接 U02 与该后端，存储接 Q02/P02，项目挂载接 W02，预检接 P03 | [项目文档候选、作用域与译名对照实测](evidence/document-term-consistency-0.1.x.md)，其余按切片验收 | [普通翻译与管理 UI](packages/ui.md#u03) |
| F01 | DOCX 窄范围提取、草稿与原生回写 | P02、P03；公共入口 P04，独立交付 P05 | 草案 | [格式与软件协作](packages/formats-integrations.md#f01) |
| F02 | 可重排 EPUB 窄范围读取与原生回写 | P02、P03；公共入口 P04，独立交付 P05 | 草案 | [格式与软件协作](packages/formats-integrations.md#f02) |
| F03 | PPTX 提取与版面约束回填 | P02、P03；公共入口 P04，独立交付 P05 | 草案 | [格式与软件协作](packages/formats-integrations.md#f03) |
| F04 | XLSX 用户选区文本与公式隔离 | P02、P03；公共入口 P04，独立交付 P05 | 草案 | [格式与软件协作](packages/formats-integrations.md#f04) |
| I01 | 共用外部 API、可调用方案与薄协议适配；Zotero 高优先切片 | I01.shared@1 ← P04；I01.callable@1 ← I01.shared@1、W02、U03.terms@1；I01.zotero@1 ← I01.shared@1、P02/P03 导入与产物能力；方案调用再接 I01.callable@1。独立交付接 P05；不等 KT 或 W03 UI | 草案 | [格式与软件协作](packages/formats-integrations.md#i01) |
| I02 | KT 高优先集成；其他网页/OCR 入口后续切片 | [I01.shared@1、I01.callable@1](packages/formats-integrations.md#共享子交付)（后者含 U03.terms@1），独立交付接 P05；不依赖整个 I01、I01.zotero@1、OpenAI 包装或 W03.publish-ui@1 | 草案 | [格式与软件协作](packages/formats-integrations.md#i02) |
| I03 | 笔记/知识库及电子书文件交换 | I01.shared@1、P05；电子书成品按 F02 | 草案 | [格式与软件协作](packages/formats-integrations.md#i03) |

## 每包验收与回退

详情按[基础](packages/foundation.md)、[PDF/分发](packages/pdf.md)、[桌面](packages/desktop.md)、[工作流](packages/workflows.md)、[UI](packages/ui.md)、[格式/协作](packages/formats-integrations.md)分组。每包链接验收 ID，案例集中到[验证索引](validation.md)。

## 下一批执行顺序

首发前的拆分以[实施顺序](rollout.md#首发前逐个-pr)为准。按[验收矩阵](validation/desktop.md#windows-product)核对同一批安装包、便携包和更新文件。本地插件样包的验证单独记录，实际结果归上表。

首发后的[结构调整](rollout.md#首发后的更新顺序)按上表的最小依赖推进。涉及工作台的交付查[页面路线](desktop-ui-roadmap.md#页面迁移与功能改造同步交付)，模型连接与预览授权查 [U-V02.preview-settings](validation/ui.md#u-v02-preview-settings)。外部软件按实际调用的[接口切片](external-api.md)分别联调。更换运行时或调整构建闭包前复核[专项评估](runtime-sequence.md)。

## 去重关联与远期边界

| 原事项 / 证据 | 本轮承接 | 不重复新建的范围 |
| --- | --- | --- |
| [design-v3](../follow-ups/design-v3.md)、[#29](https://github.com/KongouAirlines/ivoraige/issues/29)；PR1-01、PR4-02/03/04、M18-1/6、F9-2 | P01–P04 | 契约、导入编排、入口归属/产物读取、跨域事件；旧编号不改 |
| [#111](https://github.com/KongouAirlines/ivoraige/issues/111)；v1 F‑08/F‑09 | P11、文档阶段 | 只排书签与可搜索副本；扫描净化关联 #22，列远期 |
| [#14](https://github.com/KongouAirlines/ivoraige/issues/14)；P7-2/3、P12-2 | P03、P06/P07、P09/P10 | 适配器通用化与真实 PDF 质量分开，不将其视为一个大 PR |
| [#16](https://github.com/KongouAirlines/ivoraige/issues/16)与 2026-10-20 可保存/按需组合方向 | P02、P05–P07、W01–W04、U01–U03、D01–D05 | 纯解析与真实组合均需证明；完整共享权限/多库管理后续分期，不再将所有项目流程含糊归远期 |
| v1 F-07、v2 EPUB/Office 目标 | F01–F04 | DOCX/EPUB 按原分期保留；PPTX/XLSX 独立切片，不改旧主优先级、不冒充已实现 |
| [共享接口契约](../../requirements/0.1.x/contracts.md#稳定对外接口与可调用方案)、[#41](https://github.com/KongouAirlines/ivoraige/issues/41)、[#42](https://github.com/KongouAirlines/ivoraige/issues/42) | I01/I02，复用 P04、W01–W03 及术语后端 | 共用 API、方案发布、OpenAI 包装与 KT 接入按切片验收，不新建第二任务树 |
| v1 F-23/F-24/F-25 与历史客户端候选 | I01–I03 | 协作以公共契约及显式交接为核心，软件候选不是承诺全部完成的清单 |
| [#28](https://github.com/KongouAirlines/ivoraige/issues/28)、[历史许可审计](../0.1.0/pdf-license-audit.md) | P08；各 PDF 包分发前单独验收 | 撤下旧包、加入许可证不等于实际依赖拆分或旧包问题已修 |
| [pdf-store-relocation](../follow-ups/pdf-store-relocation.md)、[pdf-source-restoration](../follow-ups/pdf-source-restoration.md) | P02/P03 相关兼容回归 | 资源搬迁、同源重导入复用、跨引擎迁移是不同验收 |
| [#23](https://github.com/KongouAirlines/ivoraige/issues/23) 的 F6-3/F9-4 | 小型协议校验修复可独立，完整服务管理远期 | 同一非法 compat/reasoningEfforts 错误映射只算一类；不等待模型目录重设计 |
| [records-update-validation](../follow-ups/records-update-validation.md) | D04 可先观察；是否优化由测量决定 | 不为性能删除事务/适用性/schema 校验 |
| [#13](https://github.com/KongouAirlines/ivoraige/issues/13) | [独立样本库与验证分工](sample-library.md)；ivoraige 保留实际流程与回归验证 | 样本库开发移至需授权访问的私库 translate-source-lib；观察报告导出器本轮不承接，需要时沿 #13 另立工作包；#53 已关闭未合并，不在主仓库复制语料或工具；基础链不等待完整样本库，不默认外发或公开材料 |
| [#21](https://github.com/KongouAirlines/ivoraige/issues/21)、[#22](https://github.com/KongouAirlines/ivoraige/issues/22)、[#23](https://github.com/KongouAirlines/ivoraige/issues/23) | 远期；接口留实际扩展点 | 风格/漫画/超分/完整服务配置不阻塞首轮；不预定 schema 或默认引擎 |

完整报告复核已进入 [审计映射](audit/README.md)。若实现时发现阻塞本轮验收的正确性缺陷，先拆小修复 PR，不能借“架构重构以后处理”跳过；表外低优先主题按原事项触发条件处理。

### 原需求去向

编号沿用[冻结的 v1.0](../../requirements/v1.0/)。[v2.0 §9.3–9.4](../../requirements/v2.0/01_design_v2.0.md)保留原优先级与分段验收。这里按领域定位差异。实际能用的入口见[能力说明](../0.1.0/capabilities.md)，各项仍按上表的证据和验收条件判断。

| 原需求 | 现有范围 | 待验或后续边界 |
| --- | --- | --- |
| F-01、04、29、31、38 | CLI、MCP、按需界面共享宿主，Windows 可维护安装 | P01、P04、D01、D04、D05。按需加载模型、插件动态注册、跨版本数据迁移各需独立验证。远程多设备部署不在本轮 |
| F-02、03、05、10、11、12、20、27、28、32、37 | 独立翻译、服务选择、试译与逐段编辑 | U01、U02、W01–W04、I01。多文体、多模型分工、成本策略、保存分享和外部兼容入口按能力逐项验证 |
| F-06、07、08、09、13、21、22、30、41、42 | PDF 插件、文档任务、接受译文与冻结导出 | P02–P11、F01–F04、W01–W03。其他格式、章节、工具、联读、解析校正和全篇审校分别验收 |
| F-14–F-19、39、40 | 项目术语、范围与复用 | U03、W02、I01。自动建库分类、参考译本、翻译记忆与外部词典不由术语保存证明 |
| F-23–F-26 | 文件和本机操作入口 | I01–I03。网页翻译、截图 OCR、文献及外部精翻需各自的集成 |
| F-33–F-36、43、44 | 本轮不验收 | 自动调度与预热、视觉小说、漫画、协作交接、字幕保留原需求 |
