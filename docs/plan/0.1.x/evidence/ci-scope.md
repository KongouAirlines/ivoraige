# 0.1.0 CI 的平台选择与历史回放

[实施顺序](../rollout.md) · [分流与全量运行](../maintenance-review.md#ci) · [工作流](../../../../.github/workflows/kernel-smoke.yml)

## 选择依据

在 [#171 的内核检查](https://github.com/KongouAirlines/ivoraige/actions/runs/52076361089)中，Linux、Windows、macOS 的单项作业分别用时 179、725、318 秒。[独立桌面作业](https://github.com/KongouAirlines/ivoraige/actions/runs/52076361044)又用时 286 秒，重复安装 npm 依赖、准备 DSH 和构建页面。Windows 回归已有独立托盘可执行文件。现在同一运行器只准备一次，按风险分开验证安装启动器、托盘、桌面和 macOS 退出。第二个源目录中的构建仍用于核对实际路径对宿主和托盘二进制的影响。

按每个提交相对第一父提交的差异回放 `git log --first-parent -100 f7d6d65`。每条差异按一个可审阅 PR 计算，使用 [f7d6d65 的工作流](https://github.com/KongouAirlines/ivoraige/tree/f7d6d65935616e595fb2111355b31905da4d18ec/.github/workflows)作为共同基线。读取 Git 的原始路径、状态和文件模式，改名按删除与新增两侧计算。用旧路径规则与[当前分类器](../../../../scripts/ci-scope.mjs)分别选择作业。

| 检查 | 原规则 | 本次选择 |
| --- | ---: | ---: |
| 三平台都构建的变更 | 100 | 51 |
| Linux / Windows / macOS 的构建次数 | 100 / 100 / 100 | 90 / 88 / 52 |
| 含独立原生作业和分流作业的总作业数 | 424 | 330 |
| Windows 桌面窗口 | 81 | 59 |
| Python 夹具组 | 300 | 133 |
| npm 隔离安装与重装 | 300 | 152 |

2 次只检查规划，17 次构建一个平台，30 次构建两个平台。Windows 安装及维护检查独立选择了 52 次。macOS 原生退出从 18 次增至 33 次，包括工作流、共同依赖和无法可靠识别的输入。托盘专项随 Windows 回归按需执行。常规 PR 不上传预览程序。

## 覆盖边界

- 纯规划 `dc7218d` 对应 [#140](https://github.com/KongouAirlines/ivoraige/pull/140)，只需检查文档。Windows 维护 `88bacac` 验证安装入口，跳过 Tauri 窗口。涉及不同系统的插件目录身份 `f7d6d65` 仍跑三平台。影响原生窗口的启动页、会话和入口构建保留 Windows 真窗口检查。
- Windows 本地使用 Node 26.15.1。真实 Git 夹具覆盖 PR 合并树、主干推送、错误提交回退和断链失败。分类测试覆盖混合改动、跨目录改名、删除、依赖和不可判定差异。工作流通过 actionlint 1.7.12。回放仅比较选择结果，作业数量不等于运行分钟或账单。合并 Windows 工序会让同时涉及多项原生检查的任务串行执行。
- Python 3.13 两条发现命令分别运行 47 项和 44 项，跳过 5 项和 1 项。安装入口及维护的 Rust 测试 32 项通过，需真实归档的一项默认忽略。另用发布模式构建的两个 Windows 入口核对图形分派、管道、退出状态及跨版本 MCP 命令。
- 单独修改 `src/host-client.mjs` 会影响 macOS 退出。AppKit 通过 `desktop-stop.mjs` 和 `host-shell.mjs` 调用 `exitAndObserve`。回放中涉及该文件的 5 次提交都因其他改动选中了退出检查，所以上表数字不变。单文件用例单独覆盖这条依赖。

## 必需检查与合并队列

2026-12-27 核对 `main` 的[生效规则集](https://github.com/KongouAirlines/ivoraige/rules/24368022)和分支保护，未配置必需检查或合并队列。现有规则无需迁移。差异无法确认时分类器选择全量，分类作业本身报错会使工作流失败。

若以后要求 CI 通过才能合并，先在矩阵外增加固定名称的汇总检查，再将该名称设为必需。汇总检查应在上游失败后仍执行，拒绝分类失败和选中作业的失败、取消或意外跳过。启用前分别验证纯规划只检查文档、Linux 单平台提交只等待 Linux、`merge_group` 跳过分类并跑完三平台，以及分类报错时汇总失败。
