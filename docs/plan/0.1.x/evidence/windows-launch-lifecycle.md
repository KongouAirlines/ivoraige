# Windows 启动、托盘与窗口实测

对应[顺序 06](../rollout.md)的 D01、D03、D05。基于 `9e865bb` 的[安装身份与稳定入口](windows-installed-entries.md)。Windows 11 x64 Sandbox，系统构建 26100，断网。程序使用 Node 26.15.1、Rust 1.99.1、MSVC x64 和临时测试签名。以下结果适用于安装后的格式 2 文件。向导、系统登记和卸载须另做[成品验收](../validation/desktop.md#windows-product)。

## 两个可以分开复现的故障

[离线候选的实际打开路径](windows-setup-journey.md)曾出现桌面文件齐全、工作台不可见和托盘入口不可用。原现场未留下足够日志来判定唯一原因。用稳定入口逐个替换组件后，在干净沙盒得到了以下对照。

1. 同一安装树执行 `ivoraige-cli.exe documents --json`，原宿主扩展返回 3 和 `owner-permissions-unverified`。该客体卷根向已验证用户授予了 `DELETE`，没有 `FILE_DELETE_CHILD`、更改所有者或修改访问控制表的权限。只换[宿主扩展](../../../../native/windows/private-files.h)后同一命令返回 0。仅当目录句柄解析到真实本地卷根时，允许阻止项仅为 `DELETE`。普通目录、映射成盘符的目录、共享路径和不明句柄均不获得该例外。没有调整系统或用户目录权限。
2. 只修宿主后，旧图形入口两次均返回成功，实际可见的是缺少 WebView2 的错误窗口。沙盒已有 Microsoft Edge WebView2 159.0.4402.78，微软签名有效，默认加载器却返回 `0x80070002`。微软独立安装程序在全机模式返回 `0x80040902`，内部日志为 `TEMP_DIR_FAILED`。另一全新沙盒的非管理员首装返回 `0x80040828`，日志说明已为系统安装。仅为测试进程指定已安装的系统 WebView2 目录后，版本检测和实际配对均成功。另用独立的微软 Fixed Version 做过对照，未打入组件或修改共享运行时。

[桌面运行时检查](../../../../desktop/src/webview_runtime.rs)先用 Wry 的默认加载器。仅在返回空版本、缺失文件或路径时尝试兼容发现。已有环境选择、存在组织策略或无法确认策略时保留原结果。在 Windows 返回的系统程序目录下只接受最新、完整的四段版本 WebView2，拒绝重解析路径。使用该目录重新调用加载器并比对版本。只对当前桌面生效，额外选择不会传给业务宿主。没有加载 Edge 浏览器，未写注册表，也没有让已有运行时脱离系统更新。

目录查询是对特定沙盒症状的兼容处理。微软提供[加载器目录选择](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl#getavailablecorewebview2browserversionstring)、[企业策略](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-webview-policies)和[系统更新目录说明](https://learn.microsoft.com/en-us/deployedge/webview2-security-tools#allow-updates-of-the-evergreen-webview2-runtime)。目录布局没有跨版本不变的保证。参见[上游同类报告](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5697)。若仍不可用，应在安装阶段提供[微软运行时](windows-component-inputs.md#webview2)或改选其他入口，完成后重新探测。

## 如何观察成功

- 图形入口读取一次安装记录。托盘先监听维护目录，再通过稳定入口核对一次最新修订，弥补启动时读取与监听之间的空档。此后按变更通知重读并核对安装身份。复用时核对修订，菜单选择前后检查变更。入口选择以已提交记录为准，缺少已选文件提示修复。托盘只在明确要求业务动作时使用桥接进程。
- 桌面请求等待指定页面配对并挂载。已有窗口按工作台、设置页分别回复。用户取消换代时保留编辑。内部结果通过受限长度的管道传递，不输出链接、密钥或业务对象。图形入口用退出码 10、11、12、13、14 分别表示缺少 WebView2、数据权限问题、等待超时、用户取消和浏览器请求失败。超时不表示已结束后台。Web 仅确认系统收到打开请求，页面可用须另验。
- 需要隐藏主窗时，桌面确认本数据目录的托盘进程、图标和偏好，复用原有等待线程。失去托盘时将窗口最小化到任务栏。没有图标时仍可正常最小化和关窗。基础设置单独随托盘交付，关闭后应退出进程。

## 真实操作回归

在 Windows x64 按[构建说明](../../../../installer/README.md#windows-x64-component-inputs)准备组件及[两个入口](../../../../installer/README.md#windows-x64-installed-launchers)。使用本地已验证的五个程序归档，在临时目录按[格式 2 示例](windows-installed-entries.md)放置实际文件、入口和记录。将这份样本只读映射至新沙盒 `C:\Fixture`。只读输入 `C:\Input` 放入 [PowerShell 探针](../../../../test/native/windows-installed-lifecycle.ps1)、[共用页面控件](../../../../test/native/windows-workbench.ps1)和[原生菜单探针](../../../../test/native/setup-journey-windows.cs)。另映射空的可写结果目录 `C:\Results`。仅在客体中运行

~~~powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-installed-lifecycle.ps1 -Fixture C:\Fixture -Results C:\Results
~~~

探针复制自己的样本，原子替换测试记录模拟维护提交。它会暂时移走样本里的选装程序，并模拟测试托盘意外退出。`entry.json` 必须同时报告 `stage=done` 和 `success=true`。以下为一轮实测，时间包含客体开销，不能作为性能保证。

| 操作 | 观察结果 |
| --- | --- |
| 仅托盘，磁盘仍有桌面和页面文件 | 200 ms 后确认图标，私有内存 2,707,456 字节。菜单显示基础设置，无常驻 Node、WebView2 或桌面 |
| 先用 `--tray-only` 再主动双击 | 首次显示欢迎页，关窗后再次主动启动未重复弹出。另用新数据目录从 `--login` 启动得到同样结果 |
| 移走设置程序、替换为立即退出 0 的进程、替换为存活但无窗口的进程 | 三次显式 `--settings` 均返回 1。后两种分别等候 424 ms 和 6,087 ms。恢复后 229 ms 确认窗口，重复启动只保留一个。另一轮显式冷启动 587 ms，复用 71 ms |
| 在基础设置改选启动偏好，再切换安装修订 | 旧窗口拒绝保存，草稿仍勾选。再次请求打开新修订的设置窗口，偏好保持未勾选。两个窗口均可正常关闭 |
| 同一托盘加入桌面，先移走桌面程序再放回 | 菜单先提示修复，随后可直接打开。跳过引导后能操作「新建项目」，没有出现本机授权页 |
| 重开、隐藏、终止该托盘 | 516 ms 复用同一进程。隐藏的窗口回到任务栏。移除托盘后残留登录命令没有自动展开窗口，主动打开用时 608 ms |
| 不装托盘重新启动桌面 | 8,332 ms 后得到可交互页面，关闭退出正常。没有指定额外运行时，显式无效目录则探测失败 |
| 独立打开设置并输入超时值 12345 | 再次打开复用同一窗口。关闭后取消，值保持 12345。再次关闭并确认放弃后退出 |
| 另一次只选 Web | 桌面、仅图标请求均返回 1。Web 打开默认浏览器，实际进入已配对页面并可操作「新建项目」，CLI 确认后台就绪 |

已有源码级任务长测依赖 WebView2 的调试端口。本机沙盒里调试和发行构建都能显示工作台，但未生成该端口文件。上述草稿测试改用 Windows UI Automation 操作真实控件。该轮没有走完长测中的翻译中关窗、保存竞态和更换后台代次，不据此宣称这些路径已重新通过。

## 其他检查

原生卷根探针、不同构建位置的宿主扩展和托盘字节对比、两份真实入口的管道和退出码检查通过。启动器库 12 项、桌面 9 项、独立设置 4 项及原生托盘新用例 2 项通过。原生托盘另在同一组测试中模拟了监听前只提交一次新修订，首次读取已反映新选择。受影响的 JavaScript 测试 161 项中 158 项通过，两项非 Windows 用例和一项需要管理员的用例跳过。界面检查 42 项通过。托盘归档随附 Slint 许可及设置程序的依赖通知。正式分发前还需统一检查所有组件的许可材料。
