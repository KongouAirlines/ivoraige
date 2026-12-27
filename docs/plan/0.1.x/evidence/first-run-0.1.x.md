# 首次体验实施与验收

[交付顺序](../first-run-delivery.md) · [各入口](../first-run-entries.md) · [工作包](../work-packages.md) · [#139](https://github.com/KongouAirlines/ivoraige/issues/139)

文中的 ZIP 安装命令只用于复查历史实现。现行入口见[安装与首次打开](../first-run-entries.md#安装完成与首次打开)。

本组实现基于 [#140](https://github.com/KongouAirlines/ivoraige/pull/140)。分支验证和候选产物验收分开记录。

## 01 共享进度

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-01-progress)在 U02 设置和 P04 既有操作目录增加首次使用进度。内核组合缺少设置时，能力列表声明操作不可用。无 Records 时首译状态为未知。没有新增数据库表、凭据、用户内容副本或定时后台任务。API 仍为 2.0，旧入口无需调用新操作。旧宿主没有这两项能力时，客户端继续原流程。

Windows x64、Node 26.13.0、固定 DSH 639ed015。运行 `npm run check:ui` 通过 41 项。在独立用户临时目录运行下列回归，通过 76 项。默认沙箱临时目录的 Windows ACL 核验失败，子进程附加测试需在可核验私有目录的用户环境运行。未修改权限策略。

```sh
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/first-run.test.mjs test/translation-entry-settings.test.mjs test/translation-model.test.mjs test/settings-pages.test.mjs test/direct-translation.test.mjs test/model-settings.test.mjs test/operation-catalog.test.mjs
```

两份配置按目录隔离。换端口重启后保留步骤，旧版本写入返回冲突。两个窗口同时申请时只有一个获得引导权，已过期的窗口不能续用或释放新窗口的占用。只读、跳过、保存服务、数值保留、全文回显和部分失败均不算首译。失败段补译成功后重开可识别成果。窗口操作由后续工作台交付覆盖，本层未启动原生窗口。

首次 CI 在 Linux 和 macOS 发现 MCP 自动列出了窗口操作，参数形状不符合工具约定。将两项操作限于本机入口后，按同一命令运行 `test/first-run.test.mjs test/host-owner-integration.test.mjs test/mcp.test.mjs`，通过 27 项，覆盖真实桥接工具列表和窗口操作隔离。

## 02 Index-Translate

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-02-index-translate)对照[官方说明](https://github.com/bilibili/Index-Translate/blob/6fcf0b8ade49d7e14e996160b6bd61ff99e1bf8a/README.md)和[调用示例](https://github.com/bilibili/Index-Translate/blob/6fcf0b8ade49d7e14e996160b6bd61ff99e1bf8a/inference/llm/call_api.py)核对公开免密入口。未核实保证可用的额度或速率。现有 pi-ai 通用路径不能同时保证免密、指定客户端头和请求体。继续由固定 DSH 保存与解析连接、准备请求，通过 `llm/stream` 在匹配的公共连接上完成单条用户消息、关闭思考、非流式请求。保留翻译内核的原指令和数据边界。设置读接口增加可选字段，写入增加独立操作。普通连接、API 版本、存储格式与冻结导出路径不变。

Windows x64、Node 26.13.0，`npm run check:ui` 通过 41 项。以下命令通过 111 项。

```sh
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/index-translate.test.mjs test/ordinary-tools.test.mjs test/model-settings.test.mjs test/translation-model.test.mjs test/direct-translation.test.mjs test/tasks.test.mjs test/mcp.test.mjs test/host-owner-integration.test.mjs test/operation-catalog.test.mjs
```

预设测试使用禁止外联的 Undici MockAgent。未确认、过期写入、带密钥同名连接、第二次写入失败后重启、切换与移除均有覆盖。保存零调用，单句直接译文一次请求，冻结导出零追加调用。用量缺失返回未知。429、重定向、截断、空回复、解析失败及超限响应均停止，取消不写成果，在途切换返回冲突。未调用真实模型。[跟进记录](../../follow-ups/index-translate-provider.md)保留在线验证条件。

## 03 安装与启动

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-03-launch)以签名介质、可安装的组合与已选意图处理首次安装。在线列表只读目录，安装前核对版本和下载量。完成页以实际安装记录决定打开入口。仅托盘通过短时原生进程读取或保存外壳偏好。登录、主动打开与显式覆盖分别传递。受管安装用 `ivoraige-cli.exe` 随活动版本转发，便携图形入口保持原义。npm 新增 `web`，保留无参帮助、现有 `serve` 输出、API 版本及浏览器单次授权机制。

Windows x64 运行 `npm run check:ui` 通过 41 项。下列入口回归通过 78 项，Windows 跳过一项依赖清空 PATH 的非 Windows 测试。另有注入打开失败的跨平台用例。

```sh
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/install-plan.test.mjs test/release-docs.test.mjs test/shell-updates.test.mjs test/shell-domain.test.mjs test/runtime.test.mjs test/host-entry-race.test.mjs test/windows-release-tooling.test.mjs test/host-observation.test.mjs test/launch.test.mjs test/launch-pairing.test.mjs test/host-entry-binding.test.mjs test/host-session.test.mjs test/host-shell-session.test.mjs
```

- Rust 1.100.1、Slint 1.19.1，用[构建步骤](../../../../installer/README.md)生成本地签名桌面介质。带 `IVORAIGE_TEST_KIT` 运行 `cargo test --locked --release --manifest-path installer/Cargo.toml -- --include-ignored --nocapture`，3 项通过。内存窗口覆盖桌面、仅 Web、仅托盘、纯在线、缺件、迟到结果、改选和维护。真实桌面介质初选桌面，未选 MinerU 或 MCP。维护读不到原包时保留已装项并禁止应用。
- `node test/native/setup-kit.mjs <kit> --headless` 使用中文路径、只含 System32 的 PATH 和临时数据。仅托盘无 Web、桌面和 MinerU 文件。损坏运行时被拒绝。从 26.13.0 切到 26.12.1 再回退，固定 CLI 的帮助、相对路径导入、中文带空格参数、JSON 错误与退出码通过。卸载重装保留数据。测试期间另外编译了托盘偏好查询不占单实例锁的修改，完整候选包留待 11 复测。
- Windows 便携包构建通过帮助、隔离设置与 SQLite 启停。实际安装本地 npm tarball 后，通过本地 bin 运行无参数、`serve`、`web`。测试拦截系统打开请求，将同一私有配对页交给无头 Edge。在 390×844 和 1440×900 测中英界面、日夜主题，未授权返回 401，四个独立浏览器上下文均成功配对并复用同一宿主。恢复页面无横向溢出，重试按钮至少 44 px 高。
- 未在用户桌面拉起交互窗口、修改登录项或测真实默认浏览器唤起。安装完成页的系统字形、缩放、键盘、图标就绪及登录实机验证仍待隔离交互环境复核。仅托盘首次基础设置见第 06 层，成品联验见第 11 层。

## 04 CLI 直接翻译

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-04-cli-text)在 P04 入口复用已有 TXT 和直接翻译操作，按任务 ID 等待再按页拼接。没有增加宿主方法、数据表或导出步骤。`--from` 与 `--to` 只对本次生效。新增 `text --task ID` 支持中断后只读恢复。

