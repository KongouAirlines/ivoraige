# Windows x64 安装版的更新与回退

对应 [D05 和 Q04](../work-packages.md#状态与证据) 的[第 09 步](../rollout.md)。测试使用一个进程内生成的临时 Ed25519 密钥，两个版本共用同一个回环站点。测试版 0.1.1 只改变版本元数据并重编译启动器和维护程序。两次使用相同的业务源码、桌面、托盘、Node 和微软 WebView2 输入，分别构建安装器与签名归档。文件摘要标识此批测试件，不能用于验证正式发布。

| 版本 | 文件 | 字节 | SHA-256 |
| --- | --- | ---: | --- |
| 0.1.0 | 在线 EXE | 11,907,683 | `2c30587765995563cfc877b50d080eb8fa0061706880cc9d47d29b4ebc816524` |
| 0.1.0 | 离线 EXE | 362,757,568 | `7ffb7f63a963bf30ae4af712907496131c4b58927e99f3376d0809cc96377ccb` |
| 0.1.0 | 频道 TAR | 58,111,488 | `74d0be7ef363992785cf8d4dd8d8739f4d4a64eab53532bd2e6069c17f556d36` |
| 0.1.1 | 在线 EXE | 11,907,742 | `4af84e37308106fa49bc333f79226d0619d62ca1432325f3a899b2055a750abe` |
| 0.1.1 | 离线 EXE | 362,757,487 | `c8e60423b7d867a9b0b39907d31ff58da43831f8d5251403ce76fd46442bf768` |
| 0.1.1 | 频道 TAR | 58,111,488 | `8c53352237a0681eee6bf9f105bcf019d6f60ec76ef0beb20fad661a9fff4d90` |

## 更新的边界

- [候选构建](../../../../scripts/build-release.mjs)从同一批签名组件生成两个安装器。频道归档只收录两个已签名的 JSON 和程序压缩包。线上部署另取同批在线 EXE 和两份签名证据。验签、暂存、部署后探测、续期及脚本用法见[维护手册](../../../../installer/README.md#github-release-and-pages-update-channel-operation)。
- 检查只读 `update.json`。下载时核对 `current.json`，按安装记录选择程序。应用把已下载的 EXE 及当前修订号交给向导。安装前再次核对待执行程序，维护时边解包边核对组件。应用无权决定写入目录、切换版本或改动系统登记。工作台和托盘共用按用户及安装 ID 隔离的队列。没有为检查更新增加常驻 Node 进程。
- 仅普通工作台启动接受个人自动安装偏好。登录、指定入口或数据目录、仅托盘、仅命令行和全机安装不自动切换。维护过程中仍按[退出与中断恢复](windows-maintenance.md)处理任务和编辑占用。队列交接只说明已发起安装，最终核对安装记录、程序文件和 Windows 登记。
- 保留上一个程序及其原始签名清单。回退重新检查本次选择的全部文件。已在本机安装过的旧版本可以在原清单过期后恢复。在线取得的新内容必须在有效期内。恢复完成后保留较新的启动和维护入口，暂停自动装回刚撤销的版本。用户插件、数据和共享 WebView2 不参与程序回退。

## 按实际入口复验

按[构建前提](../../../../installer/README.md#windows-x64-component-inputs)准备 Windows x64 发行目录、桌面与托盘、设置程序及其许可、启动器和维护程序。在仓库根目录操作。下列路径需要使用新的输出目录。

~~~powershell
$pair = 'evaluation\runs\update-pair'
node test/native/windows-update-channel.mjs --output $pair --compiler $iscc --webview2 $webView2 --bin $bin --desktop desktop\target\release\ivoraige-desktop.exe
~~~

[构建脚本](../../../../test/native/windows-update-channel.mjs)从经过验证的频道 TAR 和在线 EXE 生成 `$pair\update`。在两个全新的断网 Windows Sandbox 中各跑一条命令。将该目录只读映射到 `C:\Input\update`，将 [测试脚本](../../../../test/native/windows-setup-update.ps1)、`windows-workbench.ps1` 和 `setup-journey-windows.cs` 放在同一只读输入目录的上一级。客体以 Windows PowerShell 5.1 运行，保持交互桌面。仅将专用结果目录映射为可写。先在各自客体内把 `C:\Input\update` 复制到 `C:\update`。客体需要预装可用的 WebView2，测试不代用户接受微软条款。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-update.ps1 -Kit C:\update -Output C:\Results\updates
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-update.ps1 -Kit C:\update -Output C:\Results\updates -Automatic
~~~

每次都检查 `updates\update.json` 的 `success`、请求顺序和实际启用的程序。安装器短暂的进程可能在脚本开始观察前退出。判断提交时要求原安装 ID 获得新修订、登记不再等待写入、事务日志消失、程序版本与所选入口匹配。

## 结果与限制

- Windows Sandbox 26100，Web 路径先装 Web 和托盘，再主动删除托盘。CLI 检查能拒绝过期的通知和清单，同长度改动的在线 EXE 无法进入就绪队列。成功请求顺序为清单、安装器、运行时、核心、页面。关闭回环站后才执行 `update install --silent`。应用、Windows 显示版本、稳定入口和维护程序升到 0.1.1，两个安装范围和组件选项未混用。
- 改动旧版许可文件一个字节后从已登记的维护程序回退，返回 7 并保留当前修订。恢复原文件，断网回到 0.1.0，启动器和维护程序保持 0.1.1。再用新版离线 EXE 升级成功。首次安装、升级、回退和再次升级后检查更新偏好均保持一致，已移除的入口未恢复。换版后首次查询收回旧下载。卸载清除两个程序版本、登记与队列，额外放入的标记文件被保留。临时卸载器需要在原启动进程退出后清理，测试按最终目录断言。
- 自动路径选桌面和托盘，开启下载和下次安装。关闭站点后打开开始菜单快捷方式。已登记的版本为 0.1.1，桌面和托盘都从新目录启动。通过 UI Automation 确认配对后的工作台出现“新建项目”入口。显式选择桌面、不安装托盘的另一批次也通过。
- 个人版 0.1.1 运行时，同一沙盒另装全机仅 CLI 版 0.1.0。对全机 CLI 执行 `update install --silent` 和 `update nextStart-on` 均返回 `INVALID_ARGUMENT`。以管理员身份执行新版完整 EXE 的 `/ALLUSERS /ACTION=update`。旧版安装器尝试修复被拒绝且修订不变，已登记的管理器执行 `/ACTION=rollback` 成功。全机卸载后个人版仍为 0.1.1。
- 完整候选构建命令的 `--test-port 19876` 路径、独立验包以及本批在线、离线和频道文件逐项验签通过。JS 和托盘桥接测试通过 1,480 项、跳过 17 项，另测更新、发行与 Pages 策略。原生启动器 14 项、维护程序 17 项通过。另给原生解包用例提供实际构建输入，成功暂存 3,225 个文件。

尚未执行正式签名、创建标签、公开部署、实际 GitHub Pages 回读或公网下载。全机静默更新拒绝与交互授权分流有自动化覆盖。干净虚拟机中的跨账户 UAC、两名真实交互用户、重启、自定义域名与正式成品仍按[成品矩阵](../validation/desktop.md#windows-product)验收。本轮验证程序交付和恢复，跨版本业务数据升级及回读需要独立样本。
