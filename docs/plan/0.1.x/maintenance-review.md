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
| 14 归并 | `docs/README.md`、`docs/plan/README.md`、本目录 README、`0.1.0/foundation-plan.md` | 首层只做用户、开发和设计分流；计划目录说明版本沿革；专题页保留领域依据。把重复的下一步、版本表和门槛改为链接，保留可定位的旧标题或跳转锚点 |
| 14 校准 | [后续事项](../follow-ups/README.md)、[发版文档绑定](../follow-ups/release-documentation-binding.md)、`inputs-decisions.md` | 按稳定 ID 对照已合入代码与实际成品。把旧发布叙述标注为历史时点，重复事项指向主项，不再复制状态。仍需实测的部分单列，不能只凭 PR 合入断言完成 |
| 归档，不作为操作指南 | `mvp`、`0.1.0/installation.md`、`public-installation.md`、`documentation.md`、`pr-review`、`0.1.x/audit` 与 `evidence` | 保留日期、基线和失败记录。移出现行操作导航，不改写历史结论、原始复核映射、稳定需求 ID 或许可资料。审计映射的 JSON、CSV 和正文先查消费者和生成关系 |

**易误删的构建输入。** [release-docs.mjs](../../../scripts/release-docs.mjs)选择七份 `0.1.0` 指南和能力说明，加上 `0.1.x/host-control-guide.md`，生成八份离线帮助。`package.json`、`pack-npm.mjs`、`build-distribution.mjs`、`verify-release.mjs` 和 `test/release-docs.test.mjs` 也依赖这些文件。`docs/assets` 的工作台图片和 `0.1.x/ui` 中的资源仍由发行或 Web 构建读取。先统一或交叉校验清单，改路径时同一 PR 修复站内链接、源码引用和产物测试。检验从源码归档重建、离线打开安装版与便携帮助、npm 文件一致，最后才删旧副本。

<a id="tests"></a>
## 测试删改清单

先看场景能否从当前支持的入口到达，以及失败会给使用者造成什么影响。已经退役的布局、纯实现细节和没有独立风险的参数排列可以删除。会损坏用户数据、绕过权限、破坏恢复或造成误报的场景即使少见也要保留。替换检查时，用原故障或受控失败核对检出能力。04、08、09 随实现迁移断言，15 先精简测试，12 再用成品复验。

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

[Kernel distribution smoke](../../../.github/workflows/kernel-smoke.yml) 统一选择平台，复用每台机器上的依赖和构建结果。[回放记录](evidence/ci-scope.md)列出选择依据和验证边界。

- 草稿不占用构建机。转为可供审阅、重新打开及后续提交按 PR 相对基线的完整差异计算，包含以其他开发分支为基线的 PR。推送到 `main` 比较更新前后的提交。
- 只有明确列出的规划文件可以仅检查本地链接、稳定锚点和编号。其他变更按[选择规则](../../../scripts/ci-scope.mjs)合并所需平台，业务逻辑通常只用 Linux。涉及文件路径、进程、权限、原生窗口、托盘或安装的变更增加相应平台和专项。实际构建输入与发行帮助不能当作纯规划。
- 发布分支、版本标签、合并队列和手动运行走全量。无法确定差异时也走全量。出现误选时可手动运行同一提交，或将仓库变量 `IVORAIGE_CI_FULL` 设为 `true` 让后续事件强制全量，含草稿。恢复按需分流时移除变量。
- 在 Windows 回归构建中复用托盘和宿主。实际点击、运行中修改、跨账户和卸载仍按[成品验收](validation/desktop.md#windows-product)在隔离的交互桌面验证。手动选择 `interact` 可在具备图形会话的运行器验证 WebView2 页面。
- [Pages 部署](../../../.github/workflows/publish-update-pages.yml)和 [issue 分类](../../../.github/workflows/issue-triage.yml)保持独立授权和事件。常规测试不会因此获得发布权限。

分支规则若要求固定检查名，先核对实际运行中的检查。按需平台的作业可能不存在，不能把可选矩阵中的每个作业设为所有 PR 的必需检查。