本层补测（Windows x64、Node 26.13.0）在原提交复现了 800 KiB 管道连接常驻后台时报错并误提示语言。修复后临时内核与附加后台均返回相同译文。另测 7 MiB 上限、排队导入、失败清理、丢失翻译回执后查回原任务，以及请求号并发和重启。下列 12 个文件在一次并行运行中有一项外壳帮助进程超时，限制 3 个并行文件后 106 项均通过，未调整用例超时。

Windows x64、Node 26.13.0 下通过 102 项。涉及跨进程权限核验的测试在独立用户临时目录运行。

```sh
node --import ./test/fixtures/host-test-env.mjs --test --test-timeout=180000 test/cli-text.test.mjs test/host-cli-review.test.mjs test/host-owner-integration.test.mjs test/translation-entry-settings.test.mjs test/translation-model.test.mjs test/first-run.test.mjs test/direct-translation.test.mjs test/tasks.test.mjs test/operation-catalog.test.mjs test/shell-domain.test.mjs test/host-entry-binding.test.mjs test/launch.test.mjs
```

回环模拟模型覆盖分块 UTF-8、多段、空输入、输入冲突、超限、缺少服务、临时内核释放和宿主附加。强制异步导入并限制每页一段时，只受理一次导入与一次直接任务，三页输出顺序正确。局部失败标准输出为空，补译只处理失败段。中断等待返回 5，宿主继续执行，清除服务后读回完整译文且没有增加请求。未调用在线模型。

## 05 CLI 初始化

补测使用实际附加后台。让 DSH 写入连接后拒绝保存模型列表，在原实现复现了 Ollama 和免密预设两种漏报。修复后重启仍能按短编号识别原连接，取消补录不写密钥，确认后各保留一条路由。另测改址、另一窗口已补录密钥、语言被并发修改、试译回显和同一请求恢复。未重新构建本层前端时一项双窗口语言测试超时，重新构建对应 Web 资源后，13 个文件共 119 项通过。

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-05-cli-setup)。Windows x64、Node 26.13.0，`test/cli-setup.test.mjs` 的 7 项用例覆盖非交互输入和 JSON、返回与跳过、重入、并发修改、部分保存、免密与独立密钥、另行确认的直接试译及失败恢复。与 CLI 文本、首次进度、宿主、设置、入口和配对等共 15 个文件联跑，128 项通过，1 项非 Windows 测试跳过。

在 Windows 伪终端用隔离目录和假密钥走通预设保存、拒绝试译（退出 0），验证密钥没有回显。另测 Ctrl+C 取消（退出 5）。复现并修复逐题切换控制台模式失败和退出时多等一次回车的问题。试译仅使用本机模拟服务，未向公共服务发请求。

## 06 仅托盘基础设置

补测在本层复现了试译回显误报和密钥写入失败后原连接不可见的问题。使用真实私有管道，确认中断后可按原任务号读取，模型只收到一次请求。密钥写入失败再重启，取消、使用失效的确认以及重复添加都不会写入密钥，核对目的地后补录只保留原连接。8 个文件 90 项通过。Rust 4 项通过，另 1 项等待整栈安装介质。用软件渲染器检查了[继续设置页面](../../../assets/0.1.x/first-run/basic-repair.png)。

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-06-tray-setup)。Windows x64、Node 26.13.0，MSVC 2026 和 Rust 1.100.1。用 Slint 软件渲染器检查了 [540 × 570 中文初始页](../../../assets/0.1.x/first-run/basic-zh.png)和[英文添加预设页](../../../assets/0.1.x/first-run/basic-en.png)。用例使用临时目录、模拟服务和虚构凭据。

- 托盘、服务选择、CLI 与宿主等 13 个文件共 98 项通过。原生观察器从新目录、临时登记和常驻后台读取状态，进程计数为 1。后台换代后拒绝旧的试译确认。只读载入不会启动后台。
- `node test/native/setup-kit.mjs <kit> --headless` 在中文路径和仅有 System32 的 PATH 下安装无桌面、Web、MCP、MinerU 的 core。用随包观察器与短时设置客户端实际完成选择本机模拟服务、保存零请求、试译一次、客户端退出后后台仍可用。验证无效运行时拒绝切换、改装 Web 和附加组件、回退、卸载重装及数据保留。
- Rust 的 5 项用例均通过，含实际介质刷新。原生控件测试覆盖状态未知、后台未启动、方向互换、预设、密钥清空、停止等待与结果展示。介质联验后补充了常驻输入标签、预设快捷选项及停止等待时保留页面的行为，用无窗口控件回归验证。实际 Explorer 菜单、登录快捷方式、窗口焦点与点击体验仍需在独立交互桌面检查，后续统一候选包复跑。

## 07 MCP 首次连接

补测先移除 SDK 测试客户端额外传入的登记环境变量，复现 `Connection closed`。生成配置后，客户端只用复制出的命令和参数，从另一工作目录连接。宿主通过环境变量和显式参数指定目录两种情况都能在重连后按原 ID 查到同一导出任务，模型调用为零。MCP、宿主和设置等 11 个文件 71 项通过，工作台和样式 20 项通过，Rust 4 项通过，介质用例后续联验。

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-07-mcp-connect)。Windows x64、Node 26.13.0。MCP、宿主、CLI、设置与入口等 15 个测试文件共 140 项通过，`npm run check:ui` 41 项通过。安装器 Rust 5 项通过，含在临时目录用实际安装介质调用原生窗口共用的生成器。

- 真实 SDK stdio 客户端使用复制得到的命令与独立参数，工作目录另选。覆盖无常驻后台、临时后台、缺组件、活动版本切换、未配对、模拟设置写入被拒、用户拒绝或确认预设。外部客户端在未选模型时写入译文，导出后重连查询同一任务，`llmCalls=0`。
- `node test/native/setup-kit.mjs <kit> --headless` 使用仅有 System32 的 PATH、含中文与空格的安装路径及中文数据目录。先装 core，未选 MCP 无配置。用另一个运行时 26.12.1 改装 Web 和 MCP，通过安装目录的稳定命令接入实际宿主，读回原设置。回退后再次拒绝生成，卸载重装保留数据。
- 在已配对的无头 Edge 工作台点击复制，中文浅色 1440 × 840、英文深色 390 × 840 均用隔离剪贴板替身取得配置并由 SDK 实连。HTTP 保持关闭。另测剪贴板不可用时的手动复制及显式启用后的 HTTP 地址。未操作系统剪贴板、前台原生窗口或第三方客户端文件。

## 08 首页语言球面

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-08-globe)。Windows x64，Node 26.13.0，无头 Edge 运行本地配对的真实工作台。可查看[中文浅色](../../../assets/0.1.x/first-run/globe-zh.png)、[英文深色](../../../assets/0.1.x/first-run/globe-en.png)和[日语到韩语](../../../assets/0.1.x/first-run/globe-ja-ko.png)。

- `test/language-globe.test.mjs` 覆盖 8 种语言的 56 种翻译方向、宽窄两种布局、每种布局 20 个姿态，验证双选、对调、长词避让与可见范围。与首页、设置、文本翻译、项目导航、样式等 10 个测试文件联跑共 124 项通过。
- 390、660、760、761、962、1280、1440 CSS 像素宽，覆盖中英文、深浅色、DPR 2、减少动态效果与强制颜色。检查初始显示的文字边界、页面横向溢出，复核鼠标拖动后松手、点选、方向键、回车键以及真实宿主保存日语和韩语后重开。
- 用 SVG 变换写入计数核对静态、减少动态效果、设置覆盖、模拟 document.hidden 和关闭装饰。各自稳定后采样 480 毫秒均为零。另测隐藏后恢复、移除球面、关闭页面和后台。此项验证浏览器动画活动，原生窗口释放及进程资源留待候选产物联验。

