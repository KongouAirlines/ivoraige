# 首次体验实施与验收

[交付顺序](../first-run-delivery.md) · [各入口](../first-run-entries.md) · [工作包](../work-packages.md) · [#139](https://github.com/KongouAirlines/ivoraige/issues/139)

本组实现基于 [#140](https://github.com/KongouAirlines/ivoraige/pull/140)。分支验证和候选产物验收分开记录。

## 01 共享进度

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-01-progress)在 U02 设置和 P04 既有操作目录增加首次使用进度。内核组合缺少设置时，能力列表声明操作不可用。无 Records 时首译状态为未知。没有新增数据库表、凭据、用户内容副本或定时后台任务。API 仍为 2.0，旧入口无需调用新操作。旧宿主没有这两项能力时，客户端继续原流程。

Windows x64、Node 26.13.0、固定 DSH 639ed015。运行 `npm run check:ui` 通过 41 项。在独立用户临时目录运行下列回归，通过 76 项。默认沙箱临时目录的 Windows ACL 核验失败，子进程附加测试需在可核验私有目录的用户环境运行。未修改权限策略。

```sh
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/first-run.test.mjs test/translation-entry-settings.test.mjs test/translation-model.test.mjs test/settings-pages.test.mjs test/direct-translation.test.mjs test/model-settings.test.mjs test/operation-catalog.test.mjs
```

两份配置按目录隔离。换端口重启后保留步骤，旧版本写入返回冲突。两个窗口同时申请时只有一个获得引导权，已过期的窗口不能续用或释放新窗口的占用。只读、跳过、保存服务、数值保留、全文回显和部分失败均不算首译。失败段补译成功后重开可识别成果。窗口操作由后续工作台交付覆盖，本层未启动原生窗口。

首次 CI 在 Linux 和 macOS 发现 MCP 自动列出了窗口操作，参数形状不符合工具约定。将两项操作限于本机入口后，按同一命令运行 `test/first-run.test.mjs test/host-owner-integration.test.mjs test/mcp.test.mjs`，通过 27 项，覆盖真实桥接工具列表和窗口操作隔离。

## 02 Index-Translate

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-02-index-translate)对照[官方说明](https://github.com/bilibili/Index-Translate/blob/6fcf0b8ade49d7e14e996160b6bd61ff99e1bf8a/README.md)和[调用示例](https://github.com/bilibili/Index-Translate/blob/6fcf0b8ade49d7e14e996160b6bd61ff99e1bf8a/inference/llm/call_api.py)核对公开免密入口。未核实保证可用的额度或速率。现有 pi-ai 通用路径不能同时保证免密、指定客户端头和请求体。继续由固定 DSH 保存与解析连接、准备请求，通过 `llm/stream` 在匹配的公共连接上完成单条用户消息、关闭思考、非流式请求。保留翻译内核的原指令和数据边界。设置读接口增加可选字段，写入增加独立操作。普通连接、API 版本、存储格式与冻结导出路径不变。

Windows x64、Node 26.13.0，`npm run check:ui` 通过 41 项。以下命令通过 111 项。

```sh
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/index-translate.test.mjs test/ordinary-tools.test.mjs test/model-settings.test.mjs test/translation-model.test.mjs test/direct-translation.test.mjs test/tasks.test.mjs test/mcp.test.mjs test/host-owner-integration.test.mjs test/operation-catalog.test.mjs
```

预设测试使用禁止外联的 Undici MockAgent。未确认、过期写入、带密钥同名连接、第二次写入失败后重启、切换与移除均有覆盖。保存零调用，单句直接译文一次请求，冻结导出零追加调用。用量缺失返回未知。429、重定向、截断、空回复、解析失败及超限响应均停止，取消不写成果，在途切换返回冲突。未调用真实模型。[跟进记录](../../follow-ups/index-translate-provider.md)保留在线验证条件。
