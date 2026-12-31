# 0.1.1 发行说明模板

根据[本次成品验收](installation-maintenance.md)填写。发布前替换占位符，删去维护说明，只保留已验证的下载项。

## ivoraige 0.1.1

[源代码](https://github.com/KongouAirlines/ivoraige/tree/v0.1.1) · 提交 `<40 位提交号>` · [安装与使用](installation-guide.md)

Windows x64 用户首次使用推荐完整离线安装包。桌面和托盘默认选中，可改用 Web 或仅保留命令行。只有桌面需要 WebView2。安装程序使用项目的发布签名验证组件，Windows 仍可能显示「未知发布者」。下载后可在 PowerShell 运行 `Get-FileHash .\文件名 -Algorithm SHA256` 与下表比对。

`0.1.1` 沿用已核实的项目发布公钥；应用升级仍须通过正式清单和签名验证。插件由用户按需确认安装，不随主程序自动下载。

| 文件 | 用途 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| `ivoraige-0.1.1-windows-x64-offline.exe` | 完整离线安装，含可选 WebView2 安装程序 | … | … |
| `ivoraige-0.1.1-windows-x64-online.exe` | 在线下载所选组件，需要可用的下载服务 | … | … |
| `ivoraige-0.1.1-win32-x64.zip` | 解压后运行 `ivoraige.cmd`，提供浏览器工作台和命令行 | … | … |
| `ivoraige-0.1.1.tgz` | npm 包，需受支持的 Node.js；从实际发布归档核对 Windows 原生宿主 | … | … |
| `ivoraige-mineru-adapter-0.1.0.tar.gz` | 可选 MinerU 适配器；用户确认后仍需从第三方来源下载运行时和模型 | … | … |

可导入 TXT、Markdown，人工编辑或配置翻译服务，保存译稿，导出 Markdown 和 JSON。在线模型可能收费，费用由服务提供商决定。Windows x64 可在「插件 → MinerU」阅读第三方条款并主动确认下载。适配器从本次 GitHub Release 获取，Python、依赖和模型从 Python.org、PyPI、Hugging Face 的固定来源下载，第三方文件合计 615,244,764 字节。主程序不内置这些文件。使用本地适配器包仍需下载运行时。安装后完整退出并重开，可用 MinerU 4.5.8 在本机导入 PDF，默认用 Basic 识别表格和公式，也可选 Flash 快速解析。保存译稿后，用同一插件重建导出 PDF、Markdown 和 JSON。BabelDOC 暂无官方插件下载，已有可信本地包仍可使用。详见 [PDF 指南](pdf-guide.md)和[MinerU 第三方声明](../../../plugins/mineru/NOTICES.md)。

[许可](../../../LICENSE) · [第三方声明与对应源码](../../../THIRD_PARTY.md)

## 发布前核对（不随说明发布）

- 将以上相对链接换成该提交的公开地址，核对实际附件名、大小、SHA-256 及[能力表](capabilities.md)。本地 npm 候选不代表 npm registry 已发布。
- 核对同一正式 Release 确实含 MinerU 适配器，用户确认、第三方直连下载、重启、PDF 导入与同引擎重建均有对应成品验收；正式公开前不得将模板表述为已发布事实。
- [Pages 部署](../../../.github/workflows/publish-update-pages.yml)需要从同一 Release 读取在线 EXE、频道 TAR、`build-evidence.json` 和 `build-evidence.sig`。附件就位后再部署。回读成功前请注明在线服务尚未开通，推荐完整离线包。
- 对同一提交、同一批文件按[维护者步骤](installation-maintenance.md#版本源码与随包指南绑定)核对候选和正式标签。记录实际双击、启动、维护、更新、卸载重装及数据保留结果，另验便携包和 npm 包。测试签名、旧预览附件和开发插件包均不对外提供。
