# 0.1.x 选装入口与本机控制

范围为 D01、D05 的已安装入口、托盘命令与退出，以及 U02 中设置写入和视图的交界。详见[使用方法](../host-control-guide.md#optional-windows-entries)和[本机协议](../../../requirements/0.1.x/host-control-contract.md)。

## 入口与证据口径

- npm 和 Windows 便携包随附六个 JS 入口文件，桌面与托盘 EXE 分别选装。应用内启动命令只接受明确指定的本机构建。路径和扩展名检查无法验证发布者。源码开发入口保留本地构建能力。
- 托盘启动器解析目录后退出，原生观察线程按需刷新。不启动工作台，也不为查看状态引入脚本解释器。用户明确操作时短时启动 Node。动作桥只继承空设备和回传结果所需的两个句柄。后台子进程不能借该路径占住调用者的输出管道。
- HTTP MCP 开关只在同一宿主、可用且不在切换时生效。与设置共用授权后的执行入口，客户端明确设置目标值。请求只提交一次，结果按代次、PID、目标值回读。回读只能确定现状。HTTP MCP 的客户端授权、浏览器配对、stdio MCP 和业务操作各自独立。
- 预览版没有替应用签名或安装原生 EXE。进程已创建、图标注册成功、窗口页面加载完成、获得同一任务和已安全退出分别验证。

## Windows 试验

普通用户，Windows x64，Node 26.13.0。以 `af8f554` 上的入口改动验证，原生模块 SHA-256 为 `31ecc2b42f7782c54343d22fb1c0aca060ccc70dadf7eabdcf8bccedb85399e5`，托盘为 `99cdfbac35f04653a6f221165305071e39741bc1dba8c2f0b118540900e8f188`，更换构建目录后两者逐字节相同。

1. 真实桥接进程的六项回归覆盖配对 HTTP MCP 请求、匿名拒绝、拒绝 HTTP 管理旁路、跨域及过期代次、缺少插件和取消。让已有 MCP 会话的关闭挂起，此时排空和退出均等待，另一个写入者取锁失败。放行后同一操作确认释放。另在首次启用生效前中止客户端，等待服务端观察到取消后放行，未打开入口。新的明确请求可以启用。动作桥另有 10 项单元回归，包含丢失应答和只读回查。
2. 用单独编译的测试入口复用托盘 EXE 的观察、菜单判断、子进程和回读代码。首次选择空目录、旧代次、正常启动、开启和关闭 HTTP MCP、禁止反复选择与同代次停止均通过。测试不向用户桌面注入按键，也未模拟鼠标点击。最初两次启动明明已收到结果，仍各等待约 45 秒。限定 [Win32 子进程继承句柄](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) 后，启动在一次样本中耗时 1,204 ms，整组 2.98 秒。用例额外检查不得等到执行器超时才释放调用方。
3. 通过公开的桌面启动命令加载[同版 Rust 工件](https://github.com/KongouAirlines/ivoraige/actions/runs/49608042088) `16912566729`，EXE SHA-256 为 `f04dc42356cf913aab7f024dd68cc2d95bdb45f4d6e10220662fb0df71f478ac`。真实工作台、独立设置、翻译中关窗、重开后配对读取原任务、单次模型调用与核验退出通过。见[桌面证据](shell-session-0.1.x.md)所述的窗口驱动与限制。
4. Windows 全量初跑有 1 项失败，移动安装目录的测试依赖环境中恰好可解析的 `zod`。复制必要依赖后，将临时根移至安装树外，入口、协议、归档及相关工作流定向回归 39 项通过。

## 时延、内存和取消

同版托盘按[原生观察测量方法](tray-observer-0.1.x.md)测 3 组，每组 30 次。时间包括发现、鉴权和复核，新进程还包括创建与退出。每次新进程的 Job 累计进程数都是 1。

| 测量 | 首次 / p50 / p95 / 最大，ms | 峰值私有提交 p50 / p95，MiB |
| --- | --- | --- |
| 新托盘，无宿主 | 68.118 / 58.555 / 78.054 / 83.044 | 1.3242 / 1.3398 |
| 新托盘，已有宿主 | 79.088 / 73.176 / 91.066 / 115.774 | 1.5938 / 1.6094 |
| 已运行 Node 的完整观察 | 69.2337 / 49.438 / 58.048 / 69.2337 | 未测 |

常驻进程先通过 64 次提示合并与宿主交接，预热 5 次，再逐次等待 300 次已鉴权刷新。合计 75.81 秒，包括每次 250 ms 的提示合并。预热后及每 50 次取样，7 个点均为 164 个句柄，Job 累计一个进程，私有提交约 1.75–1.82 MiB。第 300 次取样 1,839,104 字节，Job 峰值 2,093,056 字节。在途关闭 20.72 ms，活动进程归零，提示对象消失，替代宿主仍可鉴权。

独立命名管道压力试验在成功查询间穿插已到达服务端的取消。12 批共 3,224 次摘要、1,248 次取消，没有意外失败。空闲时客户端 248 个句柄，宿主 239–240。并发挂起 16 条时分别为 296、288，取消后回到 248、240。宿主自然退出，退役管道拒连。客户端第八批私有提交从 75.7 升至 89.6 MiB，同期 V8 堆容量增加 12.5 MiB，回收后的已用堆只增加约 25 KiB，外部缓冲保持稳定。随后五批约 89 MiB。此为有限负载抽样，不能证明长期内存恒定。

## 复跑

在安装开发依赖并准备 DSH 的 Windows x64 工作树中执行。使用隔离的普通用户环境，常驻托盘检查需要可用的 Explorer 会话。真实窗口检查还需 WebView2 和匹配的桌面程序。C# 与额外的 C++ 驱动限开发测试使用。

```sh
npm run build
node scripts/build-windows-probe.mjs
node --import ./test/fixtures/host-test-env.mjs --test --test-concurrency=5 --test-timeout=180000 test/*.test.mjs tray/bridge.test.mjs
node test/native/host-build-windows.mjs
node test/native/tray-actions-windows.mjs
node test/native/tray-resident-windows.mjs --stress 300
node test/native/tray-observation-windows.mjs
node test/native/owner-window-windows.mjs path/to/ivoraige-desktop.exe
```

测试已安装版本时，先编译上述动作驱动，再在 `tray-actions-windows.mjs` 后追加应用目录和 Node 程序路径。桌面脚本则在 EXE 后追加相同的两个参数。应用目录指包含 `src/launch.mjs` 的目录。两个脚本使用临时数据和测试程序，验收时另须按[发行边界](host-maintenance-0.1.x.md#发行前仍需核对)检查真实干净机器、正式包和选装件。
