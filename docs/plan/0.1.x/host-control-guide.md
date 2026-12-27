# 本机后台和启动入口

工作台、命令行和 MCP 可以使用同一个后台。每个数据库同时由一个进程管理。要接着处理已有文档，请始终使用同一账户和同一数据目录。首次运行见[安装指南](../0.1.0/installation-guide.md)。

## 选择命令入口

下文用 `ivoraige` 代表命令行入口。按实际运行方式替换命令名，后面的参数保持不变。

| 运行方式 | 命令行入口 | 打开工作台 |
| --- | --- | --- |
| Windows 安装版 | 安装目录中的 `.\ivoraige-cli.exe`。安装时选了 PATH 后，也可在新终端运行 `ivoraige` | 从开始菜单或安装目录的 `ivoraige.exe` 打开已选入口 |
| Windows 便携 ZIP | 在解压目录运行 `.\ivoraige.cmd` | 直接打开 `ivoraige.cmd` 进入浏览器 |
| 本地 npm 包 | `./node_modules/.bin/ivoraige`，Windows 使用 `.\node_modules\.bin\ivoraige.cmd` | 在命令后加 `web` |
| 源码 | 构建后在仓库根目录运行 `node src/cli.mjs` | `npm start` |

### 启动后台并连接

只需要命令行或 [MCP](../0.1.0/mcp-guide.md) 时，用 `ivoraige serve` 启动常驻后台，保持终端打开。需要浏览器时，在另一终端运行 `ivoraige web`。Windows 安装版需已选 Web 入口才能打开浏览器。

如果有多份数据库，请在两条命令中指定相同文件。下例使用自选路径。

```sh
ivoraige serve --store "D:/My data/store.sqlite"
ivoraige web --store "D:/My data/store.sqlite"
```

`web` 也可用 `--data-dir` 指定包含 `store.sqlite` 的目录。普通业务命令如 `ivoraige documents` 会连接已有后台。没有常驻后台时，它会临时打开数据库，完成后释放。`--url` 只用于核对已选数据库对应的本机地址，必须同时提供 `--store`。相对输入和输出路径按调用命令时所在的目录解析。

<a id="optional-windows-entries"></a>

## Windows 安装版的可选入口

- **桌面或 Web** 可独立使用。如果两者都装了，可在托盘选择「用桌面打开」或「用浏览器打开」。安装目录中运行 `.\ivoraige.exe --desktop` 或 `.\ivoraige.exe --web` 可临时指定入口，不改默认选择。
- **仅托盘** 可以看状态和管理后台，无需安装桌面或 WebView2。首次主动打开时可进入「基础设置…」。以后右击图标，或从安装目录运行 `.\ivoraige.exe --settings`。只有托盘时该命令打开基础设置，有工作台时打开工作台设置。
- **纯命令行** 用 `ivoraige setup` 配置翻译，`ivoraige serve` 启动后台。不需要桌面、浏览器或图标。

已选择的桌面和托盘也可用 `ivoraige desktop`、`ivoraige tray` 启动，不需要传入外部程序路径。单独运行 `ivoraige tray` 只打开图标。想增加入口或修复缺件，请从托盘选择「修改或修复安装…」，或从 Windows「已安装的应用」进入「修改」。

### 托盘、登录与关闭

右击图标，在「启动」中选择默认工作台或「仅显示托盘」。要随图标启动服务，请勾选「同时启动后台」。未设置启动偏好时，登录 Windows 自动启动只显示托盘。已保存的偏好会用于后续启动。只想这次显示图标，可从安装目录运行 `.\ivoraige.exe --tray-only`。

| 操作 | 影响 |
| --- | --- |
| 「打开工作台」或「打开设置」 | 使用所选入口，按需启动或连接后台 |
| 「启动后台」 | 不打开工作台，便于供命令行或 MCP 使用 |
| 「窗口与退出」中的隐藏选项 | 关闭或最小化主窗时可隐藏到托盘。隐藏的窗口仍占用内存 |
| 「退出托盘」 | 后台继续运行，已隐藏的桌面窗口重新显示 |
| 「停止后台…」 | 先处理关联桌面窗口，再请求停止后台。托盘保留，浏览器标签页需自行关闭 |
| 「退出 ivoraige…」 | 请求关闭桌面、停止后台并退出托盘。若选择了「退出时仅关闭桌面」，请按菜单中的实际操作确认 |

