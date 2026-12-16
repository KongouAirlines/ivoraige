# Windows 托盘、任务中关窗与重开验收（0.1.x）

[跟踪 #126](https://github.com/KongouAirlines/ivoraige/issues/126) · [设计边界](../desktop-lifecycle.md) · [源码启动与复测](../../../../tray/README.md) · [用户指南](../host-control-guide.md#optional-windows-entries)

## 样本与复现

在 [dbdb329](https://github.com/KongouAirlines/ivoraige/commit/dbdb329c2e22f7b1e59296e996da0e80d1a12a88) 的 Windows x64 隔离检出使用 Node 26.12.1、MSVC 和独立的 WebView2 配置。桌面程序来自[同次 Windows 构建](https://github.com/KongouAirlines/ivoraige/actions/runs/49637060321)的工件 `16925827491`，下载 ZIP 的 SHA-256 为 `bb4bcf9ec24948aa490a5b9f93fc54989efa145ddc6d757d25a0057f3cd7fbda`。此前依赖短时助手查询的[旧版样本](https://github.com/KongouAirlines/ivoraige/blob/b0fac9452f97daadf4bdd090c64fcc45515c60c0/docs/plan/0.1.x/evidence/tray-lifecycle-0.1.x.md)保留作历史对照。

按托盘源码指南编译测试驱动。运行 `node test/native/tray-lifecycle-windows.mjs`。用合成文档和回环模型提交一项翻译，保持响应未返回。先关窗，再从托盘重开，核对运行中的任务后才让模型返回。每次读取真实菜单并与同一宿主的摘要比对。

| 时点 | 托盘运行中 / 排队 | 桌面进程 | 专属 WebView2 | Node 进程 |
| --- | --- | ---: | ---: | ---: |
| 纯图标，禁止本次随启后台 | 无宿主 | 0 | 0 | 0 |
| 翻译中 | 1 / 0 | 1 | 6 | 2 |
| 已关窗，翻译仍在运行 | 1 / 0 | 0 | 0 | 1 |
| 重开同一任务，翻译中 | 1 / 0 | 1 | 已恢复 | 未采样 |
| 完成后 | 0 / 0 | 1 | 6 | 2 |

模型收到一次请求，任务列表只有一项，任务 ID 与宿主代次未变。按合成数据目录归属进程。一次 `PrivatePageCount` 采样中，纯图标占 1.68 MiB。关窗前桌面和 WebView2 分别约 10.46 和 367.74 MiB，关窗后均为零，托盘约 8.59 MiB。未测长期空闲、峰值、CPU 和唤醒。

另跑 `node test/native/owner-window-windows.mjs --rendered --tray dist/tray/ivoraige-tray.exe`，通过实际任务列表进入任务。设置请求转发给原进程，单独关闭设置后主窗仍在。两次关主窗时，调试接口各报告 5 个进程，逐个确认退出。这是独立运行和另一种计数方法。重开后页面显示原任务从运行中变为完成，退出时确认原进程、写锁释放和清理回执。

## 其他行为与限制

- 原生测试覆盖首次最小化、按偏好隐藏、恢复同窗、重复打开设置和取消关窗保留草稿。退出托盘恢复隐藏窗口。仅退桌面保留后台和图标。停后台保留图标。完整退出后测试域进程清零。
- 显式 CLI 托盘只观察。原生观察测试合并 64 个提示，核对换代及取消读取。另用原生动作测试启停 HTTP MCP 和后台。
- 本地补充探针在独立无头 Edge 中配对设置和工作台。中英文、明暗、390 与 1440 像素宽度的八种组合无横向溢出，空格键修改后台随启选项。关闭浏览器后原宿主继续，无桌面或 WebView2 进程。
- 模拟登录入口覆盖无 UI、仅 Web、双 UI 和重复启动。另在临时文件夹用实际 Shell Link 接口验证快捷方式创建、含中文和空格的参数读回及移除。未修改实际启动文件夹，未注销重登。系统默认浏览器、macOS ⌘Q 和 Linux 桌面交互待实测。
