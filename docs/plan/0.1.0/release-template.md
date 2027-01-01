# 0.1.1 发行说明模板

按[发行构建与验收](installation-maintenance.md)核对这一批文件。以下两条分隔线之间是 GitHub Release 正文。填写提交、字节数和 SHA-256，去掉未提供的下载项。只有在发布源核验通过后才将相应服务写为可用。

---

## ivoraige 0.1.1 · Windows x64

[源码 / Source](https://github.com/KongouAirlines/ivoraige/tree/v0.1.1) · Commit `<40 位提交号>` · [安装指南](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/docs/plan/0.1.0/installation-guide.md) · [Getting started](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/README.md#get-started)

### 开始使用

**首次安装推荐完整离线包，文件名以 `offline.exe` 结尾。** 向导默认选中桌面和托盘，可改用浏览器工作台或仅安装命令行。桌面需要 WebView2，离线包内含可选安装程序。想免安装试用，可解压 ZIP 并运行 `ivoraige.cmd`。

直接导入 TXT 或 Markdown，手写译文或配置翻译服务。在线服务可能计费。导出 Markdown 和 JSON 使用已保存的译稿，无需再次翻译。

**处理 PDF** 时，在「插件」中搜索 MinerU。阅读条款并确认下载，准备完成后完整退出并重开。Basic 适合表格、公式和扫描件，Flash 适合快速预览正文。重新生成译文 PDF 时，请保留原件和匹配的引擎。详见 [PDF 指南](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/docs/plan/0.1.0/pdf-guide.md)。

### Getting started

**For a first install, choose the file ending in `offline.exe`.** Setup selects the desktop and tray by default. You can choose the browser workbench or just the CLI. Only the desktop needs WebView2. The offline installer includes the optional WebView2 setup. To try the portable version, extract the ZIP and run `ivoraige.cmd`.

Import TXT or Markdown and translate by hand or connect a service. Online services may charge for translation. Export saved work to Markdown and JSON without another translation request.

**For PDFs**, open **Plugins**, find MinerU and review the terms before confirming the download. Once preparation finishes, quit ivoraige completely and reopen it. Choose Basic for tables, formulas and scans or Flash for a quick text preview. Keep the original and matching engine to rebuild a translated PDF.

### 下载与校验 / Downloads and checksums

Windows 可能显示「未知发布者」。请核对下载来源，用 PowerShell 对照下表检查 SHA-256。安装器使用项目发布公钥验证组件。

Windows may show **Unknown publisher**. Check the download source and compare the SHA-256 below in PowerShell. Setup uses the project's release key to verify components.

```powershell
Get-FileHash .\ivoraige-0.1.1-windows-x64-offline.exe -Algorithm SHA256
```

| 文件 / File | 用途 / Use | 字节 / Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `ivoraige-0.1.1-windows-x64-offline.exe` | 完整离线安装 / Full offline setup | … | … |
| `ivoraige-0.1.1-windows-x64-online.exe` | 联网下载所选组件 / Download selected components | … | … |
| `ivoraige-0.1.1-win32-x64.zip` | 便携工作台和命令行 / Portable web workbench and CLI | … | … |
| `ivoraige-0.1.1.tgz` | 本地 npm 安装，需 Node.js / Local npm installation, requires Node.js | … | … |
| `ivoraige-mineru-adapter-0.1.0.tar.gz` | 独立 PDF 适配器 / Optional PDF adapter | … | … |

插件页从本次 Release 获取独立编号的适配器。首次准备 MinerU 4.5.8 时，即使使用离线版或本地适配器，也需要联网从 Python.org、PyPI 和 Hugging Face 下载 Python、依赖和模型，合计 615,244,764 字节。本次不提供 BabelDOC 下载。

The plugin page fetches the separately versioned adapter from this release. The first MinerU 4.5.8 setup needs internet access even if you use the offline installer or a local adapter. It downloads Python, dependencies and models from Python.org, PyPI and Hugging Face (615,244,764 bytes in total). This release has no BabelDOC download.

[许可 / License](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/LICENSE) · [第三方声明与对应源码 / Third-party notices and source](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/THIRD_PARTY.md) · [MinerU 声明 / MinerU notices](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/plugins/mineru/NOTICES.md)

---

## 发布时核对

- 用正式候选的实际文件填表。核对同一标签下的安装器、便携包、npm 归档和独立适配器，并将频道与证据文件的摘要一并列入校验清单。不要引用演练批次的摘要。
- [Pages 工作流](../../../.github/workflows/publish-update-pages.yml)读取同一 Release 下的在线 EXE、`ivoraige-0.1.1-windows-x64-channel.tar`、Windows 的 `build-evidence.json` 和 `build-evidence.sig`。在公网回读完成前，在正文开头注明「在线安装和更新尚未开通，请使用离线包 / Online setup and updates are pending. Please use the offline installer.」
- 分别确认插件页能获取附件、下载第三方文件并完成重启激活，以及 npm 仓库的实际发布状态。公开源尚无对应版本时，仅说明本地 TGZ 的使用方式。
