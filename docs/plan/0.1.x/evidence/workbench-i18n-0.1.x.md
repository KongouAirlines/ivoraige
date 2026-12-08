# U02 · 工作台界面语言、字体与 OpenAI 模型目录

2026-12-08，基于 [#113](https://github.com/KongouAirlines/ivoraige/pull/113) 的 `b0cdb33`。本次覆盖 U02 通用设置、模型配置，以及 U01 文本翻译和独立文档库。对应的[界面语言契约](../../../requirements/0.1.x/ui.md#跨页交互与界面语言)与[排版规范](../../../requirements/0.1.x/ui-style.md#排版与阅读布局)仍沿用 0.1.x。

## 界面语言与字体

打开 **设置 → 通用 → 界面语言**，可跟随系统或选择简体中文、英语。宿主通过 `GET/PATCH /api/settings/locale` 读写 DSH 的 `locale.preference`。主窗口与独立设置窗口共享显式选择，各窗口在跟随系统时按各自的浏览器语言匹配。未提供当前语言标题的插件继续显示其回退标题。

[双窗口测试](../../../../test/workbench-locale.test.mjs)使用两个 jsdom 窗口、真实的进程内宿主和 SQLite。切换或重开后读回相同的宿主偏好，已打开的编辑框、未保存的文字、原文和目标语言、已有任务都保留。独立文档库仍通过 `#/workbench/:id` 打开文档。测试还覆盖不支持的持久语言与保存失败后重试。

在 macOS 27.2.1 arm64 上，用当前 React 构建、相同的文档夹具和系统 WebKit AppKit WebView，测量普通翻译、逐段审校和通用设置。两种界面语言 × 两种主题 × 390 / 1180 CSS px 共 24 组，均成功加载随包字体，整页无水平溢出。

| 用途 | 测量结果 |
| --- | --- |
| 文档标题 | 1180 px 窗宽为 35.4 px，390 px 窗宽为 32 px |
| 普通翻译和当前审校段 | 21 px，行高 34.23 px。英文使用 Georgia，中文使用宋体 |
| 相邻段落与目录 | 相邻正文 18 px，目录段名 17 px，段号 13 px IBM Plex Mono |
| 界面控件 | 导航 15 px，字体栈为 Inter、苹方及平台回退字体 |

[macOS 中文逐段审校截图](../../../assets/0.1.x/ui/typography/segment-review-0.1.x.jpg)。截图使用合成双语文本。原生 Tauri WKWebView、VoiceOver，以及逐段审校和插件配置页剩余的界面文案仍待单独验收。

## OpenAI 模型目录

OpenAI 预设增加 GPT-6.2 Sol、GPT-6.2 Astra、GPT-6.1 Sol 和 GPT-6.1 Terra。新建预设建议 GPT-6.2 Sol。工作台设置、预览模型筛选及正式翻译的 DSH 适配器读取同一份 pi-ai 目录，模型身份、连接、凭据引用与设置 revision 沿用原协议。

构建时将[上游 OpenAI 目录](https://github.com/earendil-works/pi/blob/e6282244219b72d79cc7ece74463a68d982d868c/packages/ai/catalog/providers/openai.ts)及[家族参数](https://github.com/earendil-works/pi/blob/e6282244219b72d79cc7ece74463a68d982d868c/packages/ai/catalog/families/openai.ts)中的四项补入固定的 pi-ai 0.87.1。上游短上下文默认窗口为 272,000 token，最大输出为 128,000 token。GPT-6.2 支持显式配置 1,050,000 token 窗口。模型的输出容量与每个请求的输出上限分开保存。[OpenAI 官方规格](https://developers.openai.com/api/docs/models/gpt-6.2-sol)

[模型设置界面测试](../../../../test/settings-ui.test.mjs)从实际预设选择 GPT-6.2 Astra，核对容量和推理选项。[宿主与传输测试](../../../../test/model-presets.test.mjs)通过真实 DSH 适配器解析四个模型，保留旧 OpenAI 默认模型与显式容量，并只为选中的模型扩展窗口。对 Sol 使用 `medium`、Astra 使用 `max`，在进程内截获 SDK 发往 `/v1/responses` 的请求，核对模型 ID、推理强度与请求的输出上限，再返回合成的 SSE 响应。账号可用性与真实模型输出尚未实测。

## 构建与回归

Node 26.13.0，DSH `639ed015397290b3745d163aafe02ffee4aa3f84`。构建成功。npm 打包清单包含 DSH、WebUI 产物、两个 WOFF2 字体及其许可。六项专项验收通过，覆盖界面语言、字体、模型选择、既有参数与请求传输。

| 同机 `npm test` | 总数 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| #113 原提交 `b0cdb33` | 932 | 798 | 97 | 37 |
| 本次变更 | 937 | 803 | 97 | 37 |

两次运行的失败用例名称与出现次数相同。日志包含无法监听回环端口或 Unix 套接字的 `EPERM` 和 Node 异步上下文断言。
