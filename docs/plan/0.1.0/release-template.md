# 0.1.0 发行说明模板

根据[本次成品验收](installation-maintenance.md)填写。发布前替换占位符，删去维护说明，只保留已验证的下载项。

## ivoraige 0.1.0

[源代码](https://github.com/KongouAirlines/ivoraige/tree/v0.1.0) · 提交 `<40 位提交号>` · [安装与使用](installation-guide.md)

Windows x64 用户首次使用推荐完整离线安装包。桌面和托盘默认选中，可改用 Web 或仅保留命令行。只有桌面需要 WebView2。安装程序使用项目的发布签名验证组件，Windows 仍可能显示「未知发布者」。下载后可在 PowerShell 运行 `Get-FileHash .\文件名 -Algorithm SHA256` 与下表比对。

| 文件 | 用途 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| `ivoraige-0.1.0-windows-x64-offline.exe` | 完整离线安装，含可选 WebView2 安装程序 | … | … |
| `ivoraige-0.1.0-windows-x64-online.exe` | 在线下载所选组件，需要可用的下载服务 | … | … |
| `ivoraige-0.1.0-win32-x64.zip` | 解压后运行 `ivoraige.cmd`，提供浏览器工作台和命令行 | … | … |

可导入 TXT、Markdown，人工编辑或配置翻译服务，保存译稿，导出 Markdown 和 JSON。在线模型可能收费，费用由服务提供商决定。PDF 依赖另行提供的兼容插件，本版不附带 BabelDOC、MinerU 或其官方下载。已有可信本地包请参阅 [PDF 指南](pdf-guide.md)。

[许可](../../../LICENSE) · [第三方声明与对应源码](../../../THIRD_PARTY.md)

## 发布前核对（不随说明发布）

- 将以上相对链接换成该提交的公开地址，核对实际附件名、大小、SHA-256 及[能力表](capabilities.md)。本地 npm 候选不代表 npm registry 已发布。
- [Pages 部署](../../../.github/workflows/publish-update-pages.yml)需要从同一 Release 读取在线 EXE、频道 TAR、`build-evidence.json` 和 `build-evidence.sig`。附件就位后再部署。回读成功前请注明在线服务尚未开通，推荐完整离线包。
- 对同一提交、同一批文件按[维护者步骤](installation-maintenance.md#版本源码与随包指南绑定)核对候选和正式标签。记录实际双击、启动、维护、更新、卸载重装及数据保留结果，另验便携包和 npm 包。测试签名、旧预览附件和开发插件包均不对外提供。
