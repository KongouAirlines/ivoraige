# Windows x64 离线候选的实际安装与维护

[工作包 D04、D05](../work-packages.md) · [验收方法](https://github.com/KongouAirlines/ivoraige/blob/a69f9829f72b6e05c783e0bc4841c330d1a4fabe/installer/README.md#reproduce-the-offline-installer-journey) · [后续成品矩阵](../validation/desktop.md#windows-product)

2026-12-27（北京时间），Windows Sandbox，Windows x64 build 26100。对 [08dcf20](https://github.com/KongouAirlines/ivoraige/tree/08dcf20a11c2a23413d3f0c17a47839a40c4d4f5) 的同一份候选做隔离复现。离线安装 ZIP 为 `ivoraige-0.1.0-setup-offline-win32-x64.zip`，110076274 字节，暂存副本 SHA-256 与该次构建的归档记录一致。

~~~text
f064aee382595377863fcaaeccf111fa864a6e59ea6986b68dfe64431c67c61c
~~~

**产品未通过。** 每轮用新沙盒，禁止网络和剪贴板。客体使用默认登录账户和 Windows PowerShell 5.1。解压后从包目录无参数打开 `ivoraige-setup.exe`，用 UI Automation 操作真实控件。不走无头请求、源码工作台或开发机上的已安装依赖。

| 用户动作 | 实际观察 |
| --- | --- |
| 保留首装初选，点击安装 | 组合框选中桌面，旧包固定携带托盘。当前用户默认目录 `%LOCALAPPDATA%\ivoraige-program` 写入了 `installation.json`。活动版本为 `desktop`，对应目录的桌面程序、托盘与三份非空 Web 文件均在 |
| 点击「打开 ivoraige」 | 向导留在屏幕上。保留向导观察 50 秒，没有可见的对应桌面主窗，未取得工作台配对页面或可核对的常驻宿主代次 |
| 检查托盘 | 图标已注册，进程路径对应当前版本。经实际菜单回调，悬停刷新前后打开项均为禁用。未复现菜单要求安装桌面。首窗未就绪，不能把关窗重开列为已测通过 |
| 关闭向导，再开同一个安装器 | 识别为已安装，出现「应用选择或修复」。保持托盘运行，单击后显示完成，程序目录与修订已变。再次读取仍为桌面组合，桌面 EXE、托盘与三份页面文件均非空。等候五秒旧托盘仍驻留。稍后复查唯一托盘进程仍来自记录中的上一版本目录。未复现原报告的通用安装失败提示 |

## 分层定位

在首轮 GUI 操作完成后，在同一干净客体里分别验证以下行为。诊断只保留有限状态、错误类别和调用位置。

1. 从活动版本调用随包 `scripts/desktop.mjs` 并传入同版桌面程序和已选数据目录。[原生窗口](../../../../desktop/src/main.rs)提示没有取得本机配对信息。托盘桥的状态查询返回 `unknown`。
2. 调用随包 [launch](../../../../src/web-launch.mjs) 的窗口启动路径，定位到 [host-domain](../../../../src/host-domain.mjs) 创建私有宿主登记目录时返回 `PRECONDITION_FAILED`，原因为 `owner-permissions-unverified`，底层 Win32 码为 5。安装版 `ivoraige-cli.exe documents --json` 也以 3 退出并给出同一原因。此命令在界面流程结束后执行，避免提前创建宿主影响复现。
3. 只读核对客体默认路径的安全描述符。卷根目录对 Authenticated Users 的有效允许项包含 `DELETE` 位，其余几层目录未观察到同类冲突。[原生检查](../../../../native/windows/private-files.h)的 `assertAncestor` 会拒绝这个组合。该检查自身也能返回错误 5，不能由错误码推出系统拒绝写入。未修改系统 ACL 或关闭校验。

这定位了本次复现的启动阻断点。尚未通过单变量修复和复测证明修好这一点就能完整打开工作台，也无法反推最初一次人工操作的唯一原因。客体存在 WebView2 文件，探针无法据此确认运行时可用。未取得首窗和可操作页面时，不将失败归因于 WebView2。

在 Windows x64、Node 26.15.1 上运行 `node --test test/setup-journey.test.mjs test/windows-release-tooling.test.mjs`，19 项通过。合成检查覆盖缺件、权限、旧实例、没有窗口、配对、修复和部分报告。真实客体的 `guest.json` 中 `probeExit` 为 0，主机 `report` 命令以 1 退出，准确区分探针完成和产品失败。未出现的页面、无法采集的代次和未执行的重开均保留未确认状态。

## 后续回归

- 运行协调要验证受支持环境的卷根、用户目录和宿主私有目录，分别处理目录本身与父目录对子项的权限。继续拒绝可被其他用户替换的目录、重解析点和不安全的私有文件。用同一系统再次验证 CLI、窗口、托盘及真正的页面交互。
- 维护要协调旧实例退出与新版本启用。复测有任务、未保存内容时的等待与取消，确认实际进程、登记和活动版本一致。旧包的目录换代检查只适用于这个原型。
- 这是 Windows 当前用户、默认路径、同版离线修复的复现。在线安装、全机安装、跨版本升级、卸载重装、其他组件组合、缺少 WebView2 的干净环境另按矩阵验证。
