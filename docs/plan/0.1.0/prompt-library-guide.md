# 0.1.1 提示词库

提示词库用于逐段机器翻译。可以沿用内置模板，也可以复制一份，为指定模型连接设定译文风格。当前通过命令行管理，支持单次任务、单份文档和整个库三个范围。

## CLI 常用操作与优先级

以下示例用 `ivoraige` 表示[本机命令行入口](../0.1.x/host-control-guide.md)。如果另选了数据库，每条命令都要使用同一个 `--store`。示例采用 Bash 的引号写法。请把大写占位符替换为上一条命令返回的实际标识，传给 `--set` 的 JSON 要作为一个参数。

1. 查看模板和已选模型。记下 `selectedModel.configurationId`。没有已选模型时，先在[服务](settings-guide.md)中设置默认模型。
2. 复制内置模板，再按返回的模板 ID 和版本修改副本。

```sh
ivoraige prompts
ivoraige prompts copy --set '{"name":"我的学术译稿"}'
ivoraige prompts update --set '{"id":"TEMPLATE_ID","expectedVersion":"1","style":"使用简洁的学术表达。"}'
```

3. 将副本绑定到这个连接，检查实际生效的模板。只给一份文档使用时，在两个 JSON 对象里都加入 `"docId":"DOCUMENT_ID"`。

```sh
ivoraige prompts bind --set '{"pluginId":"ivoraige.translationModel","featureId":"translate-unit","configurationId":"CONFIGURATION_ID","templateId":"TEMPLATE_ID"}'
ivoraige prompts resolve --set '{"pluginId":"ivoraige.translationModel","featureId":"translate-unit","configurationId":"CONFIGURATION_ID"}'
```

4. 只想本次使用时，跳过绑定，直接给翻译命令指定 `--prompt`。这会提交翻译任务，可能产生费用。

```sh
ivoraige translate DOCUMENT_ID --target-lang zh-CN --prompt TEMPLATE_ID
```

5. 用 `restore` 解除绑定。文档级绑定需要带上原来的 `docId`，解除后仍可使用全局绑定。

```sh
ivoraige prompts restore --set '{"pluginId":"ivoraige.translationModel","featureId":"translate-unit","configurationId":"CONFIGURATION_ID"}'
```

## 修改和恢复

- 单次指定的模板优先，其次是文档绑定、全局绑定和内置默认。连接标识随模型和连接配置变化。换过端点或模型后，重新运行 `prompts` 和 `prompts resolve` 核对。
- 显式指定的模板丢失或不兼容时，任务会报错。已绑定的模板失效时，可用 `resolve` 查看实际采用的默认模板及回退原因。
- 保存时需提供当前 `expectedVersion`。遇到冲突，重新读取并核对其他编辑后再保存。风格内容会随请求发送给模型，切勿填入密钥或无权分享的信息。
- 暂停后恢复的任务沿用原先确定的提示词。修改风格可能使旧机译不再适用，改名不会改变译文内容。已有人工修订和导出快照不会被改写。
- 模板和文档记录保存在同一数据库。升级前先保存工作、停止后台并完整备份数据目录。
