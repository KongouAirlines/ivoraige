# 0.1.0 安装与首次启动

目前从源码运行。2026-10-19 已撤下 `v0.1.0`、`v0.1.0-dev.0` 的 Release 和附件，预构建安装包延后提供；提交历史保留。[源码仓库](https://github.com/KongouAirlines/ivoraige)现已公开，可直接检出源码。

## 从源码启动

### 环境要求

- **Node.js 与 npm**：默认使用 Node.js **26.15.1**（`.node-version`）和 npm。Node 24 仅保留兼容，运行时支持范围仍为 `>=24.24.0 <25 || >=26.15.1 <27`。源码运行可使用这两个受支持主版本内更新的稳定补丁版；Node 25 和未来主版本暂不在支持范围内。
- **Git**：用于取得固定版本的 DSH 运行时源码。
- **Windows x64 源码检出**：`npm run build` 需要 MSVC C++ x64 工具和 Windows SDK。具体工具链、固定 Node 构建输入和缓存见[开发指南](development-guide.md)。
- **Python**：TXT／Markdown 工作流**不需要** Python。

### 启动步骤

检出仓库后，在根目录依次运行：

```sh
npm ci
npm run setup:dsh
npm run build
npm start
```

1. 启动后浏览器会自动打开工作台；启动器会为浏览器配对。若未能打开，请在可启动浏览器的会话中重新运行启动器。
2. 首次体验可跳过模型设置：导入 TXT／Markdown，人工录入并接受译文，即可导出 MD／JSON。
3. 需要机器翻译时，按[设置指南](settings-guide.md)配置模型和凭据。在线模型会接收待译文本，并按供应商规则计费。
4. 退出服务时在终端按 `Ctrl+C`。

### 默认数据目录

用户数据默认与源码目录分开保存：

- **Windows**：`%LOCALAPPDATA%\ivoraige`
- **Linux / macOS**：`$XDG_DATA_HOME/ivoraige`（未设置时为 `~/.local/share/ivoraige`）
- 可通过环境变量 `IVORAIGE_DATA_DIR` 指定数据目录；更多运行方式见[开发指南](development-guide.md)。

## 可选 PDF

旧 `v0.1.0-dev.0` Release 已撤下，不再是默认组件源。没有官方公开安装包时，插件详情不会提供在线安装。

- **Windows 开发环境准备**：需要处理 PDF 时，按 [PDF 开发参考](pdf-development.md)准备 Windows x64 环境并带 `--pdf-config` 启动。该路径需要 `uv`、Python 依赖及首次联网下载的字体和模型资源。
- **复用已有组件或本地清单**：本机已安装的组件仍可继续使用，启动时不会查询远端版本。持有配套 `components-manifest.json` 和两个归档的用户，可在「插件 → BabelDOC」选择本地清单安装；安装过程会校验文件尺寸、摘要及解压路径，完成后重启生效。具体操作见 [PDF 使用指南](pdf-guide.md)。
- **自定义组件源**：组件下载服务支持其他符合清单格式的来源。可通过 `IVORAIGE_COMPONENTS_REPOSITORY=owner/repo` 和 `IVORAIGE_RELEASE_TAG` 指定源；仅允许公开源匿名读取；无法公开访问的组件请使用本地清单安装。授权错误、限流及下载中断可在处理后重新发起；失败不会替换已选组件，下载不支持断点续传。

## 自行构建本地 npm 包

完成源码依赖与 DSH 准备后，可运行 `npm run pack:npm -- <输出目录>` 生成本地安装包 `ivoraige-0.1.0.tgz`（这是本机构建产物，不是官方下载附件）。需要在 Windows 上安装时，请在 Windows x64 上打包。macOS 和 Linux 构建的本地 npm 包仅面向这两个平台。将适合本机平台的 tarball 放入新的程序目录后执行。

```sh
npm install ./ivoraige-0.1.0.tgz
./node_modules/.bin/ivoraige web
```

该包内置构建后的应用和指南；需要上述受支持版本的 Node.js，安装时联网取得 npm 依赖，无需再次运行 `setup:dsh`。它不包含独立 PDF 运行时。Windows PowerShell 使用 `.\node_modules\.bin\ivoraige.cmd web`。全局安装时直接运行 `ivoraige web`。打开前会检查首页、脚本和样式是否齐全。缺件时请修复当前安装。无参数只显示帮助。需要指定数据目录时可用 `ivoraige web --data-dir <目录>`。

`ivoraige serve` 只启动本机后台并打印地址。在另一个终端运行同一安装的 `ivoraige web` 完成一次性配对。若启动时指定了 `--store <文件>`，请在两条命令中指定同一文件。浏览器没有打开或配对过期时，保留后台，重新执行 `web`。启动后台的终端需要保持运行，按 Ctrl+C 可停止。

面向 Windows 的 npm 包包含 `dist/host/win32-x64/ivoraige.node`。Windows x64 便携 ZIP 将同一模块放在 `app/dist/host/win32-x64/ivoraige.node`，并自带 Node 和应用依赖。安装并运行这两种 Windows 产物无需 PowerShell 5.1、PowerShell 7 或本机编译。针对无 PowerShell 的干净 Windows 镜像，仍须随实际发行成品验收。

Windows x64 的两个包都带启动脚本。CLI 和后台可以单独使用。如已另行取得匹配的托盘或桌面程序，请先核实它的来源和版本，再按[选装入口](../0.1.x/host-control-guide.md#optional-windows-entries)传入程序路径。核心包没有内置这两个 EXE，也不会在本机查找 Cargo 或替你编译窗口。桌面需要 WebView2 和同版工作台资源。

## Windows 安装与便携入口

本地构建的[单文件向导](../../../installer/README.md)分在线和完整离线两种。默认只为当前用户安装，选「所有用户」需管理员授权。确认目录后选桌面、Web、托盘，可只保留命令行。完整包默认选中桌面和托盘。开始菜单默认开启，桌面快捷方式、登录启动和 PATH 按需添加。仅当选择桌面且运行时缺失时才需处理 WebView2。点「完成」后向导退出，再按勾选结果打开应用。

从开始菜单或安装目录的 `ivoraige.exe` 打开工作台。命令行和 MCP 客户端使用 `ivoraige-cli.exe`。卸载时在 Windows「已安装的应用」中选择对应范围的 ivoraige，设置和个人数据会保留。选择「修改」可更改组件、快捷方式或修复程序。当维护程序与当前程序版本相同且文件完好时，更改快捷方式或移除入口可以直接复用本地文件。缺少原版在线文件、回退后需要修改或修复旧版时，请打开该版本的完整离线 EXE。升级请打开新版完整包并选原来的范围。旧 Slint 预览版的 `ivoraige-setup.exe` 不管理新版目录。

便携 ZIP 解压后运行 `ivoraige.cmd` 会打开浏览器。使用 `ivoraige.cmd help` 查看帮助，`ivoraige.cmd serve` 只启动后台。安装包与便携包可独立使用，未选择的组件需主动添加。

## 仅托盘的基础设置

受管安装没有工作台时，首次主动打开会先显示托盘图标，并按需打开原生基础设置。登录自启、脚本启动参数和明确的 `--tray-only` 不显示这次提示。以后可右键单击托盘图标，选择「基础设置…」。

- 不启动后台也能改启动和登录选项。确认后台未启动时，可点「启动后台并继续」。状态未知时先刷新。
- 系统重启后若原后台没有正常退出，已开启「同时启动后台」的托盘会先核实原管道确实不存在、数据目录可独占写入，再尝试启动。单纯刷新状态不拉起后台。
- 如果只开了托盘，重启后状态仍未知，可右键点击托盘图标，选择「检查并启动后台」。这次启动会核对原后台的管道和写锁，不改变已保存的启动选项。再用 `ivoraige-cli.exe host observe --json` 检查。若仍提示权限不足或目录不匹配，请先核对用户和路径，保留登记文件及数据。
- 可保留原服务、选择已保存的服务、将哔哩哔哩 Index-Translate 设为默认，或用预设添加连接。点「完成设置」保存。「稍后设置」放弃本次未确认的输入。
- 新建预设连接后保存密钥失败时，在服务列表选择「继续设置」和对应的短编号。核对模型与预设地址，再补录密钥并点「完成设置」。本机 Ollama 可留空。自定义地址和共享密钥请在服务管理中核对。
- 保存后点「试译示例」查看原句和服务，再点「翻译」。停止等待后点「读取原任务结果」。看到「尚未确认请求是否送达」时，可按这个号码查询，后台可能还没有收到请求。如果只收到导入号或还没有任务号，先按窗口提示查看任务。关闭设置窗口会释放它自己的进程，已在运行的后台继续运行。

## 从命令行直接翻译

在交互终端运行 `ivoraige setup`，确认当前目录、语言、方向和默认服务。按回车保留显示值，`/back` 返回，`/skip` 跳过。可以只保存语言，稍后再次运行补选服务。选择已有服务会复用配置。选择新增预设时，按提示输入模型 ID 和密钥。密钥输入隐藏，不要写在命令行里。确认保存后才会询问是否试译，按回车跳过。试译与普通文本一样保存在本机，失败后已保存的设置仍然有效。

无参数命令显示简明帮助，`ivoraige help` 列出完整命令。管道和脚本可用 `ivoraige settings` 查看配置，用 `ivoraige settings --set JSON` 更新，详见[设置指南](settings-guide.md)。以下示例使用已安装的命令，本地 npm 安装和 Windows 受管安装请替换为上文对应的入口。

```sh
ivoraige text "The afternoon train leaves at three."
ivoraige text "下午三点发车。" --from zh-CN --to en
ivoraige text < input.txt > translated.txt
```

若连接已保存、默认服务仍显示「未选择」，重新运行 `ivoraige setup`，按服务名、模型、地址和短编号找到原连接。免密服务可直接选择。对于缺少密钥的预设，选择「继续设置」，核对地址后补录密钥并确认。保存失败不会自动重发密钥。另一窗口已改动连接时重新核对设置。自定义地址和共用凭据请在服务管理中处理。

给一段参数或从管道输入最多 7 MiB 的 UTF-8 文本。省略语言时使用已保存的方向，覆盖只对本次生效。原文和任务保存在当前数据目录。只在全部段落处理完成后输出译文。附加已有后台时，大段原文会临时写到当前用户的私有目录，导入结束后清除。部分失败时按标准错误给出的命令补译，成功部分不会重复提交。

等待中断或刚发送就断线时，先用 `ivoraige task ID` 查看原任务，再用 `ivoraige text --task ID` 读取完整结果。这条命令可以等待运行中的直接翻译任务，不会发起新翻译。使用自定义存储时沿用同一 `--store FILE`。如果启动命令的终端仍在前台运行后台服务，另开终端执行上述命令。

## 数据与更新

- **完整备份**：正常退出程序后备份完整数据目录，包括 SQLite 数据库、PDF 原件、修订、快照、设置、凭据和组件。
- **Windows 向导安装版**可以在工作台、托盘或命令行检查更新。以命令行为例，运行 `ivoraige-cli.exe update check`，有新版时运行 `ivoraige-cli.exe update download`，再运行 `ivoraige-cli.exe update install`。最后一步会打开安装向导。结束后用 `ivoraige-cli.exe update status` 核对版本。程序沿用原先选择的入口。新增入口时，向导只补下缺少的组件。下载文件损坏时，联网选择「重新下载更新」或再次运行 `ivoraige-cli.exe update download`。全机变更需要管理员授权。
- **自动更新**可分别控制提醒、下载和下次启动安装。后两项默认关闭。当前用户安装的桌面或 Web 可选下次从普通快捷方式打开时更新。登录启动、显式指定入口或数据目录、仅托盘、仅 CLI 和全机安装不会自动切换。请先保存编辑，等待任务结束。更新推迟时可从工作台重试。
- **回退**时打开「已安装的应用」中的「修改」。上一版保留完整且支持当前组件时，选择退回该版。在有效期内沿用原选项时，已完整下载的更新可离线安装。已安装的上版可在断网时恢复。回退保留新版维护程序和启动器。设置、插件和项目不会随程序降级，旧程序也可能无法读取新版数据，请先备份。回退后不会自动装回刚撤销的版本。
- **源码和便携版**手动更新时使用新目录并指向原数据目录，不要用程序文件覆盖数据目录。Windows 便携包内的 `runtime/node.exe` 独立于系统 Node；仅升级系统 Node 不会更新旧程序目录中的运行时。替换旧程序目录前先确认外置数据目录位置并完整保留，切勿将外置用户数据当作程序文件删除。
- **兼容性边界**：已有验收覆盖旧 Windows 包及 `0.1.0` macOS npm 包的同版本替换；跨版本迁移需单独验证。组件按版本保存，不自动更新或清理旧版本。撤下远端 Release 不会影响本机已装组件和用户数据。

<a id="offline-independent-source-plugins"></a>

## 离线独立来源插件

Windows 安装版和便携版带有私有的 pnpm 11.25.0，仅供添加和移除无需下载依赖的插件。不要把程序的运行时目录加入 PATH。用户包、启用选择和已核实的运行资源属于当前用户的设置目录，不随程序升级或卸载清除。

Windows x64 的 BabelDOC 测试包可把 Cordis 适配器、引擎和模型合并为一个 `.tar` 文件。请只使用来源可信的包，其中的程序会用你的账户运行。这个版本的[断网联验](../0.1.x/evidence/windows-plugin-delivery.md)从交付接口安装，再通过稳定 CLI 处理文档。普通插件页管理和公开下载另行验证。
### 打包与交付边界

核心 npm 归档不包含 `plugins/mineru/`。同仓库的 `@ivoraige/mineru-source` 仅包含 MIT 许可的 JavaScript/Python 桥接、DSH 声明和许可文件，不含 MinerU 本体、Python、原生库或模型权重。升级时请一起更新入口和全部 Python 模块。模型、可选 pikepdf 结构修复、中文字体和扫描页配置见 [PDF 使用指南](pdf-guide.md#mineru-pdf)。以下命令将插件打包并解压至本地目录。

```sh
npm pack ./plugins/mineru --ignore-scripts
```

以上步骤只打包 MinerU 桥接代码，仍需独立准备解析运行时。开发检出通过 `npm ci` 安装锁定的 `pnpm 11.25.0`。独立 npm 消费环境需自行准备这个版本的 `pnpm` 并加入 `PATH`。找不到时返回 `COMPONENT_MISSING`，不会先复制来源或开始安装事务。

### 停机安装与管理命令

不同 `store` 可以共用同一个设置目录并同时运行：运行中的宿主持有共享读取租约；而安装、移除、恢复和回滚需要**独占写租约**，执行前必须先关闭使用该设置目录的全部宿主。并发启动会等待准备窗口（最多 5 秒，超时仍忙返回 `CONFLICT`）；安装器不会等待活跃宿主退出。

```sh
node src/plugin-install.mjs list /absolute/settings
node src/plugin-install.mjs install /absolute/settings /absolute/extracted-plugin '{"storePath":"/absolute/records.sqlite","config":{"directory":"/absolute/mineru-data","command":"/absolute/python"}}'
node src/plugin-install.mjs disable /absolute/settings @ivoraige/mineru-source
node src/plugin-install.mjs enable /absolute/settings @ivoraige/mineru-source '{"storePath":"/absolute/records.sqlite"}'
node src/plugin-install.mjs remove /absolute/settings @ivoraige/mineru-source
node src/plugin-install.mjs recover /absolute/settings
node src/plugin-install.mjs rollback /absolute/settings
```

安装包同时提供 `ivoraige-plugins` 命令（JSON 引号请按当前 shell 调整）：

- **参数与激活校验**：第四个参数只允许 `storePath`、`config` 和 `allowConfigOverwrite`，不能覆盖动作、目标目录或可执行程序；`storePath` 必须与宿主使用的数据库路径一致。安装时会验证插件激活，但不调用解析器、翻译模型或下载资源；原生组件在实际使用时由适配器检查，桥接安装成功不代表 OCR 已可用。
- **只读列表与重启生效**：`list` 只读取现有 `package.json`，不创建设置目录、不恢复事务，并明确标注可能未包含并发或未完成的变化。其余操作在下次启动宿主时生效；首次启动在独占租约下完成脚手架和恢复，已有宿主共享设置时不会重复写入。
- **故障恢复**：安装失败会自动恢复原包集合与配置。若残留 DSH 包进程仍存活，恢复会拒绝继续，应先确认并停止该进程；若诊断带 `recoveryPending` 和 `validationPid`，表示验证进程尚未退出，等待或停止该 PID 后再运行 `recover`。切勿在进程存活时手工删除锁文件、事务目录或恢复目录，也不要用旧宿主绕过所有权。嵌套插件贡献必须全部激活成功，停用时应停用整个包。
- **配置保留与回滚**：重复安装会替换安装器记录的配置项；禁用保留配置；移除仅删除安装器管理的配置项，不删除用户手工修改过的项。回滚会恢复前一次包操作之前的配置；若配置在操作后被改动或旧快照无基线，默认拒绝覆盖，备份确认后可传入 `'{"allowConfigOverwrite":true}'`。记录、快照、原始数据与凭据不在卸载范围内，应置于 profile 的 `node_modules` 之外。`.plugin-packages/source-*` 保留当前包集合、上次回滚点或未完成事务引用的版本。使用独立交付包时，还会保留不同内容的历史适配器和运行资源，移除后仍会占用部分空间。多个文档库共用设置时，各库的 PDF 原件随各自的数据库存放。替换受管插件为自行准备的同名包前，请先移除受管版本。
- **平台与同身份冲突限制**：仅支持精确匹配固定 DSH 提交与 host API 的自包含本地包，无插件市场、后台更新、依赖下载、安装脚本或热卸载；插件使用宿主服务，不得自带第二个 DSH/Cordis。租约依赖本地磁盘 SQLite 锁和同文件系统 `rename`，不覆盖网络文件系统或断电耐久性。旧二进制不识别共享 profile 租约，包操作前必须停止所有旧宿主。独立 BabelDOC 包（`@ivoraige/babeldoc-source`）保留来源 ID `babeldoc` 和输出 ID `pdf`。Profile 接管后停用或移除它，旧的自动发现和开发配置不会擅自重新启用。再次回放译文 PDF 需要与捕获时匹配的适配器、引擎、模型和绑定，原始文件和历史修订保留。
