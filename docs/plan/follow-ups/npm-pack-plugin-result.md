# 安装验证脚本在 npm 12 下读不到独立插件的打包结果

- ID: npm-pack-plugin-result
- 状态: 待评估
- 实施分支／PR: 未安排
- 类型: 缺陷
- 发现依据: 2026-12-12，分支 `codex/0.1.x-unattended-translation`，脚本沿用 [660d864](https://github.com/KongouAirlines/ivoraige/blob/660d864/scripts/smoke-package.mjs#L115-L146)
- 目标分支: main

## 问题与影响

macOS arm64、Node 26.13.0、npm 12.0.2 下运行 `npm run smoke:package`。两次打包都返回成功，独立 MinerU 插件的结果以包名为键，脚本在第 142 行读取 `pluginPack.files` 时抛出 TypeError，未进入安装步骤。到 `plugins/mineru` 运行 `npm pack --json --dry-run` 可观察返回结构。主包已兼容对象与数组，插件仍只读数组下标。使用 npm 11.21.3 完成隔离安装及重装。

## 处理条件与范围

该问题影响打包验证工具，与翻译结果的保存和恢复独立。下次调整发行验证环境或使用 npm 12 运行 CI 时复核，优先复用现有主包结果读取规则。

## 验收条件

npm 11、12 都能核对唯一插件包的文件清单并完成隔离安装及重装。空结果、多包结果和意外文件仍应明确失败。
