# Windows x64 安装、使用与维护联验

[成品验收](../validation/desktop.md#windows-product) · [工作包](../work-packages.md#状态与证据) · [安装指南](../../0.1.0/installation-guide.md)

[原离线安装故障](windows-setup-journey.md)的复测从资源管理器双击 EXE 开始。首装、托盘找回、运行中调整组件、系统卸载和保留数据重装共用一台 Windows 11 Sandbox。其余场景各用新的隔离环境。此页记录测试构建能证明的结果，首发仍暂停。

## 复测文件

2026-12-27 从 [7dae604](https://github.com/KongouAirlines/ivoraige/tree/7dae6045eb37cc440e7455f0dd36abe93050450c) 串行构建。用[双版本工具](../../../../test/native/windows-update-channel.mjs)生成一次性测试签名和回环地址，复测步骤见[更新记录](windows-update-channel.md#按实际入口复验)。0.1.1 仅供演练，业务源码不变。两个版本的桌面文件均为 9,133,568 字节，SHA-256 为 `01be7d5ace34daa54936a2b5a4a34d30614affbff28f0799dfbfbf36304db359`。重新构建的测试签名会不同。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige-0.1.0-windows-x64-online.exe` | 11,903,614 | `d8d3681260f85457972b675b8e792eabb23cfd01592d8ba5f7055781e326fc6e` |
| `ivoraige-0.1.0-windows-x64-offline.exe` | 365,840,979 | `badad8eefe7ef680ec60942e0d6f7266bbac283f5260f2526d71f7fd9e78c902` |
| `ivoraige-0.1.0-windows-x64-channel.tar` | 61,199,872 | `951e1037ab2a90b43601bd9e3e454ef0113585b4ea8807f9825e8e3e9d62733a` |
| `ivoraige-0.1.1-windows-x64-online.exe` | 11,903,717 | `01fdd2808c5e261e0e420a7bcfb0cd8145f5393406aff42e602758e1cda4f140` |
| `ivoraige-0.1.1-windows-x64-offline.exe` | 365,840,998 | `b3cd9dd1b68ca483bd7a42ded41c741552682c356ea186dc34184cd88f5491df` |
| `ivoraige-0.1.1-windows-x64-channel.tar` | 61,199,872 | `d1d825b88934b3caeb530ba59665333162a9aa9d5327c279f5a847541dd98e5a` |
| `ivoraige-0.1.0-win32-x64.zip` | 51,670,994 | `940d9b1cabccfd5aa99f9b26147f76e567497f4f955ee4fdfa25ca6ea633d952` |
| `ivoraige-0.1.0.tgz` | 2,945,779 | `630d3a92c849f325b7455331bd03d838a57745d07dfb010d77dbef4fd33da67d` |

## 从首次双击到重装

1. 空白资料目录，断网，144 DPI。用[首装探针](../../../../test/native/windows-setup-first.ps1)的 `-Explorer -Language zh -Screenshots` 操作中文向导。默认装当前用户的桌面和托盘，Web 未选，显示 171.9 MiB 和零下载。截图能读出选项和完成页。选好快捷方式后，向导退出前未启动工作台。
2. 点击「完成」后桌面出现，WebView2 已存在。跳过设置，确认能新建项目。关闭窗口后原托盘仍在，点击真实托盘菜单可再打开已配对的页面。换下载目录再次双击同一 EXE，向导识别当前用户的 0.1.0。移除桌面后只有图标，未启动设置窗、桌面或 Node。再双击加回桌面，可重开工作台。

3. 通过托盘完整退出，用安装目录里的 `ivoraige-cli.exe plugins install babeldoc --file` 选择[同一份离线插件包](windows-plugin-delivery.md#复测所需的文件)。安装完成后，`plugins list` 报告已就绪。按[样本步骤](../../../../test/native/windows-plugin-delivery.mjs)使用默认资料目录，导入单页 PDF、录入并接受“样本保持稳定。”、导出 PDF 并记录快照。随后用开始菜单快捷方式打开工作台。
4. 打开 Windows 设置的「安装的应用」，找到带图标的「ivoraige (仅当前用户)」、版本 0.1.0、KongouAirlines 和 172 MB。菜单有「修改」和「卸载」。选择卸载时桌面、托盘、Node 都在运行。确认后正常退出，程序目录、安装登记、卸载登记、开始菜单及桌面入口均不存在。
5. 用同一离线 EXE 走英文可见向导。首装探针要求资料目录为空，本次在沙盒内改为必须保留原资料，其余流程相同。回退选择仅 CLI 后显示 147.4 MiB，恢复推荐组合后可开窗和从托盘找回。插件已就绪，取回的源文件与原件逐字节相同。首次导出 161,443 字节，按旧快照重导 161,444 字节。`pdftotext -enc UTF-8` 的输出一致，`pdftoppm -r 144` 渲染的一页均为 1224 × 1584，PPM 文件 SHA-256 同为 `41c04e397faa7800085ec55aa817f785358093e1b011f5aea14fb86c3bf4a335`。

6. 工作台停用插件，CLI 仍可把一段 Markdown 导入项目。工作台移除插件并完整退出重开后，CLI 挂接现有后台导出同一快照，退出 2，未写文件，只报 `Host control request failed`。从插件页选择原 TAR，重启后同一快照可以重导。此缺陷的修复改用导入时可用的输出格式区分缺件与未知格式，仍只通过宿主传递受限原因。见[输出选择](../../../../src/outputs.mjs)及[挂接实测](../../../../test/host-owner-integration.test.mjs)。

## 真实入口的差异

### 脚本不必等常驻应用退出

在[前一构建](https://github.com/KongouAirlines/ivoraige/commit/7b089272a628238088dd99194113ada0211a036f)，以重定向两路输出的方式运行 `ivoraige.exe`。启动器成功退出后，`--tray-only` 和 `--settings` 冷启仍占用两路管道，关闭设置无效，退出托盘才结束。未安装托盘时，桌面窗口关闭 3 秒后两路仍未结束，退出宿主才释放。

在同一客体的副本中更换[图形启动器](../../../../installer/src/launch.rs)，在分派前取消原标准句柄的继承标志。托盘驻留、基础设置打开时两路均能结束。仅桌面时，启动器返回后首次采样（57 ms）两路均已结束，窗口和宿主仍在。保留[驻留时检查管道](../../../../test/native/windows-installed-lifecycle.ps1)和[短命令双向字节、退出码及 MCP 配置](../../../../test/native/windows-installed-entries.mjs)，它们能发现不同的故障。


## 回归取舍与发布边界

- 退役预览窗口、旧 ZIP 安装控制器和相应的无头回归。去掉改写夹具源码的子进程与外部样本的特殊 Git 配置排列。保留真实文件、重定向流、跨会话占用、草稿与用户数据保护。详见[维护取舍](../maintenance-review.md#tests)。
- [桌面和基础设置告知](../../../../scripts/windows-notices.mjs)各按实际依赖产生，另有安装器、Inno、Node 和 pnpm 材料。桌面内含静态 WebView2 Loader，见[版本、来源与条款](../../../../THIRD_PARTY.md)。仍需逐项核对 pnpm 内嵌代码的告知、对应源码与重建材料。PDF 插件单独审计 [BabelDOC 和 PyMuPDF 实际带入的不同 MuPDF 版本](windows-pdf-component.md)及[模型和字体](../pdf-distribution-closure.md)。
- 沙盒账户具备全机安装能力，令牌不分拆。程序与桌面 Shell 的用户和登录会话一致。标准账户跨凭据提权、拒绝 UAC、真实第二用户会话、重启登录、带互联网来源标记的下载、缺少 WebView2 时的真实授权及安装、公共 HTTPS 和正式签名文件未在此轮验证。此处的版本切换不能证明跨真实业务版本的数据迁移。