## 09 工作台初始设置

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-09-workbench-setup)。Windows x64，Node 26.13.0。无头 Edge 在临时数据目录中配对实际工作台，用模拟的托盘偏好接口验证启动选项，未改动系统登录或桌面设置。可查看[开场与交接实录](../../../assets/0.1.x/first-run/setup.mp4)、[问候](../../../assets/0.1.x/first-run/hello-zh.png)、[窄窗翻译方向](../../../assets/0.1.x/first-run/direction-en.png)和[深色启动设置](../../../assets/0.1.x/first-run/startup-zh.png)。本层邀请后直接返回首页，页面介绍与清单由下一层接续。

- 16 个 Node 测试文件合计 161 项通过，含共享进度、首次进入、跳过、重开、已有任务、专窗、事件流归属与界面回归。测试使用临时目录，未发起模型请求。
- 1440 × 900、390 × 844、760 × 600 和 962 × 750 中英文深浅色各走完一次设置，保留同一个球面节点，邀请与进入首页后的边界差为零。实录期间采样到 84 个不同的横向位置。另测 375 × 565、DPR 2、减少动态效果和关闭装饰。
- 两个已配对标签页共用一个后台。复现后打开的页面刷新令牌使旧窗口离开请求失效，补充事件流归属校验。旧窗口仍在时拒绝抢占，关闭后另一页可立即继续且读回保存的日语方向。没有事件流的客户端仍有超时回收。

- 本层首次 GitHub macOS 检查在 MCP 复制用例等待剪贴板内容时超时。本地同项通过。把复制可用状态与可见按钮在同一次布局提交中同步，在节点出现时立即点击并分别检查请求和剪贴板，联合回归仍为 161 项通过。

## 10 页面介绍与首次翻译

本层补测先复现了三条失败路径。修复后新建文本保持空白，预览为零。导入后地址改变时新旧服务均未收到原文。结束时进度写入失败，原用例只检查了侧栏解除禁用。补充写入次数与键盘焦点断言后复现了重试未保存、退出后焦点丢失。修复后 10 个文件共 134 项通过，覆盖未收到创建回执时按原号恢复、暂停后继续原任务以及另一入口补录密钥。

在实际 npm 包中复现了一次窄屏重试后焦点停在页面主体的问题。退出时改为在引导卸载、工作台解除禁用的同一轮界面更新中恢复焦点。回归用例在引导移除时立即检查活动元素。用无头 Edge 连接回环宿主，在结束时阻断第一次保存，重复以下两条路径各三次。1440 × 900 中文桌面视图按 Esc 退出，只尝试一次保存，进度留在 `finish`。390 × 844 英文深色 Web 视图开启减少动态效果，点重试只追加一次写入，进度为 `complete`。两边都释放引导占用，`document.activeElement` 指向侧栏当前页。

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-10-tour)。Windows x64、Node 26.13.0。可查看[开口移动、结束语和清单实录](../../../assets/0.1.x/first-run/tour.mp4)、[服务选择](../../../assets/0.1.x/first-run/tour-models-zh.png)、[小窗](../../../assets/0.1.x/first-run/tour-small-en.png)和[首页清单](../../../assets/0.1.x/first-run/checklist-zh.png)。

- 在无头 Edge 中配对真实后台。完整介绍覆盖中文和英文、深浅色、1440 × 900、962 × 750、760 × 565、390 × 844。初测发现短窗按钮遮挡和插件卡片过高，调整后补测 360 × 420、620 × 420、320 × 640。实录使用 1280 × 800，采样得 649 种不同的开口路径。所有显示「让我们开始吧。」的采样帧中开口面积均为零。
- 另测 375 × 565、DPR 2、减少动态效果和窗口缩放。设置专页向已配对的桌面视图请求重看，专页不承载介绍。实测 Tab、Enter、Esc、开口内导航与开口外点击、服务表单保留或放弃修改、隐藏和恢复清单。这里用浏览器的两个页面模拟原生窗口关系。
- 21 个 Node 测试文件合计 195 项通过。覆盖已有任务、深链接、关闭后恢复步骤、失效目标重读、未保存编辑保护、预设部分写入后重新确认同一连接、保留固定选择和已存原文。浏览器与测试均未调用真实公共翻译服务。
- 用回环模拟服务验证开启新文本即时预览后填入示例仍为零生成。点击翻译后调用一次，直接复制译文，无需采纳。两段中一段失败时保留原文，清单仍未完成。仅重试失败段后已有成功段仍只请求一次。另在受理后阻断一次任务读取，恢复后仍只有一次导入、一次翻译，沿用原任务编号。

## 11 候选产物联验

