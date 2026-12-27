<div align="center">

# ivoraige

**供人和 AI 共用、可自由组合的翻译与文件处理基础设施。**

[English](README.md) · **简体中文**

[开始使用](#开始使用) · [当前能力](#当前能力) · [未来方向](#未来方向) · [文档](docs/README.md)

</div>

把一份讲义、一篇论文或一章小说导入 ivoraige。你可以自己写译文，也可以接入翻译服务生成初稿。审校时把人名、地名和术语保存到词库，下一章还能沿用。导出会读取已经保存的内容，无需再向模型发送原文。

![工作台显示一篇中文物候札记和手写英文草稿，左侧目录标出当前段](docs/assets/0.1.0/workbench.jpg)

*早期 0.1.0 开发截图，使用 v1.4 界面。*

## 开始使用

`0.1.0` 正在准备首发。此前的 GitHub 附件已撤下，目前可以[从源码运行](#从源码快速启动)。下表也适用于自行构建或从可信渠道取得的本地测试包。

| 你手上有 | 从哪里开始 |
| --- | --- |
| Windows x64 在线或完整离线 EXE | 双击向导，选择使用者、位置、入口和快捷方式。在线安装需要对应的下载站点。断网请用完整离线包 |
| Windows x64 便携 ZIP | 解压到单独目录，运行 `ivoraige.cmd` 打开浏览器工作台。运行 `ivoraige.cmd help` 查看命令 |
| 本地 npm 包 | [在项目内安装](docs/plan/0.1.0/installation-guide.md#自行构建本地-npm-包)后运行 `./node_modules/.bin/ivoraige web`，PowerShell 使用 `.\node_modules\.bin\ivoraige.cmd web`。全局安装后可用 `ivoraige web` |

安装版默认选择桌面和托盘。你也可以选择浏览器工作台、单独使用托盘，或取消三个选项只保留命令行。只有桌面需要 WebView2，默认的完整离线包带有可选的微软运行时安装程序。如果勾选了「启动 ivoraige」，点击「完成」会先关闭向导，再启动程序。

安装目录中的 `ivoraige.exe` 是图形入口，`ivoraige-cli.exe` 提供命令行和 MCP。修改或修复请在 Windows「已安装的应用」中选「修改」，断网维护或首次安装中断时，重新打开匹配版本的完整安装包并选择原来的安装范围。卸载保留个人数据。便携版也会在程序目录之外保存工作，移动 ZIP 不能代替备份。详见[数据与更新](docs/plan/0.1.0/installation-guide.md#数据与更新)。

### 从源码快速启动

需要 Git、Node.js **26.15.1** 和 npm。Windows x64 另需 MSVC C++ x64 工具和 Windows SDK。文本和 Markdown 可以直接使用，无需安装 Python 或 PDF 引擎。

```sh
npm ci
npm run setup:dsh
npm run build
npm start
```

以上命令在仓库根目录运行。首次启动会打开浏览器。需要终端时用 `node src/cli.mjs help`。工具链兼容范围、隔离测试及打包见[开发指南](docs/plan/0.1.0/development-guide.md)。

## 组合适合自己的流程

1. **选一段文字或一个项目。** 在「文本翻译」中输入短文，或者创建项目，导入 TXT 或 Markdown。导览可以跳过，之后从主页继续。
2. **决定如何翻译。** 你可以手写草稿。在「服务」里配置连接后，也可以先核对公开例句，再发送试译。在线服务会收到提交内容，可能计费。处理敏感文件前请核对地址和设置。
3. **审校并导出。** 打开项目文档，修改译文并保存。需要当前稿就选「导出当前译稿」，如果只要已确认的内容，就从审校工具导出「人工采纳版」。已受理的导出使用固定快照，之后的编辑会留给下一次导出。

[工作台使用](docs/plan/0.1.0/workbench-guide.md) · [服务与设置](docs/plan/0.1.0/settings-guide.md) · [提示词库](docs/plan/0.1.0/prompt-library-guide.md)

### 可选 PDF 与独立来源插件

PDF 引擎按需安装。取得可信的 BabelDOC 插件包后，打开「插件 → BabelDOC → 选择 TAR 插件包」，再点「从本地包安装」。保存工作，完整退出 ivoraige 后重新打开，看到「已就绪」再导入 PDF。目前尚未开放插件下载。

请保留原件和对应的插件包。用原译稿重建 PDF 需要匹配的引擎和来源记录。支持的语言方向、扫描件限制和 MinerU 的配置见下方指南。

MinerU 可在译文 PDF 中保留[独立公式](docs/plan/0.1.0/pdf-guide.md#独立公式)的原图。请按页码提示核对指数。

[PDF 使用指南](docs/plan/0.1.0/pdf-guide.md) · [独立来源插件](docs/plan/0.1.0/installation-guide.md#offline-independent-source-plugins)

## 当前能力

- **同一份工作。** 命令行、Web、桌面和 [MCP](docs/plan/0.1.0/mcp-guide.md) 可以连接同一数据目录。浏览器与 HTTP 客户端需要配对，请勿转发配对链接。退出托盘与停止后台是两个操作，见[后台与入口](docs/plan/0.1.x/host-control-guide.md)。
- **项目与导出。** 支持项目文档、术语、任务恢复和人工修订。可按来源和适配器导出 Markdown、JSON 或 PDF。引擎缺失时，先查看已保存的结果，再决定是否恢复插件。
- **本地数据。** 升级或迁移前先保存草稿、停止使用该库的后台，备份数据库、设置和受管原件。程序回退不会把用户数据恢复到旧版本。

完整支持范围见[能力与限制](docs/plan/0.1.0/capabilities.md)。

## 未来方向

先验证 Windows 的安装、维护、更新、卸载和独立插件使用。在 0.1.x 内逐步整理 Cordis 与 DSH 的模块边界，保留可独立选择的命令行、Web、桌面和托盘。后续格式与软件协作见[实施规划](docs/plan/0.1.x/rollout.md)。

## 了解更多与参与

欢迎在 [Issues](https://github.com/KongouAirlines/ivoraige/issues) 描述想处理的文件、已尝试的步骤和实际结果。请只附原创或允许分享的样例，删去私密内容和凭据。[贡献指南](CONTRIBUTING.md)说明 DCO 签署要求，安全问题请按[安全报告说明](SECURITY.md)提交。

内核采用 **LGPL-3.0-or-later**，[许可清单](LICENSE)列出的业务模块采用 **MIT**。单独分发的可选 BabelDOC Python 插件采用 **AGPL-3.0-only**。详见[第三方致谢](THIRD_PARTY.md)。
