# Windows 0.1.1 安装成品联验（13B）

2026 年 12 月 31 日，Windows x64。[#191](https://github.com/KongouAirlines/ivoraige/pull/191) 的干净提交 [85f95d6](https://github.com/KongouAirlines/ivoraige/commit/85f95d6d9af4429b40c64d81987f0a8956647a01) 通过[新装和升级两条路径](../rollout.md#首发还需完成的改造)。安装器使用临时开发签名，更新源位于沙盒内。**下列摘要仅标识本次测试文件，不能用于核对公开下载。**

## 构建和环境

本地证据根目录为 `evaluation/runs/acceptance-0.1.1-13b/`。核对 `rehearsal-0.1.1-85f95d6dc/checked.json`、`archives.verify.json` 与 `SHA256SUMS.txt`。测试记录和二进制保存在本地。

| 测试文件 | SHA-256 |
| --- | --- |
| `ivoraige-0.1.1-windows-x64-offline.exe` | `41c0e44b99619a5c929988cb214bee5e9956b686efa2f45f5fc7cee418dc87e9` |
| `ivoraige-0.1.1-windows-x64-online.exe` | `10dde96a71b7feceed43588a1e92c289b6add08ed030523964e4461ad3ff7fac` |
| `ivoraige-0.1.1-windows-x64-channel.tar` | `1399573075ce712dc2909d74f70b91e05d6456f69deb80f5918bfa1def10e5ff` |
| `ivoraige-0.1.1-win32-x64.zip` | `3bea1d9f65b281546681b2ab5a67e79c2a7ec0abfe91c6483c5616bce294a97d` |
| `ivoraige-0.1.1.tgz` | `4e4f175a1723e1a54b2020b51fb9a34913d8b658682e804b532cf3cb910def1d` |
| `ivoraige-mineru-adapter-0.1.0.tar.gz` | `60e7415c0c4356cfd018f7420022179fa03167106a2c6ff94b4b77302efa9fef` |

两条路径在同一个断网 Windows Sandbox 中依次验证，VC++ x64 运行库已就绪。安装插件时，发行接口和适配器由本地映射提供，Python、100 个依赖包和 15 个模型文件均取自本机预置的真实文件。新装卸载后另存该轮样例库，再从空白用户状态开始升级测试。

## 安装和升级

- **新装**（`validation-0.1.1/fresh/results/verified/`）。无程序、无用户库时从资源管理器双击离线 EXE。中文向导默认选中桌面和托盘，点「完成」关闭向导后才打开工作台。关闭窗口后可从托盘重新打开。随后静默修改安装，补上 Web。见 `first.json` 和 `guest.json`。
- **升级**（`validation-0.1.1/upgrade/results/`）。安装未发布的 [0.1.0](https://github.com/KongouAirlines/ivoraige/commit/aeeb6cff4d7444630311057c93c26f70808c30c5)，创建项目、术语库和 Markdown 译稿。用 CLI 检查并缓存签名更新，停止本地更新服务后从缓存升级到 0.1.1。安装标识及 CLI 和 Web 组合保持不变。原项目可继续编辑，将译文「升级样本」改为「修订后的升级样本」。重放升级前后两份快照，导出摘要各自与保存时一致，模型调用均为零。见 `session.json`、`upgrade.json` 和 `data-replay.stdout.log`。

## 两条路径共用的 PDF 验收

1. 用 Edge 操作已安装的 Web 工作台，在插件页搜索「扫描 OCR」。核对来源、下载量、模型与条款，确认安装 MinerU 4.5.8。完整退出并重开后，详情显示「已就绪」，可选择 PDF 输入。见各自的 `plugin-browser.json`。
2. 用已安装的 CLI 以 Basic 导入单页合成样例 `mixed.pdf`，得到 13 个可编辑单元。人工将 Abstract 改为「摘要」并采纳，退出宿主后重新打开，按快照导出 PDF、Markdown 和 JSON。两次生成的 PDF 逐字节一致，SHA-256 为 `e44cd8bb4de23f9f891c69b64ce496ee4354f4eef81aefa95f21a0abdb93add4`。对照页面可见双栏、表头及三行数据，字号、换行和表格样式有变化。
3. 停用、再启用及移除插件后，原件、修订、快照和已导出文件均保留，移除后仍能导入 TXT 和 Markdown。全程未新增翻译任务。见各自的 `installed-pdf/report.json`。最后均通过 Windows 登记的卸载器卸载，确认用户库仍在。

## 归档与许可文件

- 便携 ZIP、频道内的 CLI 组件和 npm TGZ 均有 Windows x64 原生宿主、双语 README、`THIRD_PARTY.md`、`LICENSE`、`COPYING`、`COPYING.LESSER` 及 DSH 和依赖许可。便携和 CLI 组件还带有 pnpm 11.29.1 及补充声明。频道内的运行时、页面、桌面和托盘组件分别有 Node.js、字体、桌面和设置模块的许可或告知文件。
- `--registry` 生成的 TGZ 为 `ivoraige@0.1.1`，无 `private` 和 `os` 限制，包含 `dist/host/win32-x64/ivoraige.node`，未携带 pnpm。Windows 隔离项目安装该 TGZ 后，命令行帮助正常，宿主就绪，Markdown 可用，未安装 MinerU，正常退出。见 `npm-smoke.json`。
- 独立适配器包含代码、[许可](../../../../plugins/mineru/LICENSE)、[声明](../../../../plugins/mineru/NOTICES.md)和[下载清单](../../../../plugins/mineru/windows-x64.lock.json)。未在主程序或适配器归档中发现捆绑的 Python 运行时、引擎安装包或模型。此核对不涉及重新分发第三方模型的授权。

从 MinerU 4.0.10 更新到 4.5.8 并离线切回的验证使用[19E 开发工作台](../rollout.md#首发还需完成的改造)。13B 在安装成品上验证了主程序升级和插件首次安装，未覆盖插件跨版本切换、全程图形界面 PDF 编辑与导出、真实翻译模型、Flash、正式签名或公网分发。另见 [Basic 与 Flash 对比](mineru-4.5.8-0.1.x.md)和[正式候选核对步骤](../../0.1.0/installation-maintenance.md#011-发布顺序)。
