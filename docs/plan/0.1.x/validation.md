<a id="01x-验证矩阵"></a>

# 0.1.x 验证索引

按工作包选择验证 ID 与领域案例。实施证据记录提交、环境、输入版本、命令、结果、未测项和恢复动作，链接写回[工作包执行索引](work-packages.md)。

| ID | 领域案例 |
| --- | --- |
| <a id="v01"></a>V01 | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="v02"></a>V02 | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="v03"></a>V03 | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="v04"></a>V04 | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="v04a"></a>V04a | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="v05"></a>V05 | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="v06"></a>V06 | [基础契约与正确性](validation/foundation.md#基础验证链) |
| <a id="w-v01"></a>W-V01 | [可组合工作流](validation/workflows.md#工作流与内容工作台) |
| <a id="w-v02"></a>W-V02 | [可组合工作流](validation/workflows.md#工作流与内容工作台) |
| <a id="w-v02-admission-text"></a>W-V02.admission-text | [单文本受理与固定 DSH 跨重启门禁](validation/workflows.md#w-v02-admission-text)；子项通过不代表整个 W-V02 通过 |
| <a id="w-v03"></a>W-V03 | [可组合工作流](validation/workflows.md#工作流与内容工作台) |
| <a id="w-v04"></a>W-V04 | [可组合工作流](validation/workflows.md#工作流与内容工作台) |
| <a id="u-v01"></a>U-V01 | [普通翻译与管理 UI](validation/ui.md#u-v01-普通翻译) |
| <a id="u-v02"></a>U-V02 | [普通翻译与管理 UI](validation/ui.md#u-v02-导航管理与设置) |
| <a id="u-v02-preview-settings"></a>U-V02.preview-settings | [独立预览设置](validation/ui.md#u-v02-preview-settings)；U01 预览配置前置，子项通过不代表整个 U-V02 通过 |
| <a id="u-v03"></a>U-V03 | [普通翻译与管理 UI](validation/ui.md#u-v03-资源数据与预检) |
| <a id="f-v01"></a>F-V01 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |
| <a id="f-v02"></a>F-V02 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |
| <a id="f-v03"></a>F-V03 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |
| <a id="f-v04"></a>F-V04 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |
| <a id="i-v01"></a>I-V01 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |
| <a id="i-v02"></a>I-V02 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |
| <a id="i-v03"></a>I-V03 | [格式与软件协作](validation/formats-integrations.md#格式与软件协作) |

I-V01/I-V02 的[外部方案、OpenAI 与 KT 矩阵](validation/external-api.md)细化跨入口一致性、术语和真实客户端验收，不新增顶层验证编号。

Q01–Q04、P08–P10 与 D01–D05 的专项条件由[工作包详情](work-packages.md#每包验收与回退)直达；桌面场景 B0/B1 等原 ID 仍见[测量方案](desktop.md#可执行的低成本性能验证方案)。

## 基础验证链

见[领域验证](validation/foundation.md#基础验证链)。

## V03 状态同步竞态

见[领域验证](validation/foundation.md#v03-状态同步竞态)。

## 工作流与内容工作台

见[领域验证](validation/workflows.md#工作流与内容工作台)。

## 格式与软件协作

见[领域验证](validation/formats-integrations.md#格式与软件协作)。

## 独立普通翻译与管理 UI

见[领域验证](validation/ui.md#独立普通翻译与管理-ui)。

## U-V01 普通翻译

见[领域验证](validation/ui.md#u-v01-普通翻译)。

## U-V02 导航管理与设置

见[领域验证](validation/ui.md#u-v02-导航管理与设置)。

## U-V03 资源数据与预检

见[领域验证](validation/ui.md#u-v03-资源数据与预检)。

## 运行时与组件变更门禁

见[领域验证](validation/foundation.md#运行时与组件变更门禁)。

## 数据、PDF 与分发

见[领域验证](validation/pdf.md#数据pdf-与分发)。

## 桌面验证

[桌面验证](validation/desktop.md#桌面验证)包含 [D05 Windows 成品矩阵](validation/desktop.md#windows-product)。成品验收从最终下载文件进入；无头成功、模拟目录或独立开发窗口仅证明各自覆盖的部分。

## 跨领域检查

[术语与复用](validation/cross-cutting.md#术语与复用)、[解析/译文/重建质量](validation/cross-cutting.md#质量分层与译文评审)、[安全与诊断](validation/cross-cutting.md#安全与诊断)、[跨页交互与语言](validation/cross-cutting.md#跨页交互与语言)随所交付切片执行；承接及重评条件见[领域地图](domains.md)。

## 本规划文档检查

检查相对链接/锚点、工作包与验证 ID、依赖和来源映射、历史报告正文保真，以及 `git diff --check`。新贡献者、P03 和 U01 的阅读场景见[入口](README.md#阅读场景)。涉及删除、归并或 CI 分流时，按[专项审计](maintenance-review.md)保留引用关系、替代验证及失败回退证据。
