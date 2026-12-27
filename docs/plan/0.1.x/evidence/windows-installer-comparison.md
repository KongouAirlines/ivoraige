# Windows x64 安装引擎对照与选型

[工作包 D05](../work-packages.md) · [安装约定](../installation.md#implementation-choice) · [原候选的图形入口](windows-setup-journey.md) · [成品验收](../validation/desktop.md#windows-product)

**采用 Inno Setup 向导和系统集成，程序组件由同一个原生 Rust 执行模块切换。** 关键条件是隔离新旧版本，并把安装成功和应用成功启动分别判断。试验只确定[实现分工](../installation.md#implementation-choice)。未接入产品向导、自动更新或实际业务入口。本次不变更 API 2.0、HostControl@1、插件协议或数据格式。

## 故障与用户入口

**原地升级可能留下两种版本。** 用直接覆盖的 Inno 工程，先装 1.0.0，再以只读共享方式打开旧版 `runtime\node.exe`，安装 1.0.1 并传入 `/NOCLOSEAPPLICATIONS`。两个范围的静默安装都返回 5，系统卸载信息仍是 1.0.0，已先写入的 `app\version.txt` 却是 1.0.1。引擎的[安装顺序](https://jrsoftware.org/inno-setup/documentation/topic_installorder.htm)和[撤销代码](https://github.com/jrsoftware/issrc/blob/is-7_1_1/Projects/Src/Setup.UninstallLog.pas#L1006-L1029)说明原地覆盖无法保证旧内容完整恢复。

**换代目录能保住正在使用的一版。** 将相同六种文件按版本放到独立目录，待 `[Files]` 完成才写 `ActiveVersion`。在新版最后一个文件 `ivoraige.exe` 处注入写入失败。复验使用文末保留的夹具，普通用户和全机得到同样的四步结果。

| 步骤 | 安装器退出码 | 活动版本和系统登记 | 实际文件与启动 |
| --- | ---: | --- | --- |
| 初装 | 0 | 1.0.0 | 旧版六份文件均在 |
| 占用新版入口后升级 | 5 | 两处仍为 1.0.0 | 两份日志均记录新入口删除失败，Windows 错误 32。旧版六个摘要不变，新版六个受管文件都未留下 |
| 释放占用再升级 | 0 | 两处均为 1.0.1 | 新版可启动，旧版六个摘要仍不变 |
| 卸载 | 0 | 两处记录均已移除 | 两版文件和卸载器已移除，只留下额外写入的 `local-note.txt` |

前三步均由普通账户按活动版本启动，Node 正常，页面齐全。只计入日志确认的真实故障，排除了先前锁定脚本自身报错的一轮。此试验只覆盖写文件期间的失败。活动记录、系统登记、快捷方式仍可能在分步提交时被中断，后续需验证断电恢复和旧版回收。

**单看安装退出码会漏掉启动失败。** 给 `[Run]` 的探针省略必需参数，日志记录子进程退出码 10，安装器仍返回 0。对照[处理逻辑](https://github.com/jrsoftware/issrc/blob/is-7_1_1/Projects/Src/Setup.MainFunc.pas#L4153-L4161)。由已提升账户直接运行全机样例时，`runasoriginaluser` 仍是高完整性 12288。从普通账户独立打开是 8192，可以运行但无权改写程序入口。完成后的打开动作必须来自未提升的原用户会话，并等待实际窗口或服务就绪。未在此处模拟 UAC 同意或拒绝。

**实际打开试验向导。** 在隔离桌面无参数运行 1.0.0 的离线 EXE，用 UI Automation 读取界面并操作原生按钮。首屏推荐仅当前用户，同时可选全机。选当前用户后默认在 `%LOCALAPPDATA%\Programs` 下，下一页显示目标和安装确认。取消并确认退出，安装进程均已结束，目标目录、活动记录和卸载登记均未创建。该夹具只提供范围和路径选择，英文向导中出现中文系统按钮。此处没有验证正式组件页、快捷方式页、中文资源或完整安装交互。

## 怎样复验

2026-12-27，北京时间。用 Windows 11 x64 build 26100 的一次性 Sandbox，隔离网络、剪贴板和宿主账户。只读映射安装样例，另映射空结果目录。三种引擎的安装目标都带空格及中文。普通账户写入 `%LOCALAPPDATA%\Programs`，已提升的测试账户写入 `%ProgramFiles%`，完成后用普通账户启动对应程序。分别查询 HKCU 或 HKLM 已安装应用登记、正常退出码、文件集合和权限。向导和 UAC 交互另验。

三种单文件样例使用同一批文件。基础部分共 100,673,358 字节，含 150,016 字节的 x64 原生入口、私有 Node 26.15.1 和六字节的版本标记。Web 部分共 738,553 字节。Node 和三份页面来自[同一个实际离线包](windows-setup-journey.md)，分别在 `media/node.exe` 和 Web 组件的 `dist/web` 中。入口实际执行相邻的 `runtime\node.exe`，检查版本，记录进程令牌和三份非空页面是否齐全。普通用户以写权限打开已安装的入口文件后立即关闭，不改动其内容。

1. 初装基础和 Web，在程序根目录放入额外文件。移除 Web、尝试补装。若有 `app.js`，将其删除，再修复。核对版本、页面及重新启动的入口。修复后比较六个文件与原始输入的 SHA-256。
2. 制造一次写入阶段的故障，核对返回值、实际文件和系统登记。各引擎的故障点见下文。解除故障后重新安装或卸载，确认移除自己登记的内容并保留额外文件。
3. 在线轮用另一个空缓存客体，回环 HTTP 仅提供固定样例。先翻转载荷的第一个字节，观察拒收及残留，再恢复正确内容。记录服务端实际发送的响应体，区分引导程序、完整下载和后续修改。未覆盖公网 TLS、代理、CDN 或生产签名。

## 单文件与安装代价

当前用户 / 全机。只写一个数表示两者相同。每行各做一次完整选择的首装，只用于估算。运行时、页面和探针同源，压缩方式、卸载器和缓存布局不同。样例不含 WebView2、正式应用、业务插件、签名与许可证交付。

| 样例 | EXE 字节 | 另取载荷字节 | 安装秒 | 卷空间峰值 MiB | 目录 MiB | 普通用户打开毫秒 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Inno 离线 | 30009070 | 0 | 11.68 / 10.24 | 113.7 / 111.2 | 103.3 | 260 / 253 |
| Inno 在线 | 3360952 | 39223482 | 6.49 / 5.62 | 149.6 / 150.6 | 103.3 | 247 / 215 |
| NSIS 离线 | 39278291 | 0 | 6.23 / 5.42 | 179.5 / 193.7 | 96.8 | 592 / 717 |
| NSIS 在线 | 69745 | 39223482 | 4.73 / 4.49 | 124.4 / 133.5 | 96.8 | 665 / 536 |
| Burn 离线 | 31242842 / 31243082 | 0 | 253.05 / 253¹ | 200.7 / — | 96.7¹ | 869 / 580 |
| Burn 在线 | 1069702 / 1069750 | 30371840 | 247.91 / 248.81 | 205.2 / 185.5 | 96.7 | 803 / 848 |

安装时间含 PowerShell 驱动和引擎启动。以约 100 毫秒间隔记录客体 C 盘可用字节的最大下降量，包含后台写入，短峰可能漏采。目标目录按已安装文件长度之和计算，不计额外文件和目录外缓存。普通用户打开计时从调用已装探针到其退出，包含一次 Node 启动。Inno 的安装时另测一次 `[Run]`，会预热入口。此处不能推导工作台首屏时间。

¹ 早期离线 Burn 驱动到 105 秒时限后，底层 MSI 仍在执行。普通用户一列使用新客体的完整重测数据。全机一列跟踪原日志至两包成功，耗时从首次执行基础 MSI 到组合完成，包含上一次安装尚未结束时遇到 1618 的重试。未采到完整峰值。通过文件摘要确认两个范围的目录各含同一组六个文件，96.7 MiB 不含包缓存。另一个普通账户可打开全机入口且不能改写。客体中观察到的延时无法代表日常安装耗时。

- Inno 和 NSIS 在两个范围都能完成 Web 移除、补装和缺页修复。坏包试验分别返回 7、41，无已安装文件或卸载登记。恢复输入后正常首装。应用额外文件在两者卸载后都单独保留。
- 回环服务确认两者完整下载为 39,223,482 字节。只移除 Web 也会重复获取 39,008,751 字节基础包，加回 214,731 字节的 Web 时又获取两个包。正式方案要先比较已经持有的组件，只补缺项。在线的进程树里，Inno 由安装器启动临时安装进程，调用应用探针后才有私有 Node。NSIS 启动系统 tar 解包。服务端 Node 独立于安装进程。
- NSIS 样例在写完入口和版本文件后主动失败，返回 31。再单独锁住旧 Node 重装，返回 30。两次都经手写的逆序恢复，原来的六个摘要未变。这个样例没有证明注册表写到一半或断电后也能恢复。

- 两种范围都能读到一条未隐藏的 Windows 卸载登记。Inno、NSIS 样例登记了目录和卸载命令，未登记单独的修改命令。Burn 样例提供修改和卸载，未填目录。全机初装还读到两条隐藏的 MSI 记录，移除 Web 后减为一条。
- Burn 首装离线样例时，在 `InstallFiles` 后安排必须检查返回值的延迟动作，传入不合法参数使探针退出 10。MSI 报 1722，Burn 以 1603 结束，目标目录未残留。日志显示没有继续登记。当时该用户的注册表配置单元已经卸载，未独立核实该次 HKCU。
- 在线基础 MSI 损坏时，两个范围都自动下载了三次，各传输 90,451,968 字节，返回 `0x80091007`，无目标文件或登记。换成正确文件后两包共 30,371,840 字节。MSI 详细日志中从本地缓存包进入软件限制策略验证到数字签名表查询，每包约 120 秒，未定位更底层原因。
- 普通账户以 `-modify WithWeb=0` 移除 Web 后，`-modify WithWeb=1` 返回 0，日志里条件为真，但 Web 包仍是 `Absent`、`execute: None`。已安装探针也找不到页面。`-repair` 随后只下载 221,184 字节的 Web 包，六个摘要恢复。修复时在基础 MSI 注入自定义动作失败，返回 1603，原六个摘要未变，仍能启动。在新客体用普通账户从离线安装器完整重测，普通用户入口可写可启动，卸载后登记清空，仅留下额外文件。仅写一个安装条件无法保证用户重新勾选便实际加装。
- 全机同样用 `-modify WithWeb=0` 移除，未再下载基础包。加回时改用 `-install WithWeb=1`，日志显示基础包 `execute: None`、Web 包 `execute: Install`。实际只下载 221,184 字节，普通账户启动也读到了页面。这里切换了命令，无法把差异归因于安装范围。再删掉 `app.js`，`-repair` 无须下载即恢复了六份文件。让基础包在修复中失败，退出码 1603，登记仍是 1.0.0，六个摘要未变，普通用户可启动。
- 普通账户持锁修复时，[Restart Manager](https://learn.microsoft.com/en-us/windows/win32/msi/msirestartmanagercontrol) 报告已关闭占用程序，持锁的测试驱动也提前退出。跟踪到安装器最终返回 0，独立读取六个文件的摘要仍与首装一致。全机重测改由单独进程持有文件。修复尚未结束，该进程已消失，尚未收到释放指令，也未留下正常退出标记。MSI 同时记录了关闭及稍后重启占用应用的消息，未证实测试进程实际恢复。全机修复返回 0，原文件摘要及普通用户启动结果正常。没有把持锁进程消失记作安全退出。最后卸载移除了可见及隐藏登记，程序目录仅余额外文件。正式安装器也要[明确关闭自动关停行为](https://jrsoftware.org/ishelp/topic_setup_closeapplications.htm)，由应用自行协调。

## 原始候选的安装与维护

复用 [08dcf20 的正式候选](windows-setup-journey.md)及其中的签名内容。原型[固定工具和变体](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/src/managed-install.mjs)，[检查完整应用、原生模块和签名清单](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/src/install-slots.mjs)。换入六份文件会跳过这些条件，无法测到原型的实际行为。用整包单独复验。在线 ZIP 44.79 MiB，离线 ZIP 104.98 MiB，两者都包含控制器和完整 Node。离线包还携带一份相同的 Node。

在另一个断网 Sandbox 中，调用包内 `ivoraige-setup.exe --request`，使用原始离线目录和两个独立测试账户。数据目录里预放一份标记。此处只测维护协议，图形入口仍以[首窗实测](windows-setup-journey.md#分层定位)为准。

| 操作 | 当前用户 | 全机，管理员执行 |
| --- | --- | --- |
| 安装 Web，重开后再次提交首装 | 安装成功，能重新读到 Web，重复首装被拒 | 两种范围行为相同，均无系统卸载登记或根目录 `ivoraige.exe` |
| Web → 核心 → Web → 回退 | 切换成功，回到原先的核心目录，再改回 Web 成功 | 安装后修改、回退均被拒 |
| 翻转副本中 Web 归档一字节，再删活动版本的 `app.js` 并从原包修复 | 坏包被拒，活动版本不动。修复后文件摘要恢复，累计五个版本目录 | 跨会话维护检查先拒绝，未执行下载校验，页面未恢复 |
| 加入无关文件后卸载，移走它再试 | 首次拒绝，文件和应用均保留。移走后卸载成功，用户数据标记仍在 | 两次均被拒，程序仍在 |

通过原入口验证的修复和回退思路可以复用。程序识别、全机维护和历史目录回收需要改造。

## 工具与复验参数

| 路径 | 构建与操作 | 需要自己维护的部分 |
| --- | --- | --- |
| Inno Setup 7.1.1 x64 | `ISCC --no-ide-signtools`，`SetupArchitecture=x64`，`PrivilegesRequired=lowest` 加 `PrivilegesRequiredOverridesAllowed=dialog`。两个范围分别传 `/CURRENTUSER`、`/ALLUSERS`，路径用 `/DIR`。离线 LZMA2，在线使用 `external download extractarchive`、每包 SHA-256 和解压字节数。用 `/COMPONENTS="base"` 移除 Web，复选时用 `"base,web"` | 常规向导、目录、权限选择、卸载记录、开始菜单由引擎提供。约 60 行的样例仍要用 `[InstallDelete]` 逐个列出不再选用的文件。生产版需要按实际归属维护和恢复，不能直接在活动目录删除 |
| NSIS 3.13 | Unicode，`RequestExecutionLevel user`，zlib solid。离线 `File`，在线 `NSISdl` 从客体本地服务取 ZIP，经 Windows BCrypt SHA-256 核对后用系统 tar 展开。用 `/S /Scope=user /Action=install /D=绝对路径`，全机切换为已提升账户和 `machine` | 约 300 行中包括范围选择、注册表、下载校验、文件撤销和卸载。全机使用 `SetShellVarContext all`，尚需补提升交接、HTTPS、跨步骤恢复和组件维护 |
| WiX 5.0.2 + Burn | 用 `wix build -arch x64` 和同版 Bal 扩展。每个范围独立打包，基础和 Web 各一个嵌入 CAB 的 MSI。在线设置 `DownloadUrl`，离线内嵌。使用 `-quiet -norestart`，`ProbeDir` 传给两个 MSI 的 `INSTALLFOLDER`，`WithWeb` 控制 Web 包条件 | Burn 管下载缓存、组合和卸载，MSI 管各自组件、修复与回滚。要维护四个包、两种范围的产品身份、跨包选择和版本关系。这里的双范围拆分仅适用于本试验，[WiX 7 已支持运行时选范围](https://docs.firegiant.com/wix/whatsnew/configurable_scope_bundles/) |

[Inno 的购买说明](https://jrsoftware.org/inno-setup/purchase)请求商业用户付费，未强制购买。保留原版权声明和网址，修改版需明确标识。实验用的完整解包库另按 [7-Zip 许可](https://www.7-zip.org/faq.html)核对。若正式方案由原生组件处理归档，无须为这个样例引入解包 DLL。[NSIS](https://nsis.sourceforge.io/License) 的主体及所测 zlib 使用 zlib/libpng 许可，插件和其他压缩器分别核对。WiX [试验版本](https://www.nuget.org/packages/wix/5.0.2) 使用 MS-RL。当前 [WiX 7 条款](https://docs.firegiant.com/wix/osmf/)要求先接受相应 EULA，使用项目发布的二进制开展营收活动、年总营收达到 10,000 美元时有维护费及豁免条款。本次不据此推断项目需付费，也未采用旧版作正式依赖。

## 为什么这条路径符合首发

- Inno 可以从同一工程提供范围、目录、组件和系统卸载。编译器自带简体中文、繁体中文与英文资源。样例沿用内置向导、快捷方式和 Windows 登记，这几处额外代码最少。恢复必须单独处理，原地覆盖和 `[Run]` 均发生过会让用户误判的结果。
- NSIS 样例的引导程序最小，手写回退在预定故障处有效。让它满足本项目的中断恢复、两种权限、多语言和组件变更，还要继续扩充脚本或维护自定义插件。可以借鉴 [DSH 的目录替换](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/apps/desktop/scripts/installer-directories.nsh)，其[安装流程](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/apps/desktop/scripts/installer.nsh)的当前用户边界不能直接照搬。
- Burn/MSI 对多包登记、缓存修复和安装期回滚有实际优势。若采用，需要把文件组件、版本关系和维护写入全部交给 MSI，另处理应用进程、任务与启动后回退。当前已使用签名组件和运行协调，企业集中部署暂不在首发范围内。选择 Inno 加原生执行模块可让这一份组件清单直接服务安装和升级。耗时受测试客体影响，不用单次计时或许可费用单独排除 WiX。
- 保留原型有效的签名边界、修复、用户数据隔离和基础设置。新的引导程序不再携带旧安装器与 Node 控制器。

## 复验独立目录的故障点

源文件包括[原生探针](../../../../test/fixtures/windows-setup-probe.cpp)和[两版本定义](../../../../test/fixtures/windows-setup-switch.iss)。它们仅用于复验换代过程。每个版本只改变六字节标记。这次整理后的探针与三引擎对照的原始探针分别记录。摘要标识本次构建，不要求不同编译器和时间戳下生成相同字节。

| 保留源码的断网重测 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige.exe` | 159232 | `7d657def1b1bd460427e4e9a687f4682cd3380b7a8bded1ba506d275969f3906` |
| `offline-1.0.0.exe` | 30007249 | `2f2383d897e7bf1538e970a450b1c56c98af07f420f7e425d7dc2243d9e8446c` |
| `offline-1.0.1.exe` | 30006089 | `57c0ad047eeb67436f79d2d8a9524ce835a49177c5b979d023219ab47dd8ca92` |

从仓库根打开 Windows x64 的 MSVC 开发者 PowerShell。把 `$node` 指向可信的 Node 26.15.1 x64，`$web` 指向已构建的 Web 目录，`$iscc` 指向 Inno Setup 7.1.1 x64 的 ISCC.exe，三者均用绝对路径，`$dir` 指向全新试验目录。

~~~powershell
New-Item -ItemType Directory "$dir\base\app","$dir\base\runtime","$dir\web\app\web","$dir\upgrade" | Out-Null
Copy-Item test\fixtures\windows-setup-probe.cpp,test\fixtures\windows-setup-switch.iss $dir
Copy-Item -LiteralPath $node -Destination "$dir\base\runtime\node.exe"
foreach ($file in 'index.html','app.js','app.css') {
    Copy-Item -LiteralPath "$web\$file" -Destination "$dir\web\app\web"
}
[IO.File]::WriteAllText("$dir\base\app\version.txt", "1.0.0" + [char]10)
[IO.File]::WriteAllText("$dir\upgrade\version.txt", "1.0.1" + [char]10)
Set-Location -LiteralPath $dir
cl.exe /nologo /std:c++17 /MT /O1 /W4 /WX /EHsc /DUNICODE /D_UNICODE /utf-8 windows-setup-probe.cpp /Fe:base\ivoraige.exe /link /SUBSYSTEM:WINDOWS /INCREMENTAL:NO shell32.lib advapi32.lib
if ($LASTEXITCODE) { throw 'probe compilation failed' }
foreach ($v in '1.0.0','1.0.1') {
    & $iscc --no-ide-signtools --quiet --messages-jsonl "-DVersion=$v" windows-setup-switch.iss
    if ($LASTEXITCODE) { throw "compiler failed for $v" }
}
~~~

将 `out` 只读映射进干净的测试客体。普通用户以 `/CURRENTUSER` 安装，已提升账户以 `/ALLUSERS` 安装。同一范围的两次操作使用相同的含空格和中文的绝对路径 `$target`，参数为 `/VERYSILENT /SUPPRESSMSGBOXES /SP- /NORESTART /DIR="路径" /LOG="日志路径"`。先装 1.0.0，在根目录写一份程序不认识的文件。将 `$next` 指向客体中的 1.0.1 安装器，字符串 `$options` 包含上述参数和对应范围，使用新的日志名，执行以下步骤。

~~~powershell
$slot = [IO.Directory]::CreateDirectory("$target\versions\1.0.1")
$lock = [IO.FileStream]::new("$($slot.FullName)\ivoraige.exe",
    [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read,
    4096, [IO.FileOptions]::DeleteOnClose)
try {
    $p = Start-Process $next -ArgumentList ($options + ' /NOCLOSEAPPLICATIONS') -Wait -PassThru
    $p.ExitCode
} finally {
    $lock.Dispose()
}
~~~

核对日志已写到新版入口及对应错误。只出现脚本异常或通用失败不能算有效注入。读取对应范围 `Software\IvoraigeProbeInnoSwitch\ActiveVersion` 和卸载登记 `IvoraigeProbeInnoSwitch_is1`。用普通账户启动 `versions\<活动版本>\ivoraige.exe`，唯一参数是全新 JSON 文件的绝对路径。检查 `integrity=8192`、`elevated=0`、`node=0` 和 `web=true`。释放锁后正常重试，再通过相同范围的系统卸载记录移除，比较两个版本的文件、登记和额外文件。
