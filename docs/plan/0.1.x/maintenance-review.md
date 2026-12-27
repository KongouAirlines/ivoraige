# 规划文档、测试与 CI 的清理审计

[实施顺序](rollout.md) · [验证索引](validation.md) · [工作包与证据](work-packages.md)

基线为 [08dcf20](https://github.com/KongouAirlines/ivoraige/tree/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5)。`git ls-files` 统计到 `docs/plan/mvp` 下 29 份 Markdown、`0.1.x/evidence` 下 63 份、`follow-ups` 下 24 份，`test` 根部 158 份 `*.test.mjs`、`test/native` 下 17 份 MJS，以及 6 个工作流。下列是按用途和调用链核对的处置建议，未逐个证明所有文件都可达。数量不作为删减目标。

<a id="docs"></a>
## 文档与旧规划

以读者现在要做什么来决定保留位置。版本归 [releases](releases.md)，进展、依赖及证据归 [work-packages](work-packages.md)，改造先后归 [rollout](rollout.md)，已支持行为归[能力表](../0.1.0/capabilities.md)。旧阶段使用了相同版本号，必须看文档用途和所指提交。

| 处理时点 | 文件或目录 | 具体动作和保留条件 |
| --- | --- | --- |
| 基础规划 | `installation.md`、`first-run-entries.md`、`first-run-delivery.md`、`desktop-lifecycle.md` | 统一安装默认值、维护、关闭后启动和无托盘降级。过往 PR 只说明当时验证范围。后续变更只在负责该规则的页面描述细节 |
| 实现随改 | 根目录中英文 README、`0.1.0` 下安装、PDF、MCP 和工作台指南、`host-control-guide.md` | 分栏列出安装版、便携、npm、源码的真实入口。删除安装版的旧 ZIP 解压和选介质步骤，保留便携 ZIP 解压及仍适用的 npm 命令。外置 `--binary` 与开发依赖移至源码和维护章节。按实际签名包路径复验，未放行前不提供下载承诺 |
| 旧实现退出时 | `installer/README.md`、[安装维护](../0.1.0/installation-maintenance.md)、`tray/README.md` | Sandbox、构建、诊断和指南绑定集中一处，组件目录留下特有构建与调试。旧 Slint 操作步骤随调用方退出；保留历史提交链接、托盘独立探针和故障恢复说明 |
| 首发后归并 | `docs/README.md`、`docs/plan/README.md`、本目录 README、`0.1.0/foundation-plan.md` | 首层只做用户、开发和设计分流；计划目录说明版本沿革；专题页保留领域依据。把重复的下一步、版本表和门槛改为链接，保留可定位的旧标题或跳转锚点 |
| 首发后校准 | [后续事项](../follow-ups/README.md)、[发版文档绑定](../follow-ups/release-documentation-binding.md)、`inputs-decisions.md` | 按稳定 ID 对照已合入代码与实际成品。把旧发布叙述标注为历史时点，重复事项指向主项，不再复制状态。仍需实测的部分单列，不能只凭 PR 合入断言完成 |
| 归档，不作为操作指南 | `mvp`、`0.1.0/installation.md`、`public-installation.md`、`documentation.md`、`pr-review`、`0.1.x/audit` 与 `evidence` | 保留日期、基线和失败记录。移出现行操作导航，不改写历史结论、原始复核映射、稳定需求 ID 或许可资料。审计映射的 JSON、CSV 和正文先查消费者和生成关系 |

**易误删的构建输入。** [release-docs.mjs](../../../scripts/release-docs.mjs)选择七份 `0.1.0` 指南和能力说明，加上 `0.1.x/host-control-guide.md`，生成八份离线帮助。`package.json`、`pack-npm.mjs`、`build-distribution.mjs`、`verify-release.mjs` 和 `test/release-docs.test.mjs` 也依赖这些文件。`docs/assets` 的工作台图片和 `0.1.x/ui` 中的资源仍由发行或 Web 构建读取。先统一或交叉校验清单，改路径时同一 PR 修复站内链接、源码引用和产物测试。检验从源码归档重建、离线打开安装版与便携帮助、npm 文件一致，最后才删旧副本。

<a id="tests"></a>
## 测试删改清单

每个候选记录原场景、保留风险、替代入口和可重现的失败。新用例先在旧缺陷或受控故障上失败，再在修复后通过。没有等价覆盖的用例留存。高成本的独有场景可移入明确触发的成品验收。组件、维护和发行的断言随实施顺序 04、08、09 同步改，12 复验成品，15 再归并共用测试。

| 测试或脚本 | 清理与替换 | 何时可以移除旧断言 |
| --- | --- | --- |
| `test/install-plan.test.mjs`、`release-media.test.mjs` | 将三种整包和 MinerU 专有勾选改成共享文件与八种入口组合。保留断网完整性、错误平台、混版、签名、陈旧文件排除 | 旧构建路径退出且新清单和真实 EXE 都有验证。模拟 EXE 只作打包夹具 |
| `test/native/setup-scope.mjs`、`setup-kit.mjs` | 保留无头事务、取消和隔离。替换“全机修改总被拒绝”和“有陌生文件就拒绝整个卸载”的通过条件。PE 标头只检查 GUI 子系统 | 真实双账户授权维护、外来文件保留、成品打开和系统卸载验证通过；仍测未授权操作拒绝 |
| `test/native/managed-install.mjs`、`managed-update.mjs`、`test/shell-updates.test.mjs` | 同版本变更、文件缺失和回退复用样本。独立保留重复启动、菜单、用户文件、在线失败。`install-slots.mjs` 仍使用 `managed-install.mjs` 的暂存逻辑 | 旧调用方退出且新检查覆盖正确激活与恢复后，删除直接约束 `release-*`、`tray.hint`、旧更新目录名的断言 |
| `test/windows-release-tooling.test.mjs`、`pages-release.test.mjs`、`release-signing.test.mjs`、`audit_release_archives_test.py` | 分开测便携 ZIP 和单文件安装，保留签名来源、离线目录、线上过期续期、产物污染和许可边界 | Pages 不再反解安装 ZIP 且所有消费者已迁移后，才删除该 ZIP 的固定路径检查 |
| `test/native/tray-*.mjs`、`test/native/welcome-windows.mjs` | `tray-actions-windows` 已导入 `tray-recovery-windows`，同一任务不重复调用。区分自动化状态、交互菜单、观察性能和页面 DOM；开发入口测试仍负责快速诊断 | 在成品中复用探针，列清每项实际触发方式。仅文档提到的交互场景先转入验收表，避免因常规 CI 未调用就删除 |
| `npm test`、`test:ci`、`check:ui` 和三种载体 smoke | 前两者用相同主测试集合，构建前提与超时不同。UI 快速子集保留本地用途。业务样本与断言共享，载体各自实装 | 可合并测试选择逻辑，保留各自超时和构建前提；通过比较实际用例列表与平台差异，确认无漏跑再去掉同一任务内重复执行 |

**必须继续守住的风险。** `retention-domain`、`host-domain-journal`、`host-maintenance*` 保护旧库、单写者与故障恢复。`export`、`export-tasks`、`export-projection-contract`、`index-translate` 分别涉及数据隔离、冻结、并发和零模型调用。`document-terms` 验证术语适用范围。淘汰旧安装布局并不意味着可以淘汰真实用户数据夹具。质量问题按 [#59](https://github.com/KongouAirlines/ivoraige/issues/59)、[#60](https://github.com/KongouAirlines/ivoraige/issues/60)、[#61](https://github.com/KongouAirlines/ivoraige/issues/61) 的复现条件复核当前路径，保留能揭示不同错误的样本。

<a id="ci"></a>
## CI 成本与覆盖

[纯规划 PR #140 的运行](https://github.com/KongouAirlines/ivoraige/actions/runs/50044918141)从创建到更新约 12 分 18 秒。[08dcf20 主干运行](https://github.com/KongouAirlines/ivoraige/actions/runs/51946126596)的 Windows 回归步骤约 428 秒、独立安装重装 66 秒，Linux 与 macOS 回归分别约 150 和 219 秒。以上是单次工作流或步骤的墙钟差，不能相加当成用户等待时间，也不代表长期平均。优先看 Windows 慢用例、可安全分流的规划改动与重复构建。

| [现有工作流](../../../.github/workflows) | 应保留的责任 | 下一步 |
| --- | --- | --- |
| `kernel-smoke.yml` | 三平台、Python 发行夹具、锁定 DSH、原生探针和隔离安装 | 先按测试文件统计耗时与重试，检查是否共享端口、目录或数据库。纯规划变更可单独做链接、锚点、编号和文档检查，其他情况保持矩阵 |
| `windows-desktop-welcome.yml` | 开发窗口与同域宿主。页面交互目前需要手动 `interact` | 补安装器与发行链的触发路径，成品交互放在有真实桌面的隔离环境。无人桌面 CI 不得伪报通过 |
| `windows-tray.yml` | 无完整前端的独立构建与图标注册、移除 | 若能复用同一编译结果，先验证独立性及耗时。不要把短作业无条件串到最长的 Windows 链 |
| `macos-desktop-quit.yml` | AppKit、WKWebView 和真实退出流程 | 保留平台专项，补共享退出协议变化的触发验证 |
| `publish-update-pages.yml` | 受控的手动发布和线上回读 | 切换组件来源时同期修改。普通 PR 仅构造隔离站并验签，不赋予部署权限 |
| `issue-triage.yml` | 新 issue 分类与手动处理 | 不在常规 PR 回归路径。保留读写分离，独立评估分类质量、频率与成本 |

**分流实验**只识别明确不参与构建且不承载测试夹具的规划路径。先在现有全量检查旁记录决策；纯规划、指南或资产、混合、跨目录改名、删除、未知差异各跑一例。涉及构建输入、契约、工作流、依赖、测试、无法判定时走全量。保留主干、发布分支、标签、合并队列和手动全量验证。比较同类 PR 的等待时间、运行分钟、失败归因、重试和漏跑，再决定是否启用。

核对 `test/ci-policy.test.mjs` 与实际分支规则。`kernel-smoke.yml` 的检查名称仍标 26.13.0，实际 Node 为 26.15.1。基线读回的 main 保护信息与生效规则未列必需状态检查；变更时重查。保留稳定检查结果，不能让要求的检查因路径过滤一直等待，也不能把失败的依赖当作跳过。先试运行替代检查，再处理旧名称、触发器及策略测试。出现误分流立即恢复全量。
