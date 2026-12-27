# Windows x64 独立插件交付与恢复

[P05 和 P08](../work-packages.md#状态与证据) · [安装指南](../../0.1.0/installation-guide.md#离线独立来源插件) · [引擎与模型](windows-pdf-component.md#实物身份)

2026-12-27，在新建的断网 Windows Sandbox 里只安装了 ivoraige 0.1.0 命令行组件。用当前用户的配置安装了独立 BabelDOC 包，停用、启用、移除和重装后再用同一快照导出。插件管理调用[交付接口](../../../../src/plugin-delivery.mjs)，文档操作每次都启动安装根目录下的 `ivoraige-cli.exe`。本次覆盖交付和停机激活，插件页、用户命令和公开下载另验。

## 复测所需的文件

| 测试文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige-0.1.0-windows-x64-offline.exe` | 365849386 | `089c832e47bd972e9a5d3e1f1d83c8cd40144700940946606baf7fbf6c2d2559` |
| `ivoraige-babeldoc-adapter-0.1.1.tar.gz` | 15319 | `af50fb8d609e98f95b659b9c8a8ffa14f58f7086d9feebf3ceb3b48584c58be5` |
| `components-manifest.json` | 800 | `35afb8bd6d7a597986dbf730fccbc96acc5548c9d28c48da8b628a015147b645` |
| `ivoraige-babeldoc-0.1.1-win32-x64.tar` | 451947008 | `1f81d5d6238c8b3b335c3ec8625a8ce265e908a9f122a7395edca6c7f49a4428` |

安装包使用[本机回环地址和一次性测试签名](../../../../installer/README.md#preparing-a-production-release-candidate)。这里从同一工作树的预构建目录调用 `buildWindowsRelease`，使用 `production: false`。按下面的命令从头复测会换一对密钥，安装文件摘要也会改变。插件来源清单 `$engineManifest` 旁需放置上表链接的 0.7.1+ivoraige.3 引擎和模型归档。`$pluginOutput` 必须是新目录。只有两个归档的旧清单不能独立交付 Cordis 适配器。

~~~powershell
node scripts/build-release.mjs --compiler $iscc --webview2 $webView2 --test-port 19876
node scripts/build-plugin-delivery.mjs --manifest $engineManifest --output $pluginOutput
~~~

[打包脚本](../../../../scripts/build-plugin-delivery.mjs)核对输入并把引擎、模型、适配器和新清单合成单个 TAR。应用中不预装该适配器。请只导入可信来源提供的插件，清单摘要能判断文件是否和清单一致，无法证明发布者身份。插件和引擎会以当前用户的权限运行。

## 断网复测

在客体中将离线包命名为 `C:\Input\offline.exe`。把 TAR 和 `test/native/` 下的 [windows-plugin-delivery.mjs](../../../../test/native/windows-plugin-delivery.mjs)、[pdf-component.mjs](../../../../test/native/pdf-component.mjs) 放在同一输入目录，另准备可写的 `C:\Results`。在全新的客体中运行以下 PowerShell 命令。

~~~powershell
$setup = Start-Process 'C:\Input\offline.exe' -Wait -PassThru -ArgumentList '/CURRENTUSER /LANG=en /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /COMPONENTS=base /TASKS=""'
if ($setup.ExitCode) { throw "Installer returned $($setup.ExitCode)" }
$install = "$env:LOCALAPPDATA\Programs\ivoraige"
$state = Get-Content "$install\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$root = Join-Path "$install\versions" $state.active.id
& "$root\runtime\node.exe" 'C:\Input\windows-plugin-delivery.mjs' 'C:\Input\ivoraige-babeldoc-0.1.1-win32-x64.tar' 'C:\Results\exercise'
if ($LASTEXITCODE) { throw 'Check delivery.json for the failing stage' }
Get-Content 'C:\Results\exercise\delivery.json' -Raw
~~~

安装目录含 Node 26.15.1 和私有 pnpm 11.25.0，无 `app/plugins`。客体没有可调用的系统 Node、pnpm 或 Python。脚本限制 PATH，创建临时用户配置，检查客体账户、网络和实际运行版本。13 次稳定命令行调用的结果如下。

1. 引入一页合成 PDF，读到一个可翻译单元 `The sample remained stable.`。手动录入并接受“样本保持稳定。”，导出 161444 字节的 PDF。
2. 停用后仍可导入文本。启用后用原快照导出，文件为 161443 字节。
3. 移除后仍可查到原快照。用同一 TAR 重装，交付身份和第一次一致。同一快照再次导出 161444 字节，另行导出的原文字节与输入逐字节相同。

译文 PDF 检查任务状态、快照 ID 和文件头。文件大小仅作记录，未据此判断排版质量或证明译文内容。这里没有调用翻译服务，也没有测试扫描件、复杂排版或其他平台。

## 归属和故障边界

- DSH 的用户配置保存依赖和启用选择，交付记录随同一个事务恢复。接管后移除会保留这一选择，避免下次启动从旧配置重新挂载。安装器修改程序组件不会改动这些记录。
- 本次 `deliveryId` 为 `d3fc76ea01ef20d28b40073b5d9eb8cf5741153494a72ca583dccd582d4801ca`。身份包含版本、协议、平台及三个归档的摘要。变更模型后即使版本相同也不能冒充旧绑定。用户需要重新启用或安装匹配包才能恢复相应的译文导出。
- 引擎和模型保存在设置目录下的 `.plugin-runtimes`，避免对配置做事务备份时重复复制大文件。保留内容不同的历史资源与适配器，移除插件不会释放全部空间。清理限于失败的尝试和已有相同内容、又不被当前或回退记录引用的副本。
- [交付回归](../../../../test/plugin-delivery.test.mjs)使用小型夹具覆盖错误版本、摘要不符、准备期间另一进程修改配置、宿主仍占有读锁、缺少资源和激活失败。处理结果要求原选择可用，失败尝试不能留下已发布资源。准备可以和宿主共存，写入必须等到停止宿主并释放读锁后进行。

公开分发还需按[分发审计](../pdf-distribution-closure.md)核对原生依赖、模型、字体及对应源码，并补齐[私有工具](../../../../THIRD_PARTY.md)中 OpenPGP.js 等依赖的再分发材料。这里的成功只涉及本机测试包。
