# 桌面生命周期工作包

[执行索引](../work-packages.md) · [领域契约](../desktop.md) · [验证索引](../validation.md)

## D01

HostSession、TaskCapabilities、shutdown/drain、worker lease/idle-stop/final-dispose、受限本机控制。

首个接口设计切片见 [HostControl@1 候选契约](../../../requirements/0.1.x/host-control-contract.md)：统一 bootstrap、数据域登记/离线恢复、单 generation、可重试退出与 owner 管理会话，附机器 schema 和 D01.H01–H12 验收。A1/A2/A3 已有分支实现；三平台原生测试与安装包验证、尚未完成的跨账户验收和后续接线边界见[入口证据及承接说明](../evidence/host-owner-entries.md#integration-handoff)。执行状态统一维护在[工作包索引](../work-packages.md)，不将该切片视为整个 D01 完成。


- 不做：不选桌面框架、不建平行 jobs、不先放宽 Origin。
- 验收：[D01 专项](../validation/desktop.md#d01)。
- 回退：保留现有 launch/browser；新宿主控制入口可禁用，store 锁仍唯一。

## D02

草稿日志、flush 确认、崩溃恢复和并发修订冲突。

- 不做：不把凭据存进日志、不自动覆盖 accepted、不靠 beforeunload 保证。
- 验收：[D02 专项](../validation/desktop.md#d02)。
- 回退：关闭自动销毁，保留现有窗口/人工保存；旧日志可导出恢复。

## D03

首页/欢迎作为首个真实切片，提取 API/session 客户端、共用导航和页面注册，再逐页迁移；分页/必要虚拟化、定向事件失效、不可见订阅停止同步收口。既有编辑修复复用现有 Records/P04，不等待 W01/W02；项目归属接 W02 项目基础，新增工作流工作台才依赖 W03 对应前置。

- 交付：按[渐进路线](../desktop-ui-roadmap.md)拆 client/session、feature controller、页面注册与导航适配；逐页完成整体 UI 重置。
- 不做：不一次性重写全部 UI，不先移除 SSE 另造轮询。
- 验收：[D03 专项](../validation/desktop.md#d03)。
- 回退：按页面回退已有查询逻辑；不回退 P04 的状态来源。

## D04

固定条件记录 host/browser 全进程树资源和故障基线，测量器开销对照。

- 不做：不调用付费模型、不装完整候选框架、不声称预测数据为实测。
- 验收：[D04 专项](../validation/desktop.md#d04)。
- 回退：无产品行为变更；校正测量方法后重测，保留旧原始数据。

## D05

轻托盘和可销毁窗口分别推进；已选 Tauri 3，具体窗口/托盘实现按实测收敛。

按[渐进路线](../desktop-ui-roadmap.md)验证桌面窗口与独立托盘，分别依赖它们实际需要的宿主接口。WebUI 继续独立交付，桌面按已提供的平台和能力递进集成、记录不足；不等待所有平台和页面齐备才开展单项交付。不把开窗作为托盘前置，具体包及进程边界实测。

- 不做：不带文件管理器右键/自启/服务安装/自动升级；不默认预热业务引擎 GPU worker。框架图形 helper 不在此禁令内，其实际成本仍须计入进程树预算。
- 验收：[D05 专项](../validation/desktop.md#d05)。
- 回退：桌面壳独立禁用/卸载，继续 CLI/MCP/browser；保留数据及草稿日志。

第一阶段同步迁移/重绘现有 UI、修复受影响问题与解耦，并以按需组合验收收口；后续继续沿共享 UI 壳补齐新页面/功能。共享 UI 宿主的具体机制仍待研究，不把组合验收视为整条产品路线完成。
