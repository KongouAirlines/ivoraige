# 首次体验实施与验收

[交付顺序](../first-run-delivery.md) · [各入口](../first-run-entries.md) · [工作包](../work-packages.md) · [#139](https://github.com/KongouAirlines/ivoraige/issues/139)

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
