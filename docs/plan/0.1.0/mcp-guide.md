# 0.1.0 MCP 使用指南

MCP 可以让本机 AI 客户端读取文档、提交译文和获取导出文件。**只连接可信客户端。** 它可能读取你的文档、修改设置、写入文件或发起计费请求。先确认客户端会把内容发送到哪里。

## 连接方式

### 用 stdio 连接本机客户端

Windows 安装版自带 MCP，无需选装桌面或托盘。首次连接建议直接复制配置。

1. 打开工作台，进入「设置 → 接口 → 连接 AI 客户端」。只使用托盘时，打开「基础设置」中的客户端配置。
2. 点击「复制客户端配置」，按客户端要求粘贴到其 MCP 设置。复制不会改写客户端文件，也不会启动后台。
3. 保持工作台的后台运行。只用托盘时可点「启动后台」。只用命令行时先运行 `ivoraige serve`，保持终端打开。
4. 在客户端连接，列出工具并调用 `ivoraige_capabilities`。连接失败时先对照配置，确认使用同一个数据库和同一个 Windows 账户。

如果需要手填，下例使用 Windows 安装根目录下的稳定命令和自选数据库。请换成实际绝对路径。复制出的配置还会包含 `--registry-root` 和对应的登记目录，需一起保留。

```json
{
  "mcpServers": {
    "ivoraige": {
      "command": "C:/Apps/ivoraige/ivoraige-cli.exe",
      "args": ["mcp", "--stdio", "--store", "C:/data/ivoraige/store.sqlite"]
    }
  }
}
```

- 使用上例时，先运行 `ivoraige serve --store "C:/data/ivoraige/store.sqlite"`。不同版本的 Windows 程序在同一根目录升级时，客户端命令路径保持不变。
- 便携 ZIP 使用包内 `runtime/node.exe` 的绝对路径作为 `command`，在 `args` 最前面加上 `app/src/cli.mjs` 的绝对路径。源码和本地 npm 包同样使用实际 Node 和 CLI 脚本的绝对路径。移动程序或更换数据目录后，请重新复制。
- `mcp --stdio` 只连接已运行的常驻后台。客户端关闭时桥接断开，后台及已受理的任务继续运行。请勿把临时配对链接、会话凭据或 API Key 写入客户端启动参数。

### 连接已配对的工作台会话

HTTP MCP 适用于能使用已配对本机会话的客户端。它默认关闭。打开「设置 → 接口」中的「MCP HTTP 接口」，或在托盘选择「开启 HTTP MCP」，再从设置复制当前地址。仅知道地址无法获得权限。

从命令行启动新后台时，可运行 `ivoraige serve --store "C:/data/ivoraige/store.sqlite" --mcp-enabled`。同时给出 `--no-mcp` 时保持关闭。开关只对本次后台生效，关闭 HTTP MCP 不影响工作台、stdio 或其他任务。普通独立客户端请使用 stdio。配对和安全退出见[后台指南](../0.1.x/host-control-guide.md)。

## 用客户端处理一份文档

1. **查看能力。** 用 `ivoraige_plugins_list` 查询插件是否安装、启用和就绪。后台重启后重新连接并获取工具列表。用 `ivoraige_settings_get` 查看默认服务，读取不会发送试译。
2. **导入。** 调用 `ivoraige_import`，指定原文语言 `language`，并在 `path` 和 `contentBase64` 中选一个。路径指后台所在电脑上的文件。文本按 UTF-8 编码后转 Base64，PDF 用原始文件字节并指定 `format` 为 `pdf`。同时启用了多个来源时用 `adapterId` 指定解析器。
3. **查看进度。** 返回任务 ID 时，用 `ivoraige_task_status` 查询，可用 `waitSeconds` 等待最多 60 秒。断线或停止等待不会撤销已提交的任务。先查原任务，再决定是否重试。
4. **翻译。** 使用内置服务时调用 `ivoraige_translate`。用 `mode` 为 `careful` 且 `fillMissing` 为 `true` 可填补空白并保留已有译文。部分不合格答复会多请求一次，可能计费。客户端自己提供译文时，可直接写入修订，无需配置默认翻译服务。
5. **修改。** 用 `ivoraige_units_list` 查询文档与目标语言，`view` 设为 `current` 可核对当前译稿。用 `ivoraige_unit_update` 提交译文和最新 `baseRevisionId`，无修订时传 `null`。接受或撤销接受时提供 `expectedAcceptedRevisionId`。遇到 `CONFLICT` 先重读，再决定如何保留双方修改。
6. **导出。** 调用 `ivoraige_export` 并提供文档、目标语言和 `outputs`。`contentMode` 设为 `current-translation` 可导出当前保存的译稿，省略时默认读取已接受的修订。导出使用冻结快照，不调用翻译模型。`outputs[].out` 指后台机器上的路径。也可通过 `ivoraige_artifacts_list` 找到产物，再读取 `ivoraige://artifacts/{artifactId}` 获取已有文件。

## 授权与恢复

- MCP 对插件管理只提供查询。已有插件任务号时，可用 `ivoraige_component_task` 查看进度。请在[插件页或命令行](pdf-guide.md)安装、启停、移除或取消插件任务。
- 只在用户明确同意后切换默认服务、保存凭据或删除文件。选择公共服务时，根据 `ivoraige_settings_get` 返回的预设和版本调用 `ivoraige_settings_select_preset`，随后回读。使用 [Index-Translate](settings-guide.md#index-translate) 前请确认内容可以发送给该服务。
- 文档任务可用 `ivoraige_task_cancel` 取消。翻译或导出可用 `ivoraige_task_pause` 暂停、`ivoraige_task_resume` 恢复。恢复翻译可能继续计费。放弃失败任务 `ivoraige_task_abandon` 会释放重试占用，请先确认无需重试。
- `ivoraige_artifact_delete` 默认保留文件，只移除记录。明确要删除受管导出文件时才传 `fileAction` 为 `delete-owned`。外部路径只支持保留文件。删除失败可用 `ivoraige_artifact_cleanup_list` 查看待清理项目，排除故障后再对原产物重试。
- 工具返回 `isError` 时，先检查 `structuredContent.error`。向他人求助时仅提供工具名、错误码和已隐去私人信息的描述。不要粘贴原文、完整参数、文件路径或会话内容。
