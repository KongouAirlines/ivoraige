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
| Q04 | 需求/协议差异及源码交付元数据收口 | 相关需求/协议与当前交付元数据；按文档域并行 | [Windows PDF 构建记录与源码](evidence/windows-pdf-component.md)与[双 EXE、更新站和签名证据](evidence/windows-update-channel.md)已在分支核实，[CI 选择与历史回放](evidence/ci-scope.md)、[回归取舍与测量](evidence/regression-cost.md)见分支记录，成品待整合 | [基础契约与正确性](packages/foundation.md#q04) |
| P01 | DSH/Cordis 契约、最小宿主边界与护栏 | 本规划评审 | 已合入 #45（d48ec15）：[固定 pin 证据](evidence/foundation-runtime.md)、[PR #45](https://github.com/KongouAirlines/ivoraige/pull/45)、[CI](https://github.com/KongouAirlines/ivoraige/actions/runs/39909072802)；[候选隔离 PR #47](https://github.com/KongouAirlines/ivoraige/pull/47) 未进入合并链 | [基础契约与正确性](packages/foundation.md#p01) |
| P02 | 解析产物、原文快照及旧记录兼容 | P01、Q01 | 已合入 #48（cc36393）：[证据](evidence/foundation-p02.md)、[PR #48](https://github.com/KongouAirlines/ivoraige/pull/48)、[CI](https://github.com/KongouAirlines/ivoraige/actions/runs/39910273600) | [基础契约与正确性](packages/foundation.md#p02) |
| P03 | 适配器身份/格式分离与导入编排 | P01、P02 | 已合入 #49（e1c5d7d）：[证据](evidence/foundation-p03.md)、[PR #49](https://github.com/KongouAirlines/ivoraige/pull/49)、[PR 检查](https://github.com/KongouAirlines/ivoraige/pull/49/checks) | [基础契约与正确性](packages/foundation.md#p03) |
| P04 | 操作注册、跨域事件及入口收口 | P03；删除入口依赖 Q02 | 已合入 #52（9aad4db）；[分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-operation-entries)、[首次体验候选产物联验](evidence/first-run-0.1.x.md#11-候选产物联验)、[MCP 首次连接](evidence/first-run-0.1.x.md#07-mcp-首次连接)、[CLI 初始化](evidence/first-run-0.1.x.md#05-cli-初始化)、[CLI 直接翻译](evidence/first-run-0.1.x.md#04-cli-直接翻译)、[证据](evidence/foundation-p04.md#indexed-resource-ownership-and-review-corrections-2026-10-31) |  [基础契约与正确性](packages/foundation.md#p04) |
| P05 | 独立官方插件包与安装恢复 | P04；兼容范围定案前完成运行时基线复评（不要求升级） | [#97](https://github.com/KongouAirlines/ivoraige/pull/97) 的离线安装和崩溃恢复已合入；[格式 2 程序包](evidence/windows-component-inputs.md)已分离用户插件。[Windows 插件交付](evidence/windows-plugin-delivery.md)验证用户 Profile、私有工具及停机激活，普通入口、全平台归档和兼容边界待验收 | [基础契约与正确性](packages/foundation.md#p05)；[局部证据](evidence/mineru-source-p05-p06.md) |
| P06 | MinerU 纯解析插件 | P05、验证 V01–V04 | Linux 两样本及 macOS 混合扫描、旋转、纠偏、空白、损坏结构、大文件和带标签跨栏段落实测。跨平台安装和通用质量待验 | [PDF 与独立分发](packages/pdf.md#p06)；[扫描列与图内文字](evidence/mineru-layout-recovery-0.1.x.md)、[原页与选区](evidence/document-pdf-checks-0.1.x.md)、[局部证据](evidence/mineru-source-p05-p06.md)、[复杂 PDF](evidence/mineru-complex-pdf-0.1.x.md) |
| P07 | 第二同类插件与主体稳定性证明 | P06 后冻结的契约 | [#98](https://github.com/KongouAirlines/ivoraige/pull/98) 的独立 BabelDOC 来源包已合入；分支冻结后的独立安装/双来源同链证据保留；[.1历史证据](evidence/babeldoc-source-p07.md)、[.2兼容同步](evidence/babeldoc-source-p07-ivoraige2.md)；PDF质量仍分项待验 | [PDF 与独立分发](packages/pdf.md#p07) |
| P08 | PDF 依赖闭包与独立分发 | 清单核对可并行；成包依赖 P05 | BabelDOC 0.7.1 派生来源桥、Pillow 13.0.0 和原生 fit-box-v1 已合入 #95（1bba00c）并保留本地集成候选验证；[Windows x64 引擎和资源归档](evidence/windows-pdf-component.md)在分支通过断网单页回放，[独立插件联验](evidence/windows-plugin-delivery.md)接入适配器与受管资源。完整许可、跨平台成包及真实文档验收未完成。[来源桥证据](evidence/babeldoc-0.7.1.md)、[Pillow 证据](evidence/pillow-13.0.0.md)、[原生集成证据](evidence/babeldoc-native-fit-0.1.x.md)、[PR #95 整合回归](evidence/pdf-pr95-integration-0.1.x.md) | [PDF 与独立分发](packages/pdf.md#p08) |
| P09 | MinerU 自身重建及同译文 PDF 对照 | P06；受影响包依赖 P08 | 同引擎回放覆盖 macOS 英中长文、固定词表续篇和复杂 PDF，另测中文断行、双栏续表行距、跨页拆行与多层表头、13 页公开出版物排版及手工对齐的 BabelDOC 正文对照。通用质量与成本验收仍未完成 | [PDF 与独立分发](packages/pdf.md#p09)；[图表、公式与跨页正文](evidence/mineru-layout-recovery-0.1.x.md)、[成品排版检查](evidence/document-pdf-checks-0.1.x.md)、[局部证据](evidence/mineru-renderer-p09.md)、[排版与重放](evidence/mineru-complex-pdf-0.1.x.md)、[表格局部恢复](evidence/mineru-complex-pdf-0.1.x.md#单元格恢复与日期)、[续表位置](evidence/mineru-complex-pdf-0.1.x.md#续表位置与字号)、[跨页拆行](evidence/mineru-complex-pdf-0.1.x.md#跨页拆行与合并表头) |
| P10 | 跨引擎来源映射与 PDF 重建 | P07、P09；单独批准实验范围 | 草案 | [PDF 与独立分发](packages/pdf.md#p10) |
| P11 | 基础 PDF 工具：书签重建、OCR 可搜索副本 | 文档阶段接现有文档入口与任务/产物能力；可复用 U03 预检，不要求整个 U03、P09/P10 或特定 OCR 后端先完成 | 已纳入第 3 阶段，未实现；[#111](https://github.com/KongouAirlines/ivoraige/issues/111) | [交付边界](packages/pdf.md#p11) · [专项验收](validation/pdf.md#p11) |
| D01 | 桌面 HostSession/任务/worker/退出契约探针 | P01；集成依赖 P04 | [契约](../../requirements/0.1.x/host-control-contract.md)对应宿主与入口实现已合入 #127–#136，仍按子项验收；[Windows 本机通信与分发](evidence/host-native-0.1.x.md)替换脚本宿主，[只读附加及退出确认](evidence/host-controller-0.1.x.md)接通 CLI 和托盘桥接，[安装版本切换互斥](evidence/host-maintenance-0.1.x.md)沿用宿主写锁，[桌面配对与同代次退出](evidence/shell-session-0.1.x.md)已验证，[macOS 桌面退出](evidence/macos-desktop-quit-0.1.x.md)记录退出控制测试与图形会话验收边界，[选装入口与 MCP 控制](evidence/entry-controls-0.1.x.md)接通跨端协议，见[三端架构、发行门槛与分支接续](evidence/host-architecture-0.1.x.md)；[生命周期](evidence/host-control-lifecycle.md)、[Windows pipe 边界](evidence/host-windows-pipe.md)、[入口验证及未完成门禁](evidence/host-owner-entries.md)：`4882a83c` 历史三平台全套/安装包 smoke 通过；上游安全/生命周期修正接续中，[域恢复](evidence/host-domain-review.md)与[传输/会话](evidence/host-transport-review.md)见各层证据，新组合按[入口及成品记录](evidence/entry-controls-0.1.x.md)和对应提交的三平台 CI 核验，跨账户维护及正式发布介质验收仍未完成；[分块发送期限回归](evidence/host-owner-entries.md#bounded-chunk-delivery-lifetime-2026-11-16)已在分支验证；[后续接线边界](evidence/host-owner-entries.md#integration-handoff)，D01 不标完成 | [桌面生命周期](packages/desktop.md#d01) |
| D02 | WebUI 草稿日志及恢复 | 可先用 D01 草案做夹具；接线依赖 D01/P04 | 草案 | [桌面生命周期](packages/desktop.md#d02) |
| D03 | 首页先行、UI session 客户端、既有编辑迁移与事件定向失效 | P04/现有 Records；既有编辑不等待 W01/W02；测量与设计可并行 | [#107](https://github.com/KongouAirlines/ivoraige/pull/107) 修订与批量接受已合入，作为迁移基线；[首次体验候选产物联验](evidence/first-run-0.1.x.md#11-候选产物联验)、[交互介绍与清单](evidence/first-run-0.1.x.md#10-页面介绍与首次翻译)、[初始设置](evidence/first-run-0.1.x.md#09-工作台初始设置)和[首页语言球面](evidence/first-run-0.1.x.md#08-首页语言球面)已在分支实测。共享欢迎页、按 ID 恢复和浏览器验收已有[分支实测](evidence/desktop-welcome-0.1.x.md)。首页、文档、任务、审校与设置已在分支共用 [v1.4 淡彩控件](evidence/desktop-welcome-0.1.x.md#v14-淡彩控件)，[v1.5 首页与阅读样式](evidence/workflow-ui-0.1.x.md)和[全局象牙白配色修订](evidence/ui-ivory-0.1.x.md)已在分支复核，其余页面按交付矩阵验收 | [桌面生命周期](packages/desktop.md#d03) |
| D04 | 现有 host/browser 性能和故障基线 | [测量协议](desktop.md)；可并行 | [测试用时](evidence/regression-cost.md)已有本地对照，未测成品资源基线 | [桌面生命周期](packages/desktop.md#d04) |
| D05 | Tauri 3 桌面版、独立托盘与原生集成 | 探针并行；最小窗口接所需 D01/D03 接口，各交付按实际功能、平台引用 D01–D04 相关证据，见[渐进路线](desktop-ui-roadmap.md) | [安装与登录自启复验](evidence/first-run-0.1.x.md#service-trial)、[首次体验候选产物联验](evidence/first-run-0.1.x.md#11-候选产物联验)、[仅托盘基础设置](evidence/first-run-0.1.x.md#06-仅托盘基础设置)、[安装初选、稳定 CLI 与 Web 配对](evidence/first-run-0.1.x.md#03-安装与启动)、Windows Tauri 3/Wry 最小窗口和同域关窗重开已有[分支实测](evidence/desktop-welcome-0.1.x.md)，[原生宿主构建与发行](evidence/host-native-0.1.x.md)已接入，[独立托盘原生查询](evidence/tray-observer-0.1.x.md)已在 Windows 验证，[安装维护接口和原生包核验](evidence/host-maintenance-0.1.x.md)已接入，[翻译中关窗与重开](evidence/shell-session-0.1.x.md)及[选装入口与原生托盘控制](evidence/entry-controls-0.1.x.md)已实测，[取消停止与换代重开](evidence/tray-lifecycle-0.1.x.md#取消停止与换代重开)见 Windows 回归记录，[托盘图标、跨屏菜单与状态](evidence/tray-status-0.1.x.md)已在 Windows 验证，[Windows Slint 安装与受管更新](evidence/managed-update-0.1.x.md)已接入维护锁，[损坏版本回退保护与冷启动](evidence/managed-update-0.1.x.md#127-入口回归基线-b3676420)、当前用户离线安装和卸载重装已实测，[维护选择与旧布局回退](evidence/managed-update-0.1.x.md#维护选择与旧布局回退)有无头回归，[#152](https://github.com/KongouAirlines/ivoraige/pull/152) 补充真实 Windows Sandbox、登录自启和关闭回归；`08dcf20` 候选无头通过，[离线 GUI 复现](evidence/windows-setup-journey.md)确认已安装桌面却未出现可见窗口，宿主报权限错误，首发待修复和[成品复验](validation/desktop.md#windows-product)。[Windows 安装引擎对照](evidence/windows-installer-comparison.md)验证两种范围的版本隔离与失败重试，选用 Inno Setup 与 Rust。[按组件打包](evidence/windows-component-inputs.md)已验证八种组合、真实文件和损坏下载。[稳定入口](evidence/windows-installed-entries.md)已验证控制台、图形分派、管道及跨版本 MCP 命令。[运行协调](evidence/windows-launch-lifecycle.md)已复测 Sandbox 的卷根权限、同一托盘刷新和已配对窗口复用。[单文件首装](evidence/windows-setup-wizard.md)覆盖实际向导、系统登记和卸载。[修改、修复和恢复](evidence/windows-maintenance.md)接入按范围维护和运行中退出。[更新与回退](evidence/windows-update-channel.md)接入同源发行、按已选组件更新和上版恢复。[中文向导与跨版本维护](evidence/windows-wizard-recovery.md)覆盖实际绘制和原版文件不可用时的处理。其他平台托盘待验 | [桌面生命周期](packages/desktop.md#d05) |
| W01 | 能力/产物/来源契约与默认链的真实组合证明 | P02、P03、P04；独立插件证据接 P05 | 草案 | [可组合工作流](packages/workflows.md#w01) |
| W02 | 项目基础、可保存模板/实例版本、运行追溯与局部重跑 | [项目基础](packages/workflows.md#项目基础切片) 接 P02/P04 和现有 Records/Tasks，不等完整 W01；完整工作流依赖 W01，复用 P02/P04/P05；[admission-text@1](packages/workflows.md#w02-admission-text) 先行仅需现有 Records/Tasks/P04，外部另接 I01.shared | [#116 基础工作台已合入](https://github.com/KongouAirlines/ivoraige/pull/116)，[分支恢复、取消和局部重跑验证](evidence/workflow-ui-0.1.x.md)、[直接翻译局部恢复与补译](evidence/direct-recovery-0.1.x.md)、[可编辑全文译稿与可选审校](evidence/document-translation-0.1.x.md)、[单段与跨页补译](evidence/document-translation-0.1.x.md#按段补译与跨页恢复)、[跨任务后台补译](evidence/document-translation-0.1.x.md#跨任务后台补译)、[同章上下文与按词库变化重译](evidence/document-term-consistency-0.1.x.md)，其余按切片验收 | [可组合工作流](packages/workflows.md#w02)；[W-V02.admission-text](validation/workflows.md#w-v02-admission-text) |
| W03 | 新增项目/工作流内容工作台与卡片/参数编辑（既有编辑迁移属 D03） | W01、W02、D03；发布管理 UI 子交付 W03.publish-ui@1 另接 I01.callable@1；自动销毁另依赖 D02 | 草案 | [可组合工作流](packages/workflows.md#w03) |
| W04 | 高级节点图编辑与无损视图切换 | W02、W03；不作为真实组合保存的前置 | 草案 | [可组合工作流](packages/workflows.md#w04) |
| U01 | 独立普通翻译、可选即时预览、局部候选与修订交互 | P04；仅预览切片另需 U02 模型/连接与预览设置交付（[U-V02.preview-settings](validation/ui.md#u-v02-preview-settings)），普通页不等 U02；保留既有 Records/翻译服务；预览使用当前编辑器的服务和模型，内置引擎/语言包及 #39 非前置，转项目另接 W02 项目基础 | [示例、直接译文和失败重试](evidence/first-run-0.1.x.md#10-页面介绍与首次翻译)已合入 #140–#152 首启链；其余按子项验收 | [普通翻译与管理 UI](packages/ui.md#u01) |
| U02 | 分组导航、五类设置（含文本翻译进页服务偏好和即时预览启停）、模型/连接管理与插件配置归属 | 导航/模型设置依赖 P04；插件管理另接 P05；项目区接 W02，资源准备接 P08/对应插件 | [按服务试译](evidence/first-run-0.1.x.md#service-trial)、[服务选择、重看和隐藏清单](evidence/first-run-0.1.x.md#10-页面介绍与首次翻译)、[公共预设模拟验证](evidence/first-run-0.1.x.md#02-index-translate)、[首次使用进度与首译判断](evidence/first-run-0.1.x.md#01-共享进度)、[界面语言及 OpenAI 模型目录已在分支验证](evidence/workbench-i18n-0.1.x.md)，[未保存编辑与切换语言](evidence/navigation-guard-0.1.x.md)、[离开页面保护](evidence/shell-session-0.1.x.md)、[跨窗口偏好、术语草稿保护及 HTTP MCP 开关同步](evidence/entry-controls-0.1.x.md)，[逐段审阅中英文验证](evidence/workflow-ui-0.1.x.md)，其余按子项验收 | [普通翻译与管理 UI](packages/ui.md#u02) |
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

按[首发执行表](rollout.md#首发前逐个-pr)，在插件交付与普通入口联验之间依次开展[CI、测试、文档清理](maintenance-review.md)，再由 P05、P08、U02 联验插件使用，最后用同一批成品核对[候选范围](releases.md)。实际结果归上表对应工作包，旧证据只说明当时的环境与覆盖边界。

首发后按[结构改造顺序](rollout.md#首发后的更新顺序)继续。P01 固定的运行时升级或同 SHA 构建缩减依[专项评估](runtime-sequence.md)单独验证。以下是各支线已有的依赖关系。

[页面顺序](desktop-ui-roadmap.md#页面迁移与功能改造同步交付)为首页先行，项目基础、普通翻译、设置并行，随后迁移项目内文档/审校/输出，最后补齐项目能力；与格式、插件和软件联动互不构成总门禁。

W01 的前置是 P02/P03/P04，P05 只承接独立插件证据；W02 紧接可保存组合，W03 衔接内容工作台，W04 图编辑后置。U01 普通页在 P04 后可独立推进，不等待 U02、项目、画布或桌面，转项目接 W02 项目基础；仅预览切片等待 U02 模型/连接与预览设置通过 [U-V02.preview-settings](validation/ui.md#u-v02-preview-settings) 后再按 U-V01 验收，不等待 U02 无关管理页；U02 按导航/设置、模型/连接、插件管理拆 PR，U03 按术语/存储/预检交付。F01/F02 按各自前置进入窄范围支线。KT 与 Zotero 同级高优先，可与共享接口/适配契约并行联调；端到端验收按上表引用确切子交付版本和验收 ID，不要求整个 I01 完成。I01.callable@1 通过本机受控 CLI 验收发布与运行，W03.publish-ui@1 后置接同一管理服务；U03.terms@1 是实际术语后端前置，不等待 U03 全部页面。KT 不等待 Zotero 或 OpenAI 包装，也不等全部 PDF、桌面或 W04 图编辑。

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
| [#28](https://github.com/KongouAirlines/ivoraige/issues/28)、[历史许可审计](../0.1.0/pdf-license-audit.md) | P08；发行前独立门禁 | 撤下旧包、加入许可证不等于实际依赖拆分或旧包问题已修 |
| [pdf-store-relocation](../follow-ups/pdf-store-relocation.md)、[pdf-source-restoration](../follow-ups/pdf-source-restoration.md) | P02/P03 相关兼容回归 | 资源搬迁、同源重导入复用、跨引擎迁移是不同验收 |
| [#23](https://github.com/KongouAirlines/ivoraige/issues/23) 的 F6-3/F9-4 | 小型协议校验修复可独立，完整服务管理远期 | 同一非法 compat/reasoningEfforts 错误映射只算一类；不等待模型目录重设计 |
| [records-update-validation](../follow-ups/records-update-validation.md) | D04 可先观察；是否优化由测量决定 | 不为性能删除事务/适用性/schema 校验 |
| [#13](https://github.com/KongouAirlines/ivoraige/issues/13) | [独立样本库与验证分工](sample-library.md)；ivoraige 保留实际流程与回归验证 | 样本库开发移至需授权访问的私库 translate-source-lib；观察报告导出器本轮不承接，需要时沿 #13 另立工作包；#53 已关闭未合并，不在主仓库复制语料或工具；基础链不等待完整样本库，不默认外发或公开材料 |
| [#21](https://github.com/KongouAirlines/ivoraige/issues/21)、[#22](https://github.com/KongouAirlines/ivoraige/issues/22)、[#23](https://github.com/KongouAirlines/ivoraige/issues/23) | 远期；接口留实际扩展点 | 风格/漫画/超分/完整服务配置不阻塞首轮；不预定 schema 或默认引擎 |

完整报告复核已进入 [审计映射](audit/README.md)。若实现时发现阻塞本轮验收的正确性缺陷，先拆小修复 PR，不能借“架构重构以后处理”跳过；表外低优先主题按原事项触发条件处理。

P05 controlled offline package delivery implementation and its remaining V04a/P08
limits are described in [the development record](plugin-delivery-development.md).
