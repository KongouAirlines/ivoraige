# 规划文档、测试与 CI 的清理审计

[实施顺序](rollout.md) · [验证索引](validation.md) · [工作包与证据](work-packages.md)

[首发暂停时的基线](https://github.com/KongouAirlines/ivoraige/tree/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5)及[最初的审计清单](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/docs/plan/0.1.x/maintenance-review.md)保留当时的数量与风险。清理依据是现有使用路径、构建依赖和故障后果。

<a id="docs"></a>
## 文档与旧规划

日常操作从[八份随包指南](../../README.md#使用-ivoraige)开始。仓库首页提供入口和第一份译稿的操作，Windows 构建、旧包复现与排障归[安装开发说明](../../../installer/README.md)和[发行维护](../0.1.0/installation-maintenance.md)。历史附件的验证只说明相应提交和文件。

- 版本范围归[候选范围](releases.md)，推荐顺序归[改造顺序](rollout.md)，进展与验收归[工作包索引](work-packages.md)，独立事项沿用[稳定 ID](../follow-ups/README.md)。原始审计与阶段证据按日期和提交保留。
- [离线帮助清单](../../../scripts/release-docs.mjs)包括七份 `0.1.0` 指南和能力说明，以及 `0.1.x/host-control-guide.md`。移动它们时同步核对 npm 文件范围、站内锚点及便携归档。工作台图片与共用样式仍是构建输入。
- [MVP 归档](../mvp/README.md)中的实验代码指回原提交。仅留在开发机的产物以路径标识，避免把它们当作可下载的附件。

[指南整理后的构建](https://github.com/KongouAirlines/ivoraige/commit/d22c2592de432e2115ef783f781dfd63b4b9d493)在断网 Windows 沙盒中分别从仅含命令行和 Web 的离线安装版、解压后的便携版启动，在独立项目中从本地 npm 包的 `.bin` 命令启动。三个入口均通过 `help`、`serve`、`host observe` 和 `host exit --wait`。每次读取 8 份随包 HTML，内容与构建结果一致，36 处内部链接及锚点均可到达。未测试公共下载站或 npm 发布。

<a id="tests"></a>
## 测试删改清单

[回归取舍与本地结果](evidence/regression-cost.md)区分已退役的测试和仍受支持的故障。只检查用户可遇到、维护者需要发现的问题。少见的越权、丢失数据、无法退出和回退失败仍有独立价值。

| 范围 | 保留的检出能力 |
| --- | --- |
| 安装和更新 | `release-media`、`release-signing`、`pages-release` 核对签名、载荷和更新站。成品用 [Windows 矩阵](validation/desktop.md#windows-product)验证在线与离线、运行中维护、失败恢复、快捷方式及卸载。旧 ZIP 控制器、预览窗口和对应的无头脚本已退役。写锁、损坏、路径和回退由现行维护程序及安装成品覆盖 |
| 便携和 npm | 共用未变动的归档，各类损坏各选代表样本。干净源码、许可、宿主、离线指南和页面重建对比见 [release-docs](../../../test/release-docs.test.mjs) |
| CLI、Web、托盘和宿主 | 共用解析器的非法参数只验证一次。保留真实进程转发、权限、配对、断连、并发草稿、跨项目隔离和不同入口的实际启动。探针不能替代真实菜单及窗口操作 |
| 清理与外部样本 | 验证实际清理顺序、失败汇总、外部目录隔离、冻结回放与已有结果保护。移除改写测试源码的子进程和重复的 Git 配置组合 |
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
