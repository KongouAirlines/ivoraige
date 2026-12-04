# 保留的实践样本

当前可执行示例：

- `node examples/text-records.mjs [输出目录]`：先按根 README 完成构建；示例展示 TXT 持久化、录入译文、接受和同快照 MD／JSON 导出，默认输出到已忽略的 `evaluation/runs/text-records/`，没有模型请求。不想调用模型时优先使用此示例。
- `node examples/translate-text.mjs <config.json> <source.txt> [outputDir] [targetLang] [sourceLang]`：使用显式翻译配置运行文本翻译与导出流程。先将 `examples/translation-config.example.json`（或 `examples/translation-deepseek.json`）复制到已忽略目录（如 `evaluation/private/translation.local.json`），填写实际端点与模型 ID，并按所选模板的 `apiKeyEnv` 提供密钥：通用模板使用 `IVORAIGE_API_KEY`，DeepSeek 模板使用 `DeepSeek_API_TOKEN`（区分大小写）（切勿把真实 API Key 提交到仓库），再运行：

  ```sh
  node examples/translate-text.mjs evaluation/private/translation.local.json examples/scientific-en.txt
  ```

  实际运行时可能调用在线模型并产生费用。

辅助配置与原创样本：

- `pdf-windows.json`：可选 PDF sidecar 配置示例。先按 [PDF 开发参考](../docs/plan/0.1.0/pdf-development.md)准备 Python 组件，再按 [PDF 使用指南](../docs/plan/0.1.0/pdf-guide.md)操作；配置中的相对路径从此 JSON 文件所在目录解析，模型资产使用 BabelDOC 默认缓存。
- `scientific-en.txt`、`scientific-zh.txt`：原创英汉文本样本，可用于工作台导入演示或本地回归测试。

旧 CLI 的模型配置与术语条目示例已移至 `codex/archive-mvp-0.0.0`（归档提交 `27eec14`）；新配置应由接入的 DSH 插件与 v2.0 协议确定。

旧使用说明和命令可查阅[归档的 examples/README.md（`27eec14`）](https://github.com/KongouAirlines/ivoraige/blob/27eec146ad8e35032d6e8a23d144164d50b823fd/examples/README.md)。旧命令与测试报告仅属于归档实现。当前开发入口见 [根 README](../README.md)，进度见 [0.1.0 实施记录](../docs/plan/0.1.0/README.md)。
