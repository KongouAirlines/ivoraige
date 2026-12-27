# 0.1.0 安装与首次启动

ivoraige 正在准备首发。目前可从[公开源码](https://github.com/KongouAirlines/ivoraige)运行。尚无官方安装包、便携包或 npm 包可下载，官方在线安装、更新和插件下载服务也未开通。下文的成品操作适用于已取得的可信本地构建。

[Windows 安装与便携入口](#windows-安装与便携入口) · [从源码启动](#从源码启动) · [本地 npm 包](#自行构建本地-npm-包) · [备份与更新](#数据与更新)

## Windows 安装与便携入口

| 方式 | 如何打开 | 适用情况 |
| --- | --- | --- |
| Windows x64 安装版 | 开始菜单或安装目录中的 `ivoraige.exe` | 选择桌面、Web 和托盘，使用 Windows 的修改和卸载功能 |
| 仅命令行安装 | 在安装目录运行 `.\ivoraige-cli.exe help` | 不需要图形入口，仍可使用 CLI 和 [MCP](mcp-guide.md) |
| Windows x64 便携 ZIP | 完整解压到新目录，运行 `ivoraige.cmd` 打开浏览器 | 自带 Node.js，无需安装。`ivoraige.cmd help` 显示命令，`ivoraige.cmd serve` 只启动后台 |

### 安装与选项

1. 双击完整离线 EXE。在线 EXE 需要对应构建的下载服务。默认仅为当前用户安装，选「所有用户」需要管理员授权。选择本机固定磁盘上的新目录或空目录。
2. 完整版默认选中桌面和托盘。需要从浏览器访问时另选 Web。桌面可单独运行，取消全部可选项即只装命令行。PDF 通过插件提供。
3. 只有桌面需要 WebView2。系统缺少可用运行时时，完整离线包可提供安装程序。阅读微软条款后自行决定是否安装，也可返回取消桌面。微软会更新此共享组件，可能接收诊断及安全检查数据，详见[微软隐私声明](https://aka.ms/privacy)。
4. 有图形入口时默认添加开始菜单项。桌面快捷方式、命令行 PATH 和当前用户登录启动均按需勾选。登录启动需要托盘。确认目录、选项和空间后安装。勾选「启动 ivoraige」后，应用会在点「完成」并退出向导后启动。取消勾选即可只安装。

命令行和 MCP 客户端可一直指向安装目录中的 `ivoraige-cli.exe`。添加 PATH 后，在新终端输入 `ivoraige` 即可使用命令行。便携版和 npm 包不包含桌面和托盘，已有配套程序时见[源码和便携版的图形入口](../0.1.x/host-control-guide.md#windows-desktop-preview)。

### 修改、修复和卸载

在 Windows「已安装的应用」中选择对应范围的 ivoraige，点「修改」。也可从托盘选择「修改或修复安装…」，或重开完整离线 EXE 并选择原范围。已有安装沿用原目录。

- 要增减入口或更改快捷方式，选「修改」。同版本且本地文件完好时，可离线移除入口或改快捷方式。添加入口需要相应文件。
- 入口损坏或缺文件时选「修复」。断网、原版下载不可用或回退后，请使用与当前程序版本和组件匹配的完整离线 EXE。
- 维护前请保存编辑，关闭浏览器工作台标签，等待任务结束。提示占用时请其他会话的使用者也退出，再重试。操作中断后重开原范围的向导，切勿自行删除登记或程序文件。
- 需要移除程序时，在「已安装的应用」中选择「卸载」。个人项目、设置、用户插件和共享的 WebView2 会保留。

## 仅托盘的基础设置

只选托盘时，首次主动打开会显示图标和基础设置。登录启动和 `ivoraige.exe --tray-only` 只按相应启动选项运行，不弹出首次设置。以后可右键单击图标，选择「基础设置…」。

- 不启动后台也能改启动和登录选项。需要配置服务时点「启动后台并继续」。状态未知时先「刷新状态」，重启后仍未恢复可选「检查并启动后台」。若权限不足或目录不符，请检查所用账户和数据目录。
- 可选择已有服务或通过预设新增连接。点「完成设置」保存。若密钥未保存，在「继续设置」中按短编号找回该连接，核对地址再补录。自定义地址和共享凭据请在服务管理中处理。
- 试译前核对文本和服务。停止等待或结果不明时，先「读取原任务结果」或使用已有编号查询，避免重复提交。关闭设置或退出托盘不会停止已经运行的后台。

## 数据与更新

### 默认数据目录

| 系统 | 当前用户的数据位置 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\ivoraige` |
| Linux、macOS | `$XDG_DATA_HOME/ivoraige`，未设置时为 `~/.local/share/ivoraige` |

也可用 `IVORAIGE_DATA_DIR` 指定独立的绝对路径。同一账户下的不同程序副本默认使用同一份数据。试用另一版本前请先备份。

### 备份、更新和回退

**备份前请保存工作并停止后台。** 完整备份数据目录，包括数据库、PDF 原件、修订、快照、设置、凭据和插件。另行指定的存储或设置目录也要备份。备份含有个人内容和密钥，请限制访问。

- **离线升级**。用新版完整 EXE 选择原安装范围，确认保留的组件。源码和便携版在新目录准备新版，退出旧程序后使用原数据目录。升级系统 Node.js 不会替换便携包自带的运行时。
- **在线更新**仅适用于已配置可用更新源的 Windows 安装版。可用工作台、托盘，或在安装目录依次运行 `.\ivoraige-cli.exe update check`、`.\ivoraige-cli.exe update download`、`.\ivoraige-cli.exe update install`。最后一步打开向导。结束后用 `.\ivoraige-cli.exe update status` 核对版本。下载损坏时选「重新下载更新」。已完整下载且未过期时可沿用原选项离线安装，新增入口可能需要联网。
- **自动更新**默认只启用提醒。自动下载和下次启动安装分别开启。后者仅在当前用户安装且通过普通快捷方式打开工作台时生效。全机变更仍需管理员授权。
- **回退**。在「已安装的应用」中点「修改」。保留的上一版完整且支持当前组件时，可离线退回。维护程序和启动器保留新版。项目、设置和插件不会降级，旧版未必能读取新版数据。

## 可选 PDF

在工作台打开「插件 → BabelDOC → 选择 TAR 插件包 → 从本地包安装」。Windows 完整离线 EXE 不含 PDF 引擎，需另行取得可信、与本机平台匹配的 `.tar` 文件。

看到「安装已准备好，重启后生效」时，保存工作并等待任务结束。通过托盘「退出 ivoraige…」或在启动后台的终端按 `Ctrl+C`，再重新打开程序。在插件详情确认「已就绪」。更多操作见 [PDF 使用指南](pdf-guide.md)。

<a id="offline-independent-source-plugins"></a>

## 离线独立来源插件

插件以你的账户权限运行。Windows 安装版和便携版自带插件包工具。命令行可以直接安装可信 TAR，无需解压或移动程序目录中的文件。

```sh
ivoraige plugins install babeldoc --file "D:/Downloads/ivoraige-babeldoc.tar"
ivoraige plugins list
```

把示例路径换成实际文件。命令自行启动后台时，会在退出后报告是否已应用。连接常驻后台时，只等到准备完成。请先完整退出再运行 `plugins list`。使用单独的数据库或设置目录时，请沿用相同的 `--store` 和 `--settings-dir`。

已有完整插件清单和同目录的适配器、引擎、资源归档时，`--file` 也可指向 `components-manifest.json`。只有引擎和资源的旧组件包不能替代独立插件。MinerU 另需本地引擎和模型，见 [MinerU 实验插件](pdf-guide.md#mineru-pdf)。

## 从源码启动

### 环境要求

准备 Git、npm 和 Node.js **26.15.1**。支持范围为 `>=24.24.0 <25 || >=26.15.1 <27`，Node 24 仅保留兼容。Windows x64 构建还需要 MSVC C++ x64 和 Windows SDK，详见[开发指南](development-guide.md)。处理 TXT 和 Markdown 无需 Python。

### 启动步骤

在源码根目录运行以下命令。首次准备依赖和 DSH 需要联网。

```sh
npm ci
npm run setup:dsh
npm run build
npm start
```

浏览器会打开并配对本机工作台。若没有打开，先确认当前会话可启动浏览器，再从同一份程序重新打开。使用完毕后在运行服务的终端按 `Ctrl+C`。

可以先跳过模型设置。[导入 TXT 或 Markdown](workbench-guide.md)，手工填写并接受译文，即可导出 Markdown 或 JSON。使用机器翻译前请核对[服务地址和凭据](settings-guide.md)。**在线服务会收到提交的文本，试译也可能按供应商规则计费。** 导出已接受的译文不会再次请求翻译。

## 自行构建本地 npm 包

在已执行 `npm ci` 和 `npm run setup:dsh` 的源码目录运行 `npm run pack:npm -- <输出目录>`。如需支持 Windows，请在 Windows x64 上打包。macOS 和 Linux 构建的包仅限这两个平台。

把本地包放入有 `package.json` 的项目目录。若在空目录试用，先运行 `npm init -y`，避免 npm 将包安装到上级项目。安装依赖需要受支持的 Node.js 和网络连接，无需再次准备 DSH。

```sh
npm install ./ivoraige-0.1.0.tgz
./node_modules/.bin/ivoraige web
```

Windows PowerShell 使用 `.\node_modules\.bin\ivoraige.cmd web`。全局安装后使用 `ivoraige web`，不带参数只显示帮助。`ivoraige serve` 仅启动后台。浏览器没有打开或配对过期时，保持后台终端运行，另开终端执行 `ivoraige web`。若启动时指定了 `--store FILE`，两次使用同一文件。

## 从命令行直接翻译

以下示例使用 PATH 中的命令。也可换成上文对应的命令行入口。运行 `ivoraige setup` 选择语言、方向和服务。回车保留显示值，`/back` 返回，`/skip` 跳过。先核对服务地址，按提示输入密钥，不要把密钥写在命令行里。需要补录密钥时，重新运行设置并选择「继续设置」。

```sh
ivoraige text "The afternoon train leaves at three."
ivoraige text "下午三点发车。" --from zh-CN --to en
ivoraige text < input.txt > translated.txt
```

重定向示例适用于 cmd 或 POSIX shell。单次接收最多 7 MiB 的 UTF-8 文本。原文和任务保存在当前数据目录，全部段落完成后才输出译文。连接已有后台时，大段原文会临时写入当前用户的私有目录，导入结束后清除。

部分失败时按错误提示补译。等待中断或断线时，先用 `ivoraige task ID` 查询，再用 `ivoraige text --task ID` 等待或读取原任务结果。这条命令不会重新提交翻译。使用自定义存储时沿用 `--store FILE`。