[第一轮独立审阅](#第一轮独立审阅) · [第二轮独立审阅](#第二轮独立审阅) · [第二轮候选产物](#第二轮修复后的候选产物) · [本轮审阅后的发行物复验](#本轮审阅后的发行物复验) · [验收边界](#验收边界)

### 初次构建

[实现分支](https://github.com/KongouAirlines/ivoraige/tree/codex/0.1.x-first-run-11-acceptance)。2026-12-19 在 Windows x64、Node 26.13.0、Rust 1.100.1 上，从 [#150 的干净工作树](https://github.com/KongouAirlines/ivoraige/tree/e5989f0e7f95f0bed00375ef21fa7b3a2c6ec968)打出 0.1.0 的本地候选包。安装器使用同一应用目录、本层新增的裁剪介质夹具和一次性本地签名。签名只验证离线清单。未发布安装包、npm 包或更新通道。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige-0.1.0.tgz` | 2,998,346 | `6bb2c5199787bf4c2a7b7a89288a49cb4bb5783374d38e54733019464335b783` |
| `ivoraige-0.1.0-win32-x64.zip` | 71,612,738 | `ae269807634211ff22ecabd33a283a39a053fec5ff47416f0496c44ce6834150` |
| `ivoraige-setup.exe` | 14,401,024 | `1a952646216c99fb31af75d39b74ee627a3df2bf7aad25de5ebc40e30a4a813f` |
| `ivoraige-cli.exe` | 296,448 | `210b654b51108f8966f90228622b30d867c8e5490e483257f29133c298c5b2ff` |
| 完整介质 `media/offline.json` | 1,569 | `4951aa52aa1cd2163d0efb241dcd9c78dcb78b929ae73916876bc30fecc68912` |

### 从真实入口开始

| 旅程 | 操作与观察 |
| --- | --- |
| npm 命令与便携 CLI | 用 `npm install --ignore-scripts` 将实际 tarball 安装到独立项目。无参显示帮助。用终端在 `ivoraige setup` 选择中文界面、英语到日语和已存的回环服务，确认保存后拒绝示例，生成请求为零。向 `ivoraige text` 管道输入一句英文，标准输出只有日语译文，退出码 0。只保留 System32 的 PATH，运行解压包的 `ivoraige.cmd tasks --json`，再用 `text --task` 读回相同结果。服务最后仅收到一次请求。 |
| CLI → 托盘设置客户端 → Web → 桌面视图 | 便携包后台用同一数据目录重开。随包短时设置客户端经本机 IPC 读出中文、英译日和所选服务。MCP 实际连接后读到相同模型。npm 的 `web` 命令配对同一后台，移动端宽度的英文浏览器按已保存的中文进入问候。跳过后首页认可服务和首译，重新启动 npm 后台进入桌面视图仍保留。切换目录得到未选服务、未首译的欢迎页。 |
| 重新配对 | npm 和便携命令各用 `serve --port 0` 打开后台。直接访问受保护接口返回 401，再各运行四次 `web`，每次返回同一地址并在独立浏览器上下文获得 200。覆盖 390 × 844、1440 × 900、中英文和深浅主题。只截取系统打开器收到的本地文件 URL，使用无头 Edge 实际访问。另在 npm 包中模拟打开器失败，临时授权文件清理，后台可继续配对。其他上下文重用已消费的授权被拒绝，地址栏移除凭据，新授权恢复。 |
| 完整工作台 | 分别从 npm 和便携包的已构建 Web 资源走完问候、方向、邀请、侧边栏、文本、项目、服务和插件。选中已保存的回环模型后返回，开口完全闭合显示结束语。清单填入示例时零请求，点翻译后各一次，复制得到直接译文，重开首页两项均完成。剪贴板用页面内替身。双标签实测占用、关闭后接续、保留日语方向。另测独立设置窗口请求重看、隐藏恢复清单、375 × 565 缩放、键盘和取消编辑。 |
| 独立 Agent | 从 npm 包已配对的工作台接口取得配置，用官方 SDK 从另一工作目录连接。无默认模型，导入原句，写入外部译文，提交 Markdown 导出，断开后按原 ID 查回成功，`llmCalls` 为 0。该修订不算首次直接翻译。拒绝预设保持空白，确认后回读 Index-Translate，未产生翻译任务，HTTP MCP 仍关闭。 |
| Windows 离线安装 | 安装器实际读取完整、Web 和仅托盘三份签名目录，Slint 无头渲染的初选依次为桌面、Web 和仅托盘。MCP 和 MinerU 均未预选。单独安装 Web 和仅托盘组合，核对没有桌面、MinerU 或未选的 Web，MCP 未启用，安装未创建业务库。完整介质另走显式选择仅托盘、加装 Web 与 MCP、回退及桌面重装。 |

### 维护、失效和开销

- [安装联验](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs)使用带中文和空格的路径、独立用户目录和仅含 System32 的 PATH。仅托盘运行原生探针和私有管道设置客户端，保存零生成，试译一次。模拟服务退出后，稳定 CLI 用原任务号读取译文。签名正确但无法启动的新运行时被拒绝，原版本仍可用。显式改装 Web、MCP 和 MinerU 后运行时从 26.13.0 切到 26.12.1。已装的 MCP 配置实际连入，语言、服务、托盘完成状态和首译均保留，图形引导仍可开始。
- 升级、回退和卸载后重装桌面均用原任务 ID 取回同一译文，翻译任务数保持为一。桌面拒绝从浏览器降为 Web。在旧式安装测试中 Web 连续启动两次，缺失 `app.js` 时拒绝回退，原活动版本不变，恢复文件后可回退。
- [常驻测试](../../../../test/native/tray-resident-windows.mjs)把真实托盘放入独立 Windows Job。首读稳定后取两次样本，再发 64 个通知。记录累计 CPU 时间、工作集、私有提交、句柄、进程数和鉴权读取次数。计数仅覆盖托盘进程树，常驻后台、系统调度唤醒和更新助手需要分开测量。

### 复测边界

按[安装器构建说明](../../../../installer/README.md)准备桌面、托盘和便携目录，再给 `scripts/build-setup.mjs` 传桌面可执行文件和另一个受支持的 Node 可执行文件。用生成的 kit 跑 `node test/native/setup-kit.mjs <kit> --headless`。设置 `IVORAIGE_TEST_KIT` 后按第 03 层的 Cargo 命令跑完 5 项含真实介质的测试。旧式安装用 `node test/native/managed-install.mjs --headless`。本地密钥每次重新生成，产物哈希只标识该次构建。

未在用户会话操作 Explorer 托盘、系统剪贴板、开机登录、前台桌面窗口或默认浏览器。真实登录、自启偏好和完整安装后窗口切换、系统缩放、长时间功耗、在线下载更新及非 Windows 原生安装仍待对应环境验证。所有生成只到本机模拟服务，未实测公开服务的可用性、费用或额度。

### 第一轮独立审阅

三名审阅者分别检查共享状态和协议、安装及命令入口、工作台与真实首译。范围为 [设计基线至首轮候选](https://github.com/KongouAirlines/ivoraige/compare/2aa16e5d150d9d580d89ed7c2c246a3d51b37034...489f7a9450d18fcf9d88cdb614f40d6382b53670)。以下实测由维护这组改动的开发者在独立 Windows x64 目录中完成，审阅者只读核对实现与证据。

| 发现 | 处理和验证 |
| --- | --- |
| 附加现有后台时，800 KiB 管道文本经 Base64 编码超出请求帧。界面与帮助允许 7 MiB。 | [376b088](https://github.com/KongouAirlines/ivoraige/commit/376b0884a5f82a4c21119b46b48e7fffe3818380) 为超出内联余量的输入创建私有临时文件。800 KiB 分别在临时内核和附加后台通过。7 MiB 边界用空白填充和短句验证排队导入与失败清理，未向模型提交 7 MiB 长提示。 |
| 确认服务后，另一窗口在导入期间改写同一连接地址。修改前，回环替代地址能收到原文。添加服务也可能覆盖另一个入口新保存的语言。 | [376b088](https://github.com/KongouAirlines/ivoraige/commit/376b0884a5f82a4c21119b46b48e7fffe3818380) 与 [493f6ac](https://github.com/KongouAirlines/ivoraige/commit/493f6ac8211ce594db1ce25331540b66a4b05e6f) 将路由版本核对放在翻译受理时。复测两个地址均未收到误发。语言和方向提交时核对各自原值。只对明确冲突且本次编辑字段未变的进度重试一次。 |
| 托盘中止等待丢失翻译号，CLI 和托盘可能把原文回显当成成功试译。 | [376b088](https://github.com/KongouAirlines/ivoraige/commit/376b0884a5f82a4c21119b46b48e7fffe3818380) 在私有管道上先返回阶段与任务号。停止短时客户端后，新客户端读回原结果，任务和请求各一。Slint 无头快照核对读取按钮和可复制命令。回显不完成首译。 |
| 独立 MCP 客户端缺少自定义登记路径。Web 目录只有首页也可发起配对。 | [2736da1](https://github.com/KongouAirlines/ivoraige/commit/2736da1f21464fffa5d416b3f17648fef8fdbc4c) 让复制配置携带真实登记目录。移除 SDK 测试注入后，用新工作目录原样连接。启动器在发放授权前检查宿主的首页、脚本和样式，分别移除后均拒绝打开。 |
| 从示例点「新文本」可能被即时预览再次发送。结束进度写入失败时操作被遮挡。只补凭据或重试入口偏好未刷新服务状态。 | [493f6ac](https://github.com/KongouAirlines/ivoraige/commit/493f6ac8211ce594db1ce25331540b66a4b05e6f) 清除一次性示例，防抖期后仍无请求。拦截最后一次写入后可退出。测过跨窗口保存、偏好重读、仅更新凭据和免密预设显示。普通连接保留凭据状态。不新增风险弹窗或服务分类。 |
| 创建回包丢失时没有任务号可查。成功后读取文档或结果失败也可能再次提交。 | [376b088](https://github.com/KongouAirlines/ivoraige/commit/376b0884a5f82a4c21119b46b48e7fffe3818380) 和 [493f6ac](https://github.com/KongouAirlines/ivoraige/commit/493f6ac8211ce594db1ce25331540b66a4b05e6f) 在受理前分配请求号。同号请求直接报告冲突，关联的原任务可只读查询，无需保存正文指纹。受理期间、完成之后、换宿主后都不能重复入队。 |

[工作台回归](../../../../test/workbench-tour.test.mjs)对导入和翻译分别执行两项对照。一次将真实 POST 送达回环宿主，确认成功响应里的任务已存在，丢弃回包并暂时阻止后续读取。模拟同标签页重载后，只读找回原任务。丢失导入回包不会自动发起翻译，丢失翻译回包只产生一次模型请求。另一次在发送前阻断 POST，确认没有相应任务，用户明确重试沿用原请求号。创建故障四项及直接结果读取故障一项在修复前均失败，修复后全部通过。[同号并发与重启](../../../../test/first-run.test.mjs)另测真实存储。

首轮修复后，38 个测试文件共 335 项，334 项通过，1 项按平台跳过（非 Windows 默认打开器失败）。Rust 4 项通过，需实际介质的第 5 项另测。扩大范围时发现模拟服务未提供路由版本，以及凭据文案误覆盖普通连接，修复后重跑了相同范围。

[Windows 常驻测量](https://github.com/KongouAirlines/ivoraige/actions/runs/50481529416/job/155764447282)对应首轮候选 `489f7a9`。工作台未打开，托盘进程树只有 1 个进程。空闲两次采样相隔 2006.937 ms，句柄均为 174，工作集 12,435,456 字节，私有提交 1,966,080 字节，累计 CPU 时间均为 62.5 ms，没有额外宿主读取。随后 64 条通知合并为 1 次读取。退出托盘后进程数为 0，后台仍运行。这个短时样本不能推断整套后台资源或长期唤醒次数。

### 第二轮独立审阅

三名新审阅者分别复核协议与存储、实际入口与发行物、桌面与 Web 工作台。审阅对象是 [`2aa16e5..b70e010`](https://github.com/KongouAirlines/ivoraige/compare/2aa16e5d150d9d580d89ed7c2c246a3d51b37034...b70e010ccb908304c31d3cf7cbd5b160e0c70bee)，其中包含[第一轮修复](https://github.com/KongouAirlines/ivoraige/compare/489f7a9450d18fcf9d88cdb614f40d6382b53670...b70e010ccb908304c31d3cf7cbd5b160e0c70bee)。随后三人分别对 [`b70e010..b9e4c9a`](https://github.com/KongouAirlines/ivoraige/compare/b70e010ccb908304c31d3cf7cbd5b160e0c70bee...b9e4c9a254537459062c3bff7c89f8d7bfe993f8) 做了针对性复核，未发现尚未处理的阻塞问题。审阅依据为差异、测试代码和已有运行记录。下面单列候选包的实际运行结果。

| 复核发现 | 修复与实测 |
| --- | --- |
| 托盘与部分启动脚本只检查首页和脚本。缺少样式时，选择入口后才能发现工作台不完整。 | [5a4f140](https://github.com/KongouAirlines/ivoraige/commit/5a4f140d5a8f63347e68884a8c4e99ceab20ae83) 在原生菜单和命令启动前检查三个必需文件。桌面和浏览器在配对前检查宿主响应。[原生测试](../../../../test/native/tray-actions-windows.mjs)分别移除、置空、恢复每个文件，核对菜单决策。另取便携包资源副本，确认缺失或空样式回到托盘，修复后可打开 Web。 |
| 命令行与托盘在翻译已受理但客户端还未拿到回执时，仍然只显示导入号。 | [7e817b2](https://github.com/KongouAirlines/ivoraige/commit/7e817b2ca5b8c62ed0e288ca52b12fa2160250ff) 在翻译提交前生成可查询的任务号，区分提交中与已受理。[CLI](../../../../test/cli-text.test.mjs)在实际 IPC 请求成功后丢弃回包。[托盘](../../../../test/tray-setup.test.mjs)让宿主停在已入库、尚未应答的边界后中止等待。两项修复前都只能找回导入号，修复后均按原号读到译文，模型只收到一次请求。 |
| 导入未发出就重载，示例也随编辑器消失。暂停任务同时出现翻译和恢复按钮。 | [b9e4c9a](https://github.com/KongouAirlines/ivoraige/commit/b9e4c9a254537459062c3bff7c89f8d7bfe993f8) 使用内置示例标记和语言重建示例，自填内容则提示重新输入。两种路径都不在浏览器会话中保存正文，确认后沿用原请求号。[暂停与重开回归](../../../../test/workbench-tour.test.mjs)覆盖原任务恢复。记录层原有同文档互斥，暂停时误点会报冲突，未发现该条件造成重复计费。 |

**复测范围**　Windows x64 本地 44 个测试文件共 390 项，388 项通过，2 项按平台跳过，分别涉及 Unix 套接字目录和非 Windows 默认打开器。另跑原生资源探针、Slint 无头渲染与实际安装介质检查。GitHub 上的[原生 WebView2 验证](https://github.com/KongouAirlines/ivoraige/actions/runs/50485971758/job/155777985208)和[托盘构建检查](https://github.com/KongouAirlines/ivoraige/actions/runs/50485971677/job/155777985408)对应 `b9e4c9a`。运行器实际打开原生工作台和独立设置窗口，验证两者共用同一后台，关闭窗口后翻译可完成。窗口内交互步骤只在手动指定时运行，本次跳过。下表的页面交互使用无头 Edge。

### 第二轮修复后的候选产物

下表产物均基于 [`b9e4c9a` 的干净工作树](https://github.com/KongouAirlines/ivoraige/tree/b9e4c9a254537459062c3bff7c89f8d7bfe993f8)。应用版本 0.1.0，构建环境与上面相同。npm 包安装时禁用安装脚本。Windows 安装器本地签名的离线清单仅用于此次验收。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige-setup.exe` | 14,455,296 | `88006907b36271271b1d0c7fa8929d246264eda43b85f0c9e84b7dfcf0549cad` |
| `ivoraige-cli.exe` | 296,448 | `210b654b51108f8966f90228622b30d867c8e5490e483257f29133c298c5b2ff` |
| `media/offline.json` | 1,569 | `675709eff873bacad2bddddbc7e50322564ea68c2ad0163c99fbe32d6cef6727` |
| `fixtures/core/offline.json` | 993 | `86283f1091b30ad31fced05dc382a98cd472d53dac38b817ff9fef86c7bf66b2` |
| `fixtures/web/offline.json` | 1,185 | `b533ce13b76df7e809be4a140c8e4566d50acc299e5681a200de2fc064a6651a` |
| `ivoraige-0.1.0-win32-x64.zip` | 71,618,372 | `9bdc2607b29807a1e54f8f6ad3b831df64ad27add91ea7af5083e129b5d0f6d7` |
| `ivoraige-0.1.0.tgz` | 3,004,107 | `d75709e52de6de4b8ccf4c3dc05fbcddd052b6cefd99434228bedcc21046cb2b` |
| `ivoraige-tray.exe` | 463,360 | `5bae439ab6509a16cdc4b05cb08bbe21c35b769bff5c9acc833107d9365b4ec0` |

| 实际对象 | 结果 |
| --- | --- |
| npm 命令与便携包 | 在独立终端用实际安装的 `ivoraige setup` 保存中文界面、英语到日语、已有回环模型并跳过试译。用管道翻译一句话。将 PATH 限制为 System32，解压包的 `ivoraige.cmd tasks --json` 只列出一项成功的直接翻译，`text --task` 返回相同译文，最后一共调用模型一次。 |
| 附加已有后台的大输入 | npm 命令实际管道输入 7,340,032 字节，便携命令输入 819,200 字节。使用空白填充和短句。各自产生一次模型请求，按原号读回后没有遗留临时原文目录。 |
| 同数据目录接续 | 便携包后台、短时托盘设置客户端和从独立目录连接的 MCP 客户端读到原语言或服务。npm 命令配对该后台，英文浏览器以中文显示欢迎页。跳过后清单自动勾选已有服务和首次翻译。重启为 npm 后台后桌面视图保留进度。改用空目录出现独立问候，未选服务。 |
| 配对与工作台 | 两种包分别以四组语言、尺寸及主题组合配对已有后台。模拟系统打开器失败后重开成功，已用授权拒绝重复消费。无头 Edge 走完中英文、浅色与深色、正常与减少动画的设置和介绍。1440 × 900 和 390 × 844 均确认焦点开口与介绍文字分离，结束语出现时开口为零。另测重复标签页、键盘、375 × 565 缩放、表单取消和清单恢复。 |
| 首译断线对照 | 两个包分别覆盖 TXT 导入与直接翻译，把「已受理后丢弃响应」和「未向宿主发出」各跑一次，共 8 条。用无头 Edge 实际重载。前者用 `route.fetch({ maxRetries: 0 })` 送达请求，确认响应成功且宿主已有任务后才丢弃回包，重载后按原号读取。后者等待用户明确重试，使用同一请求号。只恢复到导入完成时仍须点击翻译。每条最终均为一份文档、一个导入任务、一个翻译任务、一次回环生成。 |
| 独立 MCP | 按原样复制已配对工作台返回的 stdio 参数，用独立工作目录的官方 SDK 连接。在无模型时导入、写入外部译文、导出、断开并按原任务重读，`llmCalls` 为 0。分别拒绝和同意预设，未创建翻译任务，HTTP MCP 保持关闭。 |
| Windows 离线安装 | [安装器测试](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/installer/src/main.rs) 5 项全部通过，含实际介质。三种介质初选分别为桌面、Web、仅托盘。按上面的[复测步骤](#复测边界)运行完整的 [`setup-kit.mjs`](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs) 无头联验。裁剪介质未装入未选组件。仅托盘在私有管道完成设置和一次试译。无效运行时未替换现有安装。改装组件并将 Node 26.13.0 切换至 26.12.1 后，MCP 可读原有偏好。回退、保护外来文件、卸载、重装桌面及按原号读取均通过，翻译任务仍只有一个。 |

### 第二轮候选的自动化检查

以下取自 `b9e4c9a` 对应的 `npm run test:ci`。三个环境均完成实际 npm 包的隔离安装、重装和移除。各行包含相同的跨平台用例，与本地定向回归也有重叠。

| 运行器 | 总数 | 通过 | 跳过 | 失败 |
| --- | ---: | ---: | ---: | ---: |
| [Ubuntu](https://github.com/KongouAirlines/ivoraige/actions/runs/50485971676/job/155777985462) | 1365 | 1310 | 55 | 0 |
| [macOS](https://github.com/KongouAirlines/ivoraige/actions/runs/50485971676/job/155777985377) | 1365 | 1311 | 54 | 0 |
| [Windows](https://github.com/KongouAirlines/ivoraige/actions/runs/50485971676/job/155777985192) | 1366 | 1353 | 13 | 0 |

[Windows 常驻日志](https://github.com/KongouAirlines/ivoraige/actions/runs/50485971676/job/155777985192)中，工作台关闭时托盘进程树只有 1 个进程。空闲采样相隔 2009.739 ms，两次均为 174 个句柄、工作集 12,447,744 字节、私有提交 1,978,368 字节，累计 CPU 时间均为 15.625 ms，额外宿主读取为 0。随后 64 条通知合并为 1 次读取。退出后托盘活动进程为 0，宿主仍在运行。短时采样未计入宿主和更新助手，不能据此推断整机长期功耗。

### 本轮审阅后的发行物复验

在 Windows x64 上从干净提交 [64fa89c](https://github.com/KongouAirlines/ivoraige/commit/64fa89c8c6667bcc148fd50a1b4f8e6519cee9eb) 重建 0.1.0 的 npm 包、便携 ZIP 和本地签名的离线安装介质。Node 26.13.0，DSH `639ed015`。各项修复在引入对应功能的 PR 中单独验证，并在 #151 重跑安装与跨入口测试。

| 功能 | 修改与证据 |
| --- | --- |
| 命令行和托盘 | [f25f4a9](https://github.com/KongouAirlines/ivoraige/commit/f25f4a97548daa01ddd1104ffab697902a256e30)、[884e706](https://github.com/KongouAirlines/ivoraige/commit/884e706a1255959ebb4b04c4cb38a4926216fed5)、[3d54f53](https://github.com/KongouAirlines/ivoraige/commit/3d54f538509783bcde1ccaa822d79bf037774fe9) 覆盖大输入、确认后改址、原文回显、保存中断和按原任务号查回。见[直接翻译](#04-cli-直接翻译)、[命令行设置](#05-cli-初始化)、[托盘设置](#06-仅托盘基础设置)和[协议表](../../../requirements/v2.0/03_API-protocol_v2.0.md)。 |
| 独立 MCP | [62acc82](https://github.com/KongouAirlines/ivoraige/commit/62acc8224125ac810235e9a3c73d3cd50a9d8764) 在复制配置中保留实际登记目录。独立工作目录的 SDK 进程自行连接、重连并读回同一任务。见[首次连接](#07-mcp-首次连接)。 |
| 工作台 | [05684a5](https://github.com/KongouAirlines/ivoraige/commit/05684a5036788b7d8d33f71f889811f1fdf013e5) 在引导卸载并解锁工作台的同一轮更新中交还键盘焦点。此前用 `625da9d` 的 npm 包复现窄屏重试后焦点落在页面主体。见[介绍与首译](#10-页面介绍与首次翻译)。 |
| 安装和更新 | [8221205](https://github.com/KongouAirlines/ivoraige/commit/82212051d729ff312d1a1e7f85d55a6555435467) 提取各组合共用的启动模块清单。[构建与更新测试](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/shell-updates.test.mjs)分别移除和清空 `src/web-assets.mjs`。两种情况都无法构建。对已签名的缺件包，更新时拒绝切换，重开仍是原安装。 |

**本机回归**　运行 `node --import ./test/fixtures/host-test-env.mjs --test --test-concurrency=2 --test-timeout=180000 "test/*.test.mjs"`，1375 项中 1360 项通过，15 项按平台、文件系统权限或可选依赖等条件跳过，无失败。`npm run check:ui` 41 项通过。安装器 Rust 5 项通过，包含实际介质。较早在 `8221205` 上有一次样本库检查执行 `git status` 超时。单独重跑及本次完整复跑均通过。

**产物核验**　`scripts/verify-candidate.mjs` 对照干净提交复核了 npm 包与 ZIP 的构建证据和包内文件。三种介质中的 14 个入口及相关源码文件均与该提交一致。只有 Web 和桌面包含工作台资源，只有桌面含原生桌面程序。下表为本机测试产物的字节数和 SHA-256，三份清单仅用于测试。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ivoraige-0.1.0.tgz` | 3,006,407 | `a116c47294e77151e57f5f744b19ace1b165ff4afd0b3fa49882df373f7f716b` |
| `ivoraige-0.1.0-win32-x64.zip` | 71,621,413 | `feac2044a8478e0d2d66b466faeb21d7392e053bba5320ed0412d34596516085` |
| `ivoraige-setup.exe` | 14,490,112 | `fcafd76ba5d8bd69a6f8d4c276cc6b762d3e0e60351d8872e797b012020db1fd` |
| `ivoraige-cli.exe` | 296,448 | `210b654b51108f8966f90228622b30d867c8e5490e483257f29133c298c5b2ff` |
| `media/offline.json` | 1,569 | `8b3efc025be5af82e0eab4a909911cd521e08b9e7532598fb6b2dd79367d51c5` |
| `fixtures/core/offline.json` | 993 | `9637513ba501cd6ac709be2f9fa1fa8376112f99f340fe182d90749158f8d84f` |
| `fixtures/web/offline.json` | 1,185 | `06b26849956a82bb61858823cc62e0dd127cbd91e1e627b4821b3aa7ca7ec74b` |
| `ivoraige-0.1.0-win32-x64-core.tgz` | 23,138,090 | `217364103d18ad7aad501ac39b072dbdc5702ccc4fa78fed794fc281e86623d0` |
| `ivoraige-0.1.0-win32-x64-web.tgz` | 24,291,325 | `0fa976b15552eea61b89290696e568b16d72d2952844a3fa86544896affa641d` |
| `ivoraige-0.1.0-win32-x64-desktop.tgz` | 27,301,134 | `dc573e75168e8ccb1c3894c0e4b0e6908451cb4e4914224fabde420c86fe54b9` |
| `ivoraige-tray.exe` | 463,360 | `5bae439ab6509a16cdc4b05cb08bbe21c35b769bff5c9acc833107d9365b4ec0` |

- **长文本**　分别安装 npm 包和解压 ZIP，连接各自的常驻后台。管道分别传入 7 MiB 和 800 KiB 的空白填充短句。每包各生成一次，按原任务号读回译文，未留下临时输入。
- **示例和改址**　两个包各自开启即时预览，从清单试译后点击「新建文本」。等一秒仍为空，预览接口只有两次 GET 读取设置，生成 POST 为零，模型仅调用一次。另一组在导入后、提交翻译时改写同一连接的地址。两个回环服务均未收到生成请求，未产生翻译任务，输入仍在。
- **介绍进度保存失败**　每个包在无头 Edge 中重复两轮。阻断首次写入 `tour: complete` 的请求，1440 × 900 中文桌面视图按 Esc 退出，390 × 844 英文深色 Web 视图开启减少动态效果后点击重试。8 次均释放占用并恢复侧栏当前页焦点。退出时总共尝试一次保存，进度为 `finish`。重试时总共两次，进度为 `complete`。
- **创建任务时断线**　分别在两个包的导入和翻译阶段模拟「受理后丢失响应」和「发送前中断」。8 次都在原标签页重载。受理后按原号读取，未送达时等用户确认再用原号重试。每次最终均为一份文档、一个导入任务、一个翻译任务和一次回环生成。
- **跨入口补录**　在[仅托盘安装](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-recovery-kit.mjs)中用脚本模拟终端输入，运行 CLI 设置，让模型列表在路由保存后写入失败。CLI 报告已保存的连接与短编号，退出码为 4。重启后台后从独立托盘设置进程按短编号找到原连接。未确认时无写入，确认后只保留原连接，无任务。CLI 进度仍待设置，托盘进度完成。
- **安装和回退**　[Windows 无头安装联验](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs)覆盖裁剪介质、仅托盘首译、独立 MCP、切换组件与 Node 运行时。移除回退目标 core 的 `src/web-assets.mjs` 后，回退失败，活动 Web 安装和原任务保留。恢复文件后回退成功，卸载重装仍能读回同一译文。应用始终为本次 0.1.0 构建。

这些测试使用同批构建的客户端和后台，生成请求只发往本机回环。未操作前台窗口或系统登录项。其他验收边界见下节。

### 验收边界

- 浏览器只在同一标签页、同一来源与数据目录中用会话记录自动找回请求号。未发送的自填原文需重输。关闭整个标签页或从外部强制结束 CLI 进程，可能来不及显示或保留任务号。重新提交前可用同一数据目录的 `ivoraige tasks` 查询已受理任务，再用 `ivoraige text --task <任务号>` 读取翻译结果。
- Windows 本次实际安装、改装和回退都使用同一候选应用，变更的是组件与运行时。未验证跨应用版本升级、在线更新通道或非 Windows 原生安装。未发布产物。
- 本机未操作用户的 Explorer 托盘、开机登录、默认浏览器、系统剪贴板或前台桌面窗口。安装后完整的原生窗口交互、实际登录与自启仍待手动验收。所有生成均使用本机回环服务，未核实在线预设的当前可用性、实际费用或额度。

<a id="service-trial"></a>

## 12 按服务试译与 Windows 实装复验

2026-12-20 在 `main` 的 [f79c52e](https://github.com/KongouAirlines/ivoraige/commit/f79c52e65907d7938a90d19b3de1822389f495f9) 上继续[首次体验验收](../first-run-entries.md)，验证分支为 `codex/0.1.x-service-trial`。以下为分支构建和本地签名介质。第 11 节描述当时的验收范围。

### 一句公开例句

在全新测试目录中保存哔哩哔哩 Index-Translate-35B-A3B 预设，清除默认模型。在 Web 服务页选中该行的「试译」，确认后向 [官方示例](https://github.com/bilibili/Index-Translate/blob/6fcf0b8ade49d7e14e996160b6bd61ff99e1bf8a/inference/llm/call_api.py)所用的 `https://index-translate.bilibili.com/v1/chat/completions` 发送 **1 次**生成请求。模型收到的例句为 “The sun rises in the east.”，返回「太阳从东边升起。」。上游和本地请求均返回 HTTP 200，单次观测约 755 ms，输入 51、输出 7 tokens。生成前后设置相同，任务数为零。单次响应不能证明长期可用性、价格或额度。下列其他试译均使用本机回环服务。

桌面和 Web 的「服务」页按已保存的连接与模型定位。展开、切换例句和关闭均不生成。明确发送后调用这一行一次。只允许[四个内置样例](../../../../src/setup-samples.mjs)，不接受任意原文、地址和凭据。试译接口不保存文档、任务或清单进度。停止等待会取消本次请求，已经送达的请求可能产生用量。失败后由用户决定是否再次发送。

- [模型层](../../../../test/translation-model.test.mjs)、[公开预设](../../../../test/index-translate.test.mjs)、[界面](../../../../test/settings-ui.test.mjs)覆盖两个连接中的同名模型、非默认服务、无凭据、配置失效、取消、错误脱敏和返回顺序。
- Edge 的 13 组回环界面检查共收到 17 次调用，覆盖中英文、深浅主题、窄窗及断点两侧、减少动态效果、强制颜色、键盘和失败重试。未见服务行横向溢出或不足 44 CSS 像素高的操作按钮。720 × 450 的高像素密度浏览器视口只测布局。Windows 200% 缩放另用安装版验收。

### 真实安装与系统登录

在关闭外网的 Windows 沙盒和独立临时账户中操作真实窗口、Explorer 和登录启动项。电脑上的个人启动项未改动。沙盒初始系统根目录向 Authenticated Users 授予了删除权限，产品拒绝确认宿主目录。仅在可销毁的沙盒内收紧该条根目录权限后再测，保留产品的权限校验。这个条件限制了结果向其他系统配置的外推。

- **干净系统**　此前介质的安装器与稳定 CLI 依赖外部 `VCRUNTIME140.dll`，干净系统的安装器退出码为 `0xc0000135`。两者改为静态链接 VC 运行库。[组包脚本](../../../../scripts/build-setup.mjs)逐个检查导入表。无该 DLL 的沙盒实际打开安装器，默认选中桌面。改选仅托盘并完成安装，检查未安装 Web、桌面、MCP 或 MinerU。完成页同时启动后台默认开，登录自启默认关，开启后启动项指向稳定启动器的 `--login`。
- **后台运行中重启**　在同一应用版本上复现了重新登录后只有托盘、后台状态长期未知。原进程已结束，原端点登记仍在。[启动检查](../../../../src/host-client.mjs)在写锁内外核实同一私有管道不存在，重新确认数据目录和端点身份，再由正常启动流程重新取得所有权。[原生托盘测试](../../../../test/native/tray-recovery-windows.mjs)和[宿主测试](../../../../test/host-observation.test.mjs)覆盖后台异常退出、活跃写者、旧菜单遇到已恢复实例和只读查询。
- **自启与关闭**　两次连续重启后，已安装 CLI 均报告 `ready` 且后台实例标识不同。每次登录后只有一个来自该安装的托盘和一个常驻后台，没有打开工作台或首次设置。关闭自启后，启动快捷方式消失，系统启动约 87 秒后该安装仍无进程。手动打开后状态从 `ready` 经指定实例正常退出变为 `absent`。
- **仅图标**　保留登录自启、关闭同时启动后台。系统启动约 104 秒后，单次采样只有托盘，私有内存约 1.83 MiB，工作集约 12.17 MiB，无常驻 Node 或该安装的 WebView。该读数只描述这一时刻。旧的端点记录可能使被动查询继续返回 `unknown`。补上「检查并启动后台」后重新安装，实际登录约 110 秒时托盘私有内存 1.84 MiB，工作集 12.19 MiB。读取菜单没有启动后台。用[测试驱动](../../../../test/native/tray-driver.cpp)选择该菜单项，得到一个 `ready` 后台，偏好仍为只启动图标。关闭自启后再次登录，约 76 秒时没有来自该安装的进程。
- **桌面窗口**　初测发现额外的可见 `ConsoleWindowClass`，改为 Windows GUI 子系统并[检查实际安装文件](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs)。另一次在 192 DPI、工作区 3046 × 1554 的沙盒中，初始窗口底边到达 y = 1650。改用 Tauri 的工作区限制和居中后，窗口边界为 (343, 32) 至 (2729, 1537)，语言选择和翻译方向两页的「继续」都完整显示。托盘打开的独立设置窗口为 (663, 77) 至 (2409, 1492)，同样位于工作区内。限制只在创建窗口时应用。
- **工作台**　全新桌面安装只包含工作台所需组件。实点问候页、语言球、英译中、启动行为、五步介绍和镂空侧边栏。无服务时选「稍后设置」，回到首页清单只完成基本设置与认识工作台两项。另一次跳过设置可直接到首页。用已安装 CLI 保存非默认回环服务，点击「发送试译」得到「太阳从东方升起。」，模型只收到一次请求，默认选择与配置版本不变。回环服务退出后界面提供重试。调整窗口尺寸后再次验证预览 0 次、发送 1 次。随后关闭并从安装入口重开，显示首页，服务仍在且未被设为默认。清单为 0/4，未把单独试译当作首次正式翻译。
- **关闭与重开**　独立 Windows 测试桌面运行[原生界面检查](../../../../test/native/welcome-windows.mjs)和[带实际渲染的任务恢复](../../../../test/native/owner-window-windows.mjs)。关闭工作台释放了本次跟踪的全部 5 个 WebView2 进程。重开恢复同一任务并显示完成，回环生成共 1 次。

### 复验介质

以下 SHA-256 标识本地测试构建。安装器包含该次构建的一次性测试公钥，重新组包后摘要会变化。

| 文件 | SHA-256 |
| --- | --- |
| `ivoraige-setup.exe` | `77fba7b3964d74d3ddb02c1e6ed4691cc505c255e8b83371ea0348f246d1182d` |
| `ivoraige-cli.exe` | `7db5cd32da5158d5e5e24fdd132fb6686253cc83f9b055ecd836c3279927182b` |
| `ivoraige-tray.exe` | `6c32a3e788a8b7555e6dbadee8c0ba9d694a8ab5ac56047a2dd60db524b41ac4` |
| `ivoraige-desktop.exe` | `fff9e714296b0ee30d3e44d22046c86b0d429b0a3be0867d15b7e8952b209ecc` |
| `ivoraige-0.1.0-win32-x64-core.tgz` | `ac1b002fa0b2bca538ef4da01c6020ac4a044acbcf26081dd4bf24488ff72adf` |
| `ivoraige-0.1.0-win32-x64-web.tgz` | `6d9bcce6bbd62656303db8fbe23f9e1799fd9349f60b67ceaa06c4c81ffd0572` |
| `ivoraige-0.1.0-win32-x64-desktop.tgz` | `0a9d68058a4bd0f309d4d4613313d9b9478c7ebb9b52b567242717f5d849a3f4` |
| Windows x64 便携 ZIP | `f036a08c5adf2a80f370cacb1bd509bf50de19c4f3b8150a53d15fbb62994c42` |

连续重启、仅图标和窗口检查分多次构建执行。实点恢复菜单时使用的安装器摘要以 `acc02d54c6d5` 开头，其仅托盘归档、托盘程序、CLI 和 Web 归档与表中一致。该次桌面归档以 `4592f1427230` 开头，完成五步介绍后补上初始窗口尺寸修复。

### 回归与边界

使用 Windows x64、Node.js 26.13.0 和仓库固定版本的 DSH。首轮全量测试出现临时目录位置和超时相关的失败。改用独立用户临时目录、两个并发工作进程，两次全量回归均通过 1368 项，跳过 15 项，失败 0 项。另有 UI 检查 41 项、原生托盘动作 3 项、桌面 Rust 测试 4 项和安装器 Rust 测试 5 项通过。安装器测试包括从实际介质刷新。安装器格式检查通过。桌面 `rustfmt` 仍有 5 处差异，和上述 `main` 基线逐行对比相同。

- [安装与回退](https://github.com/KongouAirlines/ivoraige/blob/1e28f378b6df432f59d86dd17485941c2c5e3575/test/native/setup-kit.mjs)验证离线组件裁剪、已安装 CLI 与托盘共用配置、原生试译、MCP、替换运行时、损坏介质拒绝、回退、卸载重装与原任务保留。该测试使用隔离数据目录，没有执行在线更新。
- npm 包通过离线重装、设置、解析、冻结导出、MCP 和静态 UI 检查。Windows 便携包通过最小 PATH 下的运行时、命令帮助与 SQLite 启动检查。
- 安装、登录和窗口结论只覆盖上述 Windows 环境。同一应用版本的组件切换与运行时替换不能证明跨应用版本升级。未验证正式发布签名、在线更新通道或其他操作系统的安装。
