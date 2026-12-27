# Windows x64 升级样本与资源基线

[实施顺序 13](../rollout.md) · [成品联验](windows-product-validation.md) · [完整测量方案](../desktop.md)

2026-12-27，Windows 11 Sandbox 26100，外网关闭，使用默认资料库。虚拟机可见 16 个逻辑核，CPU 标识为 Intel Core Ultra 9 285H，WebView2 159.0.4402.55。选择当前用户、CLI、Web、桌面和托盘，不选附加任务。安装包采用[同批次的两份离线 EXE](windows-product-validation.md#复测文件)，由 [3a4f358](https://github.com/KongouAirlines/ivoraige/tree/3a4f358f693949f830a6eea871bf9913e691da90) 和临时测试签名生成。

| 范围 | 本次可验证的内容 |
| --- | --- |
| 0.1.0 → 演练版 0.1.1 → 0.1.0 | 安装身份、业务记录、旧配置和新旧快照。两包业务代码相同，无法验证真实格式迁移 |
| 全机、其他组合 | 安装和入口见[成品联验](windows-product-validation.md#安装范围和下载量)。本次不推断跨账户升级 |
| 其他平台、后续正式版 | 尚无对应基线。正式升级需换成上次实际发行的安装器及待发程序，按记录说明兼容范围 |

## 资料如何复验

使用[升级夹具](../../../../test/native/windows-upgrade-data.mjs)，无需私人文件、模型或已有项目。先按[双版本说明](windows-update-channel.md#按实际入口复验)准备新客机。将两份离线 EXE 和夹具放入 `C:\Input` 只读输入，使用空的 `C:\Results` 输出。初装选择 `/CURRENTUSER /COMPONENTS=base,web,desktop,tray /TASKS=""`。每次都从活动版本读取 Node 路径，通过安装根目录里的固定 CLI 读写资料。

~~~powershell
$root = Join-Path $env:LOCALAPPDATA 'Programs\ivoraige'
function Test-UpgradeLibrary([string]$step) {
    $record = Get-Content "$root\maintenance\installation.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $node = Join-Path $root "versions\$($record.active.id)\runtime\node.exe"
    & $node C:\Input\windows-upgrade-data.mjs $step $root C:\Results\upgrade
    if ($LASTEXITCODE) { throw "Upgrade sample failed at $step" }
}
~~~

1. 安装 0.1.0，执行 `Test-UpgradeLibrary create`。夹具生成一份 Markdown、项目和术语库，手工接受「升级样本」，导出 JSON。另用已安装程序的 `mcp-configuration.mjs` 为默认库生成本地配置，在 `serve` 运行时通过该命令完成 MCP 初始化和 `tools/list`。
2. 在同一资料库完成下方短时观测并退出应用后，在沙盒中以只读共享模式持有 `maintenance\use.lock`，模拟启动器仍在分派。运行新版离线 EXE 的 `/ACTION=update`，返回 7。释放句柄后运行 `Test-UpgradeLibrary check`。安装 ID 与修订未变，原版能读取项目、术语选择、已接受的译文和导出文件。
3. 重新执行更新，运行 `Test-UpgradeLibrary edit`，用原译文的修订 ID 修改并接受「修订后的升级样本」。新旧导出使用不同修订和快照。启动新版 `serve`，原配置不变，仍能初始化并列出 60 个工具。两次均未开启 MCP 的 HTTP 接口。
4. 退出应用，运行安装目录中 `maintenance\ivoraige-setup.exe /ACTION=rollback`，再执行 `Test-UpgradeLibrary replay`。0.1.0 能读取升级后接受的修订。新旧快照分别再导出，与各自初次 JSON 的 SHA-256 一致。四次导出的 `stats.llmCalls` 均为 0。

每次阶段切换记录安装身份和程序版本。复用夹具时，`edit` 必须切换版本，`check` 和 `replay` 必须回到创建样本的版本。两版程序使用同一默认资料目录。合成文件和业务 ID 仅用于本次演练。

| 操作 | 结束时版本 | 退出码 | 程序目录 MiB | 本步系统盘观测最大增量 MiB |
| --- | --- | ---: | ---: | ---: |
| 首次安装 | 0.1.0 | 0 | 180.14 | 258.81 |
| 被占用，拒绝升级 | 0.1.0 | 7 | 180.14 | 243.46 |
| 离线升级 | 0.1.1 | 0 | 344.63 | 254.86 |
| 回退 | 0.1.0 | 0 | 180.30 | 195.59 |

程序目录按文件长度求和，包含可回退的程序，用户资料和只读安装包另计。安装期间每次等待进程退出最多 300 ms，读取沙盒系统盘可用空间，与本步开始时比较。采样含系统活动，可能错过短峰值，不能用作安装所需空间的下限。

## 一次短时资源观测

使用[客机采样脚本](../../../../test/native/windows-resource-sample.ps1)观察已启动的 0.1.0。同一合成资料库，未安装 PDF 插件或使用模型。页面就绪后再等 3 秒，间隔 5 秒取三次快照。表内内存取中间一次，单位 MiB。工作集求和会重复计算共享页。

| 状态 | 计入的进程 | 数量 | 私有内存 | 工作集 | CPU 单核占比 |
| --- | --- | ---: | ---: | ---: | ---: |
| 仅图标 | 托盘 | 1 | 2.61 | 19.41 | 0.00% |
| 仅后台 | CLI 启动器、Node | 2 | 117.07 | 117.79 | 0.00% |
| 后台和图标 | CLI 启动器、Node、托盘 | 3 | 118.88 | 130.89 | 0.00% |
| 桌面 | 后台和图标、桌面、6 个 WebView2 进程 | 10 | 286.07 | 539.52 | 0.75% |
| Web | 后台和图标、8 个 Edge 进程 | 11 | 330.20 | 635.58 | 1.66% |

- 用安装目录、父子关系、PID 和启动时间归属进程。CPU 取首末累计进程时间之差除以实际间隔（10.17–10.50 秒），一个逻辑核为 100%。进程集合不稳定时不报 CPU。零表示该窗口计数器没有增长，短时启动又退出的进程可能漏计。
- 仅图标使用 `ivoraige.exe --tray-only`，没有 Node 或桌面。后台用 `ivoraige-cli.exe serve`，独立启动的两次输出就绪分别用时 1532、1238 ms。后台加托盘后，同一后台可打开两种界面。点击托盘退出到确认进程消失用时 1772 ms，含探针轮询。
- Web 用 `--web`。首次引导的自动化点击报错，首开用时未计。关页后重开曾等 19.34 秒才找到可操作页面，入口本身 1.73 秒返回。那次未计入浏览器，表中采用按沙盒独立 Edge 主窗口 PID 补测的数据，找到页面用时 2.61 秒。Edge 占 222.43 MiB 私有内存。
- 桌面用 `ivoraige.exe`。在后台已运行的情况下，首次找到「新建项目」用时 10.55 秒，再次激活同一窗口 1.16 秒。WebView2 占 173.29 MiB 私有内存。首开偏慢，优先分辨页面初始化、WebView2 与自动化查找时间。
- 短命令另计。在后台退出时两次运行 `ivoraige-cli.exe --json documents`，分别用时 2377、1415 ms。按最多 65 ms 的等待间隔抽样，观测到启动器和 Node 合计最高 117.10 MiB 私有内存。命令返回后无常驻进程。

### 复测约定

在没有日常浏览器进程的断网沙盒中，启动相应入口。将脚本放入只读输入，用不同文件名保存各次结果。Web 必须传有 ivoraige 窗口的独立浏览器主进程 ID，单独采样后台时省略该参数。下列命令分两次执行，`$edge` 为通过工作台窗口确认的 Edge 主进程。

~~~powershell
& C:\Input\windows-resource-sample.ps1 -Name tray -Out C:\Results\tray.json
& C:\Input\windows-resource-sample.ps1 -Name web -BrowserPid $edge.Id -Out C:\Results\web.json
~~~

托盘单独启动 453 ms，再次调用 106 ms。另在空闲状态用 Windows 内置的 logman、tracerpt 采样 5.13 秒，只统计 [ReadyThread](https://learn.microsoft.com/en-us/windows/win32/etw/readythread) 事件负载中可归属于持续存活线程的目标 ID。用相同本地时钟对齐事件与窗口，筛选 `(Flag & 0x6) == 0` 的事件。对照线程执行 20 次定时等待，观察到 22 次就绪。日志报告丢失 0 条，5 个持续存活的托盘线程共记录 0 次就绪。该结果不涵盖短命线程，也不代表硬件唤醒次数或长期零唤醒。

这是一次短时观测。自动化等待包含控件查找时间。未覆盖千段资料、持续负载、长期驻留、各状态的完整唤醒归因和 GPU 释放，不能据此判定[完整性能验收](../validation/desktop.md#d04)通过。