要让后台继续处理任务，可关闭浏览器标签页。切换页面或关闭窗口前请保存草稿。要修改、更新或卸载安装，请先等待任务完成，保存编辑并关闭打开的工作台。详见[数据与更新](../0.1.0/installation-guide.md#数据与更新)。

## 检查和安全停止

用 `ivoraige host observe --json` 查看是否有后台。`absent` 表示没有发现，`temporary` 表示一次性命令还在使用数据库，`unknown` 表示无法确认。`ivoraige host summary --json` 可查看运行和排队的任务数、进程及 HTTP MCP 状态，不含文档标题、提示词或凭据。

停止前先保存工作。如果是自己启动的 `serve` 终端，可以按 `Ctrl+C`。也可先查询指定数据库，再将下例中的 `GENERATION` 换为刚查到的 `generation`，避免停止一个刚刚重启的新后台。

```sh
ivoraige host observe --store "D:/My data/store.sqlite" --json
ivoraige host exit --wait --expected-generation GENERATION --store "D:/My data/store.sqlite" --json
```

- 停止请求已受理并不保证进程已退出。若结果无法确认，先重新查询原数据库和任务状态，再决定是否重试。不要删除锁文件或强行结束正在写入数据的进程。
- 托盘状态不明时，点「刷新状态」。若显示原后台已退出，可选「检查并启动后台」。仍不能确认时，核对账户、数据目录权限以及启动版本。Windows 报程序文件缺失时，使用安装维护中的「修复」。
- 已指定独立设置目录或 `--registry-root` 时，各入口要使用同一份配置。不要通过更换登记目录绕开占用。遇到配置不一致，请先从原来的程序保存工作并正常停止后台。

<a id="browser-opener-limits"></a>

## 浏览器无法打开或提示授权

工作台通过本机临时文件完成一次性配对。普通地址和旧书签不带授权。请勿分享临时文件、完整跳转链接、浏览器 Cookie 或配置中的私人路径。

浏览器未打开时，后台可能仍在运行。请在可以使用浏览器的桌面会话中，对相同数据库重新运行 `ivoraige web`。浏览器受系统隔离而无法读取临时文件时，换用允许访问该目录的浏览器，不要放宽数据目录权限。

如果已打开的页面提示授权过期，先复制未保存的输入，再重新配对，核对已保存的文档和任务。不要直接重复提交翻译或删除操作。HTTP MCP 与浏览器共用本机授权边界，知道监听地址不代表已经获得访问权。

## 源码和便携环境中的图形入口

<a id="windows-desktop-preview"></a>

### Windows 桌面

源码构建需准备 Rust MSVC 工具链、C++ 构建工具、Windows SDK 和 WebView2。在已完成基础构建的源码目录运行 `npm run desktop`。只打开设置可用 `npm run desktop -- --settings`。

Windows x64 本地 npm 包和便携 ZIP 提供启动脚本。要使用桌面或托盘，还需自行取得可信且与当前构建匹配的程序。下例使用便携包，路径请换成本机实际位置。

```powershell
.\ivoraige.cmd desktop --binary "C:/Apps/ivoraige-desktop.exe" --data-dir "D:/My data"
.\ivoraige.cmd tray --binary "C:/Apps/ivoraige-tray.exe" --data-dir "D:/My data"
```

### Windows 独立托盘预览

从源码使用已有托盘程序时，`node scripts/tray.mjs --tray-only --no-host` 只显示图标。需要托盘调用匹配的桌面程序时，可传入 `--desktop-binary` 和程序路径。以上外部程序选项仅供非安装版使用。

<a id="macos-desktop-source-preview"></a>

### macOS 桌面源码预览

使用 `⌘Q` 时可选择停止后台并退出，或仅退出桌面。后台拒绝停止或无法确认结果时，先保留窗口，检查原任务和当前后台。已受理的停止请求仍可能完成。
