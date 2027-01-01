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

`0.1.1` 是计划首次公开发布的 Windows x64 版本。请在 [GitHub Releases](https://github.com/KongouAirlines/ivoraige/releases) 查看发行文件。若附件尚未上架，可以先[从源码运行](#从源码快速启动)。`0.1.0` 仅用于验证升级，未公开发布。

| 你手上有 | 从哪里开始 |
| --- | --- |
| `ivoraige-0.1.1-windows-x64-offline.exe`（推荐） | 双击后选择使用者、目录、功能和快捷方式。内含可选的微软 WebView2 安装程序 |
| `ivoraige-0.1.1-windows-x64-online.exe` | 安装时下载所选组件。下载服务不可用时，请改用完整离线 EXE |
| `ivoraige-0.1.1-win32-x64.zip` | 无需安装。解压到单独目录，运行 `ivoraige.cmd` 打开浏览器工作台。运行 `ivoraige.cmd help` 查看命令 |

Windows 可能提示「未知发布者」。运行前请确认安装程序的来源，并将文件的 SHA-256 与发行说明中的摘要比对。

安装版默认选择桌面和托盘。你也可以选择浏览器工作台、单独使用托盘，或取消三个选项只保留命令行。只有桌面需要 WebView2。如果勾选了「启动 ivoraige」，点击「完成」会先关闭向导，再启动程序。

桌面使用 WebView2，默认启用 Microsoft Defender SmartScreen。启用时，SmartScreen 会收集用户信息并发送给微软。详见[微软隐私声明](https://aka.ms/privacy)和 [Edge 隐私白皮书中的 SmartScreen 说明](https://learn.microsoft.com/en-us/microsoft-edge/privacy-whitepaper#smartscreen)。

安装目录中的 `ivoraige.exe` 是图形入口，`ivoraige-cli.exe` 提供命令行和 MCP。修改或修复请在 Windows「已安装的应用」中选「修改」，断网维护或首次安装中断时，重新打开匹配版本的完整安装包并选择原来的安装范围。卸载保留个人数据。便携版也会在程序目录之外保存工作，移动 ZIP 不能代替备份。详见[数据与更新](docs/plan/0.1.0/installation-guide.md#数据与更新)。

### 从源码快速启动

需要 Git、Node.js **26.15.1** 和 npm。Windows x64 另需 MSVC C++ x64 工具和 Windows SDK。文本和 Markdown 可以直接使用，无需安装 Python 或 PDF 引擎。

```sh
npm ci
npm run setup:dsh
npm run build
npm start
```

以上命令在仓库根目录运行。最后一条命令会打开浏览器。需要终端时用 `node src/cli.mjs help`。自行构建本地 npm 包见[安装指南](docs/plan/0.1.0/installation-guide.md#自行构建本地-npm-包)。工具链兼容范围、隔离测试及打包见[开发指南](docs/plan/0.1.0/development-guide.md)。

## 组合适合自己的流程

1. **选一段文字或一个项目。** 在「文本翻译」中输入短文，或者创建项目，导入 TXT 或 Markdown。导览可以跳过，之后从主页继续。
2. **决定如何翻译。** 你可以手写草稿，也可以在「服务」里选用模型。内置的哔哩哔哩 Index-Translate 预设直接接收流式译文，无需密钥或本地转发。发送试译前请核对公开例句。在线服务会收到提交内容，可能计费。处理敏感文件前请核对地址和设置。
3. **审校并导出。** 打开项目文档，修改译文并保存。需要当前稿就选「导出当前译稿」，如果只要已确认的内容，就从审校工具导出「人工采纳版」。已受理的导出使用固定快照，之后的编辑会留给下一次导出。

[工作台使用](docs/plan/0.1.0/workbench-guide.md) · [服务与设置](docs/plan/0.1.0/settings-guide.md) · [提示词库](docs/plan/0.1.0/prompt-library-guide.md)

### 可选 PDF 与独立来源插件

**TXT 和 Markdown 可以直接使用。** Windows x64 用户处理 PDF 时可另装 MinerU。完整离线 EXE 能断网安装主程序，首次准备 MinerU 仍需要联网。

1. 在「插件」中搜索 **MinerU**，也可以按分类和安装状态筛选。先阅读使用条款并查看下载量，再确认安装。
2. 适配器来自项目 GitHub Release。Python、依赖和模型分别从 Python.org、PyPI、Hugging Face 下载，合计 615,244,764 字节。若提示缺少运行库，请安装或修复微软的 [Visual C++ 运行库 (x64)](https://aka.ms/vc14/vc_redist.x64.exe) 后重试。Windows 可能要求管理员确认。
3. 保存工作，完整退出 ivoraige 并重新打开。插件显示「已就绪」后再导入 PDF。表格、公式和扫描页建议用 MinerU 4.5.8 默认的 **Basic**，快速查看正文可选 **Flash**。两种方式共用一套本地模型。

更新受管插件时，在「插件 → MinerU」点「更新插件」。如果旧译稿需要原配引擎，且上一版仍在本机，点「切换到上一版」即可离线恢复。两种操作都需要重启程序。移除插件或切换到第三个版本前，请另行备份。

适配器独立编号，`v0.1.1` 计划提供的附件是 `ivoraige-mineru-adapter-0.1.0.tar.gz`。使用可信的本地适配器，首次准备时仍需下载运行时。首发不提供 BabelDOC 官方下载，已有可信本地包的用户仍可安装。

[PDF 使用指南](docs/plan/0.1.0/pdf-guide.md) · [独立来源插件](docs/plan/0.1.0/installation-guide.md#offline-independent-source-plugins)

## 当前能力

- **同一份工作。** 命令行、Web、桌面和 [MCP](docs/plan/0.1.0/mcp-guide.md) 可以连接同一数据目录。浏览器与 HTTP 客户端需要配对，请勿转发配对链接。退出托盘与停止后台是两个操作，见[后台与入口](docs/plan/0.1.x/host-control-guide.md)。
- **项目与导出。** 支持项目文档、术语、任务恢复和人工修订。可将当前译稿或人工采纳版导出为 Markdown 和 JSON。PDF 引擎缺失时仍可查看已有的导出文件。
- **本地数据。** 升级或迁移前先保存草稿、停止使用该库的后台，备份数据库、设置和受管原件。程序回退不会把用户数据恢复到旧版本。

完整支持范围见[能力与限制](docs/plan/0.1.0/capabilities.md)。

## 未来方向

首发集中在 Windows 主程序的安装、使用和维护，Windows x64 可按需安装 MinerU。BabelDOC 分发和其他平台后续推进。在 0.1.x 内逐步整理 Cordis 与 DSH 的模块边界，保留可独立选择的命令行、Web、桌面和托盘。后续格式与软件协作见[实施规划](docs/plan/0.1.x/rollout.md)。

## 了解更多与参与

欢迎在 [Issues](https://github.com/KongouAirlines/ivoraige/issues) 描述想处理的文件、已尝试的步骤和实际结果。请只附原创或允许分享的样例，删去私密内容和凭据。[贡献指南](CONTRIBUTING.md)说明 DCO 签署要求，安全问题请按[安全报告说明](SECURITY.md)提交。

内核采用 **LGPL-3.0-or-later**，[许可清单](LICENSE)列出的业务模块采用 **MIT**。可选的 BabelDOC Python 插件源码采用 **AGPL-3.0-only**。详见[第三方致谢](THIRD_PARTY.md)。
