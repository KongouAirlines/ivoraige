# Windows x64 独立插件交付与恢复

[P05 和 P08](../work-packages.md#状态与证据) · [安装指南](../../0.1.0/installation-guide.md#离线独立来源插件) · [引擎与模型](windows-pdf-component.md#实物身份)

2026-12-27，在断网 Windows Sandbox 中用两个安装版测试普通用户入口。未指定在线来源的构建取自 [33f9f44](https://github.com/KongouAirlines/ivoraige/tree/33f9f4470521ea04d1519a25e448a0009136f2f7)，带插件清单的构建取自 [cf54a08](https://github.com/KongouAirlines/ivoraige/tree/cf54a085108cbde28b546510b94cc308d1343dfa)。[此前的命令行组件验证](https://github.com/KongouAirlines/ivoraige/blob/f7d6d65935616e595fb2111355b31905da4d18ec/docs/plan/0.1.x/evidence/windows-plugin-delivery.md)记录了插件配置与文档库分离，交付接口由脚本直接调用。这里改用产品界面和安装目录下的 `ivoraige-cli.exe`。

## 复测所需的文件

| 测试文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| 离线 EXE，未声明来源 | 365775641 | `a62eaba50ce6d5fdb70f3587eb7759c13574b7301921e4153300387e5c580bda` |
| 离线 EXE，已声明来源 | 365777208 | `649ff651b37a143f505bbcf9143e2ca9a0ae442719609a34653353a0f7d66de0` |
| `ivoraige-babeldoc-adapter-0.1.1.tar.gz` | 15706 | `872698d8e90ef05b35e58909bd8b2b5ef90e12efb78ba741d0f33cc2bd977d02` |
| `components-manifest.json` | 800 | `a9b47e5502d3673c5de834602790e4c4088c18d4fe795f0864d81bddbfc4295d` |
| `ivoraige-babeldoc-0.1.1-win32-x64.tar` | 451947520 | `7872126e0dfc3dcdb7b3c115df4bc0c813035247a1dc21c30b7b0f6fc1dc269b` |

安装包使用[本机回环地址和一次性测试签名](../../../../installer/README.md#preparing-a-production-release-candidate)。这里从同一工作树的预构建目录调用 `buildWindowsRelease`，使用 `production: false`。按下面的命令从头复测会换一对密钥，安装文件摘要也会改变。插件来源清单 `$engineManifest` 旁需放置[既有记录](windows-pdf-component.md#实物身份)中的 0.7.1+ivoraige.3 引擎和模型归档。`$pluginOutput` 必须是新目录。只有两个归档的旧清单不能独立交付 Cordis 适配器。

~~~powershell
node scripts/build-release.mjs --compiler $iscc --webview2 $webView2 --test-port 19876
node scripts/build-plugin-delivery.mjs --manifest $engineManifest --output $pluginOutput
~~~

[打包脚本](../../../../scripts/build-plugin-delivery.mjs)核对输入并把引擎、模型、适配器和新清单合成单个 TAR。应用中不预装该适配器。请只导入可信来源提供的插件，清单摘要能判断文件是否和清单一致，无法证明发布者身份。插件和引擎会以当前用户的权限运行。

第二份构建在 `build-distribution.mjs` 额外传入 `--plugin-manifest`，指向上表中的清单。通过 `build-release.mjs` 完整构建时也可传同一参数。两个 EXE 均名为 `ivoraige-0.1.0-windows-x64-offline.exe`，放入不同目录。

## 断网复测

### 桌面与托盘

使用第一份 EXE 为当前用户静默安装 `base,desktop,tray`，勾选桌面和开始菜单快捷方式。客体中无全局 Node、pnpm 或 Python，安装目录包含私有工具，应用目录中没有预装适配器。按桌面快捷方式的目标、参数和工作目录启动，设置测试专用的数据目录。界面自动化只操作客体内的中文窗口、文件选择器和真实托盘菜单。

1. 跳过首次设置，在「插件 → BabelDOC」选择四字节的坏 TAR。点击「从本地包安装」，收到选择完整兼容包的提示。CLI 显示未安装，也没有等待重启的任务。
2. 在同一页选择「重选文件」，换成表中的 TAR，点击安装。对照 `plugins list` 和桌面，两端都显示等待重启。托盘完整退出并重新打开后，两端显示就绪。页面显示引擎 0.7.1+ivoraige.3 和适配器 0.1.1。
3. 在「项目」新建项目，从文件对话框导入单页 PDF。打开文档读到原文 `The sample remained stable.`。手动录入“样本保持稳定。”并保存。选择 PDF 导出当前译稿。首次自动操作未创建导出任务，直接点击可见按钮后任务成功。点击「下载 PDF」取得 161444 字节的文件，用 `pdftotext -enc UTF-8 -layout` 提取的正文与录入的译文相同。
4. 依次停用、启用、确认移除，每次均经托盘完整退出并重开。页面和 CLI 的状态依次为已安装但未启用、已就绪、未安装。最后执行 `documents` 仍查到同一文档。

### 仅 Web

使用第二份 EXE 在另一个全新客体安装 `base,web`。通过快捷方式目标打开 Edge，跳过首次设置。没有启动桌面或托盘。页面提供「下载并安装」与「选择 TAR 插件包」，CLI 也列出两种来源。用文件名输入框选中同一 TAR，确认大小后点击「从本地包安装」。

显示等待重启后，展开「Windows 上没有托盘，也没有启动终端？」。关闭标签后，CLI 仍能读到待应用的安装。从安装目录执行 `.\ivoraige-cli.exe host exit --wait`，退出码为 0，确认后台停止且已释放写锁。重新打开后，页面和 CLI 均显示已就绪。 再次关闭标签，确认浏览器中的工作台已经关闭，`host observe` 仍返回 `ready`，只有一个 Node 进程，桌面和托盘进程数都是零。按相同命令正常退出。

### 两个文档库共用插件设置

在客体中将离线包命名为 `C:\Input\offline.exe`。把 TAR 和 `test/native/` 下的 [windows-plugin-delivery.mjs](../../../../test/native/windows-plugin-delivery.mjs)、[pdf-component.mjs](../../../../test/native/pdf-component.mjs) 放在同一输入目录，另准备可写的 `C:\Results`。在全新客体中可按以下 PowerShell 命令复测。若已完成桌面验证，正常退出后跳过头两行安装命令。

~~~powershell
$setup = Start-Process 'C:\Input\offline.exe' -Wait -PassThru -ArgumentList '/CURRENTUSER /LANG=zh /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /COMPONENTS=base,desktop,tray /TASKS="startmenu,desktopicon"'
if ($setup.ExitCode) { throw "Installer returned $($setup.ExitCode)" }
$install = "$env:LOCALAPPDATA\Programs\ivoraige"
$state = Get-Content "$install\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$root = Join-Path "$install\versions" $state.active.id
& "$root\runtime\node.exe" 'C:\Input\windows-plugin-delivery.mjs' 'C:\Input\ivoraige-babeldoc-0.1.1-win32-x64.tar' 'C:\Results\exercise'
if ($LASTEXITCODE) { throw 'Check delivery.json for the failing stage' }
Get-Content 'C:\Results\exercise\delivery.json' -Raw
~~~

在第一份安装版中，脚本用内置 Node 启动 25 次产品 CLI。两个不同父目录中的库通过 `--settings-dir` 共用一份设置。停用后能导入普通文本，移除后可查原快照。从第二个库重装后，第一个库能用原快照导出。两个库导出的原件都与输入逐字节相同。

初次导出、重新启用后回放、移除再安装后回放分别得到 161444、161444 和 161442 字节的译文 PDF。三次提取的正文都是“样本保持稳定。”。样本原文为 `The sample remained stable.`。本次只核对内容与回放，未评价排版质量。

第一轮测试曾在客体账户目录下生成 `.cache/babeldoc`。修正后，随模型目录启动的引擎在自己的临时工作目录中初始化。新建客体里，安装前、首次探测后和全部测试完成后均未出现用户目录下的 `.cache`。

## 归属和故障边界

- 插件页在准备阶段复用已有任务和进度。正常停机释放用户设置的读锁后才会应用变更。写入时验证适配器、模型和引擎握手，失败时恢复旧选择。异常中断后只报告中断，不根据磁盘记录自动执行插件。
- 插件、启用选择和引擎属于共用配置。原件、修订和快照属于各自文档库。移除后保留旧资料与不同内容的历史资源，恢复译文导出需要匹配的版本与归档摘要。详见[交付事务与恢复](../plugin-delivery-development.md#transaction-and-lifecycle)。
- [交付测试](../../../../test/plugin-delivery.test.mjs)用受控响应验证在线路径。浏览目录不发请求，错误标签在请求前拒绝。清单被替换时只读取版本信息和清单。匹配时再各取一次适配器、引擎和模型。没有访问公开插件服务。
- 未调用翻译服务，未验证复杂排版、扫描件或其他平台。发行前仍需按[分发审计](../pdf-distribution-closure.md)核对原生依赖、模型、字体及对应源码，并补齐[私有工具](../../../../THIRD_PARTY.md)中 OpenPGP.js 等依赖的再分发材料。
