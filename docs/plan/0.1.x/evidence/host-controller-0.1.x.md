# D01 / D05 · 只读发现与宿主交接 · 0.1.x

以 [Windows 本机通信](host-native-0.1.x.md) 的 `ba909db64af3a1894a4d2bcb6d15f2b61ef2194d` 为基线。共同契约见[宿主控制](../../../requirements/0.1.x/host-control-contract.md)，命令见[操作指南](../host-control-guide.md)。

## 观察、附着与停止

- 观察只读现有私有登记、待完成意图、规范路径与文件身份。已登记的候选还要经过本代次的本机配对，核对注册 ID、发布端点、所有权及配对后的绑定。冷启动观察不导入应用、HTTP、DSH 或 SQLite，不创建目录、锁或数据库。临时命令标记与过期标记没有驻留宿主的可用性保证。
- `absent` 表示未发现登记，`temporary` 表示临时标记，`unknown` 表示不能核实。三者都不能授权写入或升级。显式启动在发生竞争时只能获得同一把 StoreLock 或附着到已认证的同代宿主。配置不一致仍然失败。
- `HostControl@1` minor 0 的附着结果增加可选 `exitObservation: 1` 和每进程身份。等待式退出只发送一次，要求本代次、进程随机数和请求 ID 匹配，分别检查操作受理、最终回执、原进程终止、原写入权释放。Windows 使用已验管道 PID 和只读进程句柄。Unix 在请求前确认进程存在，请求后仅以 ESRCH 确认终止。PID 被复用或权限不足可能延迟确认。
- 退出后的租约探测在原进程终止后执行。也可由同域同注册且已核实的新宿主证明交接。原代次退出不代表此时没有新宿主。若旧版本不支持等待协议，拒绝升级成推测性成功，原有非等待 `exit` 保留。
- 独立托盘操作桥调用通用控制器，删除逐次生成 CLI 的轮询。此阶段的托盘状态入口仍需一次 Node 进程。桌面、托盘和安装器的完整产品交互需各自接入上述契约。

## 复现与证据

在 Windows 11 10.0.26300 x64、非提升用户、Node 26.13.0 下使用独立临时目录及私有登记根，运行 `npm test`、`npm run smoke:package` 和下列定向检查。用例不访问真实模型。全量重跑 1,123 项通过，15 项跳过，0 项失败。首次全量运行在术语库选择重载断言失败，未改该测试或界面，单套复跑 3 项及上述全量重跑均通过。

| 入口 | 检查 |
| --- | --- |
| `test/host-observation.test.mjs` | 实际 launch/CLI 和禁止加载重依赖的导入钩子。覆盖首次查看、崩溃、过期登记、活跃与崩溃的临时命令、同进程嵌入、取消，以及新宿主先获得锁、旧进程稍后退出。 |
| `test/host-exit-observation.test.mjs` | 同一次送达与分帧回执，丢失、错代、错操作、迟到或重复回执，进程身份不符，以及连接与取消期限。 |
| `test/host-entry-race.test.mjs` | 两个 launch、launch 与 serve 并发，CLI 写入后 stdio MCP 读取，另一目录独立。冷入口不创建状态。Windows 连续四轮各 3 项通过。 |
| `tray/bridge.test.mjs` | 以上三套与桥接合计 25 项通过，覆盖明确启动、只读状态、无桌面以及拒绝把受理当作退出。 |
| `scripts/smoke-package.mjs` 与 `scripts/smoke-distribution.mjs` | 从安装成品验证停止时要求匹配原代次、同操作回执和退出事实。普通浏览器 HTTP、HTTP MCP 的已建立会话不执行逐次配对。 |

### 交接竞争与协议边界

审查修正后，Windows 的完整测试与托盘桥接在 5 个并发工作进程下共 1,135 项通过、15 项跳过。默认并发的一轮在工作台语言切换后的未保存提示断言失败。未修改该界面或测试，单独重跑术语库和语言套件 4 项通过。

- 用已持有的真实 SQLite 事务让重启的首次 `BEGIN IMMEDIATE` 返回 BUSY，随后才释放。修正前 5 秒后报 `owner-unreachable`。现在只在首次抢锁失败、尚未进入存储阶段时重新竞争。退出探测获锁后同步释放，再复核绑定。未开始的探测受取消和单调时钟期限约束。
- 等待式退出在同一流收到完整回执后还要等正常 EOF。额外帧或尾随字节不受分包方式影响，已受理的操作保留、清理结果未知。HTTP 拒绝本机独有的 `expectedProcess`，IPC 的受理及回执扩展见[机器契约](../../../requirements/0.1.x/schemas/host-control-v1.schema.json)。
- `e9aba33` 的 Windows x64 基础 ZIP SHA-256 为 `9dd90092a972bec8e08fed099ee5a10553897776ef68ffaaacd4fd90df97a5a9`。普通用户的 `--core-only` 报告通过，三次独立停止均核对进程、代次、操作和释放，模型调用为 0。另跑 `--require-no-powershell` 在解包前正确拒绝本机。此项记录对应交接竞争修正前的成品。

### 已核对的底层成品

`ba909db` 干净工作树离线构建的 Windows x64 npm tarball SHA-256 为 `983a0b55872b11f95bc0eabf8ea764eaf6c81ec9cb2b3e3f5f3d97174c04c623`，便携 ZIP 为 `30d81802db2073599428730803976ede99e0743300b01967bf639b5e0f167152`。该基线 ZIP 在仅含 System32 的 PATH 下通过 13 项基础检查，模型调用为 0。[三系统内核与安装烟测](https://github.com/KongouAirlines/ivoraige/actions/runs/49569229556)、[Windows 桌面](https://github.com/KongouAirlines/ivoraige/actions/runs/49569229531)和[Windows 托盘](https://github.com/KongouAirlines/ivoraige/actions/runs/49569229979)均通过。以上哈希和运行仅对应基线，后续成品须重新核验。

### 发行门禁

`scripts/run-sandbox-acceptance.mjs --core-only` 允许在无 PDF 清单时单独验收基础成品，报告注明范围。完整模式仍要求真实 PDF 清单和样本。现有开发机装有 Windows PowerShell 5.1，缩小 PATH 不等价于移除系统组件。正式候选仍须验证两个 PowerShell 均未安装、普通账户、实际离线、无现场编译、跨账户隔离、选装桌面和安装更新回退。安装和回退必须单独取得维护排他权，不能用观察结果代替。
