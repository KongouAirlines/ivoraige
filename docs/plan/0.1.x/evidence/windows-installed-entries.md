# Windows 安装身份与稳定入口

对应[顺序 05](../rollout.md)的 D05、D01。以 `abcecbc` 的[组件构建](windows-component-inputs.md)为基础，验证启动和发现接口。系统登记写入、快捷方式和真实安装仍在后续向导范围内。

## 谁决定打开什么

| 信息 | 来源 | 使用方式 |
| --- | --- | --- |
| 这台电脑有哪些安装 | 64 位注册表 HKCU 与 HKLM 各自的 `Software\ivoraige\Install`，字符串 `InstallLocation`、`InstallId` | [发现接口](../../../../installer/src/registration.rs)分范围读取并对照安装记录。区分未登记、无法读取与身份不符。普通启动无需查注册表 |
| 这个程序应该启动哪一版 | 安装根的 `maintenance/installation.json` | [原生入口](../../../../installer/src/launch.rs)读取一次。子进程收到安装身份、活动版本、修订和所选入口。安装路径来自当前 EXE，记录里不能指定其他可执行命令 |
| 桌面、Web、托盘能否打开 | 当前版本明确选择的三项布尔值，外加入口所需文件 | [启动分派](../../../../src/windows-launch.mjs)只使用明确选择。文件缺损需要修复。共享页面本身不能启用浏览器入口 |
| 当前正在运行什么 | 该用户、数据目录对应的宿主及窗口 | 启动进程只证明 Windows 接受了创建请求。窗口就绪、激活及退出确认由 06 验收 |

安装程序写入的最小记录样例为

~~~json
{
  "product": "ivoraige",
  "format": 2,
  "installId": "1777f34a-d76c-4cac-826b-bb7453db4429",
  "scope": "user",
  "revision": "fb988960-c426-4ddb-8338-9c56cf20bb60",
  "active": {
    "version": "0.1.0",
    "id": "0.1.0-123456abcdef",
    "entries": { "web": false, "desktop": true, "tray": true }
  }
}
~~~

同一次安装用 `installId` 标识，范围为 `user` 或 `machine`。成功提交修改后替换 `revision`。活动目录为 `versions/<active.id>`，其中 `runtime/node.exe` 执行 `app/src` 下对应入口。程序数据仍按当前账户选择，默认 `%LOCALAPPDATA%\ivoraige`，可用绝对路径 `IVORAIGE_DATA_DIR` 指定。MCP 复制配置时重新核对活动记录，保留独立的参数数组、数据位置和宿主登记目录。

在未设置运行偏好时，根目录 `ivoraige.exe` 优先打开桌面，其次 Web。只装托盘时只请求图标。图形启动会尝试同时启动所选托盘，托盘创建失败仍会尝试打开工作台。根目录 `ivoraige-cli.exe` 和 PATH 目录 `bin/ivoraige.exe` 使用控制台语义。旧版包明确构建 `ivoraige-preview-cli`，保留格式 1 的命令路径。npm、便携版、MCP 协议和用户数据库保持原有接口。

## 分层复验

Windows x64，Node 26.15.1，Rust 1.99.1。按[构建说明](../../../../installer/README.md#windows-x64-installed-launchers)编译两个 release 程序。最终文件各 376,320 字节，分别为 Windows GUI 和 CUI。依赖检查未见额外的 MSVC 动态运行库。

- 原生库 6 项通过。以可替代的登记读取器验证自选目录、两种范围、损坏和不匹配。没有改动本机注册表。
- [实际 EXE 检查](../../../../test/native/windows-installed-entries.mjs)把程序放在带中文和空格、末段为 `bin` 的目录，使用诊断脚本检验空参数、引号、路径末尾反斜杠、二进制输入输出、独立错误流和退出码 23。原 MCP 命令在活动版本切换后仍可调用。旧版本不能再复制配置。错误记录、缺失版本和相对数据目录均被拒绝。
- 另从已准备的 x64 发行目录刷新本次源码及启动脚本，以临时签名重新打包，解开运行时、CLI、桌面和共享页面，不装托盘。两个控制台程序都能打开真实帮助。MCP 在无宿主时返回 3，诊断发往错误流，标准输出为空。真实图形程序对残留的登录项静默返回 0，对未选的 Web 和托盘分别返回 1 并提示添加入口。
- `node --test` 运行 `test/` 下 `ci-policy`、`windows-launch`、`install-plan`、`release-media`、`host-artifacts` 和 `release-docs` 六份 `.test.mjs`，40 项通过。八种组合用替代启动函数检查分派，实际 EXE 探针和这些组合测试均不能证明窗口已出现。

最初在工作盘临时目录执行 `windows-installation`、`mcp-configuration`、`shell-domain`、`launch`，分别通过 4/5、2/7、10/10。两项 `serve` 退出码 3 改用 JSON 输出后也可定位到 `owner-permissions-unverified`。工作盘和本机临时目录的父目录都给其他主体授予了替换权限。原样保留安全检查，改在本地应用数据区的独立测试目录运行，同一批测试通过 32/32，`shell-updates` 通过 16/16。

补充跨端复验时，同一个原生测试在 `59967d0` 的 EXE 上能复现 `2.0` 对应的配置可复制、控制台却报记录格式错误。修复后，`2`、`2.0` 和 `2e0` 等值，四个入口文件中任一为空均不能复制配置。前述四份测试、四个新增空文件反例、更新和图形分派共 58 项通过，包含仅装桌面时的真实宿主配对。

本机临时目录结果不能代替 [Windows Sandbox 故障](windows-setup-journey.md)的现场复验。[运行协调](../rollout.md)继续检查同一数据域的托盘、实际窗口和退出。
