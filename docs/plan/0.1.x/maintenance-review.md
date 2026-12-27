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

[回归取舍与本地结果](evidence/regression-cost.md)区分已退役的测试和仍受支持的故障。只检查用户可遇到、维护者需要发现的问题。少见的越权、丢失数据、无法退出和回退失败仍有独立价值。

| 范围 | 保留的检出能力 |
| --- | --- |
| 安装和更新 | `release-media`、`release-signing`、`pages-release` 核对签名、载荷和更新站。成品用 [Windows 矩阵](validation/desktop.md#windows-product)验证在线与离线、运行中维护、失败恢复、快捷方式及卸载。旧的无头脚本只能复现历史行为。仍有调用方的安装槽和更新逻辑保留写锁、损坏、路径和回退检查 |
| 便携和 npm | 共用未变动的归档，各类损坏各选代表样本。干净源码、许可、宿主、离线指南和页面重建对比见 [release-docs](../../../test/release-docs.test.mjs) |
| CLI、Web、托盘和宿主 | 共用解析器的非法参数只验证一次。保留真实进程转发、权限、配对、断连、并发草稿、跨项目隔离和不同入口的实际启动。探针不能替代真实菜单及窗口操作 |
| 本地与 CI | `npm test` 先构建，`npm run test:ci` 使用已经构建的同一套代码，两者运行相同的主测试。`npm run check:ui` 是本地快速子集，CI 不在主测试前后再跑它。安装、便携和 npm 的实际启动路径分别验证 |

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
