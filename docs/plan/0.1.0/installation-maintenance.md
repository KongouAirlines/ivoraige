# 0.1.0 发行构建与验收

本页面向维护者，不随终端用户发行包分发。当前采用源码使用方式，旧 Release 和附件已撤下；下列构建流程供本地检查与未来恢复分发准备，不表示已有可下载包或实际包验收已完成。用户操作见 [安装指南](installation-guide.md)，验证历史见 [安装记录](installation.md)，后续拆分与迁移见 [0.1.x 方案](../0.1.x/migration-distribution.md)。

## 维护者构建

基础包与 PDF 组件分别构建，构建者需要工具链；恢复分发并完成实际包验收后，终端用户才可按对应版本指南下载产物。实现、证据和未完成验收见 [安装阶段记录](installation.md)。不要把仅缩减 PATH 的开发机探针称为干净系统验收。

清单中每个组件／平台／架构只发布一个严格 SemVer 版本；普通安装拒绝降级，允许同版本修复，不提供回滚入口。不要把多个候选版本写入同一平台的清单。

Windows x64 基础包固定使用官方 Node 26.15.1 构建，并包含 `scripts/NODE-LICENSE-v26.15.1.txt` 对应的上游许可文本。构建和隔离 smoke 均核对实际 `node.exe` 的官方 SHA-256，构建证据记录来源 URL 与摘要。构建机需要 MSVC C++ x64 工具和 Windows SDK，固定的 Node 头文件和导入库见[开发指南](development-guide.md#准备与启动)。包内包含 `app/dist/host/win32-x64/ivoraige.node`，安装和运行无需现场编译或 PowerShell 5.1/7。在 Windows x64 构建机运行以下命令。

```cmd
npm ci
npm run setup:dsh
npm run build:distribution
```

PDF 构建使用 Python 3.13、锁定的 BabelDOC 0.7.1+ivoraige.3／PyMuPDF 1.26.7 和 PyInstaller 6.22.3。维护者先按[派生运行时指南](../0.1.x/babeldoc-0.7.1.md)准备 wheel，再预热 BabelDOC 资产缓存并构建独立组件：

```cmd
node scripts/setup-pdf.mjs
node scripts/build-pdf-component.mjs
```

基础包和 PDF 组件产物写入 `evaluation/runs/distribution-<package.json.version>/`（当前为 `distribution-0.1.0/`）。恢复分发时，`components/` 内的清单、运行时归档及资源归档须放在同一目标 Release；先完成[实际包许可与对应源码核验](pdf-license-audit.md#6-恢复二进制分发前的验收)，不能把本地构建成功当成分发许可闭环。基础包包含 Node 和前端许可，PDF 包含 Python 依赖许可，资源包包含 `assets/licenses/` 的来源映射及上游声明。构建后运行 `scripts/smoke-distribution.mjs` 检查实际发行内容，不用源码环境替代它。

便携包使用自身目录中的 `runtime/node.exe`；升级构建机或用户机器的系统 Node 不会替换旧程序目录内的运行时。重建和替换程序目录时保留外置用户数据目录，包括数据库、PDF 原件、设置、凭据和组件。

### Windows Sandbox 验收

准备专用输入目录，放入基础 ZIP。将同一源码提交的 `scripts/run-sandbox-acceptance.mjs`、`scripts/smoke-distribution.mjs` 和 `scripts/smoke-package-process.mjs` 一起复制到输入目录根下。其中 `smoke-package-process.mjs` 是 smoke 脚本的本地导入依赖。另将 ZIP 中已核对官方 SHA-256 的 `runtime/node.exe` 复制为输入目录根下的 `node.exe`，用于在解包前启动验收脚本。只读映射输入目录到沙盒 `C:\Input`，将独立的空结果目录可写映射到 `C:\Results`，并在 Sandbox 配置中关闭网络。不要映射账户配置或整个源码工作区。

默认验收基础包和 PDF 组件。请在输入目录放入 `components-manifest.json` 及清单对应的两个归档；缺清单会在解包前报错。可选放入原创 `fixture.pdf`，缺省使用脚本生成的单页样本。使用以下沙盒 `LogonCommand`。

```cmd
C:\Input\node.exe C:\Input\run-sandbox-acceptance.mjs
```

单独验收基础包时显式追加 `--core-only`。这轮可只准备基础 ZIP、Node 引导副本和三个脚本。PDF 清单、归档和样本在这个模式下不参与验收。

脚本通过 Windows 自带的 `tar.exe` 解压到 `C:\Package`，核对解出的 Node 与输入目录中的副本一致后使用包内 Node 执行 smoke。数据写入 `C:\Acceptance`。每轮使用新沙盒。

验收无 PowerShell 的发行环境时，使用确认未装 PowerShell 5.1 和 7 的 Windows 沙盒或虚拟机，以普通用户运行，并在命令后加 `--require-no-powershell`。用 `--input-dir` 和 `--results-dir` 指定挂载目录。普通用户可用 `--package-dir "%TEMP%\ivoraige-package" --work-dir "%TEMP%\ivoraige-acceptance"` 把解包和工作目录移到可写位置。两目录在本轮开始前均须不存在。脚本记录 PATH 和标准安装位置的检查结果，镜像配置另行留证。

`C:\Results` 自动回传阶段进度 `report.json`、`environment.json`、分离的 stdout／stderr、退出码、`evidence.json` 和已下载的产物。失败时也会回传已有证据。`report.json` 的 `scope` 为 `core-and-pdf` 或 `core-only`。`passed` 为真且进程退出码为零表示所记录的范围通过。脚本进程被强制终止时可能仅有未完成的进度记录。基础 smoke 的 `cleanVmAcceptance: false` 是其默认环境标签，是否为真实沙盒须结合运行环境记录确认。

## 发布前的文档核对

- 英文 README 与中文版功能、平台和限制一致；截图来自该阶段真实界面，样本可公开。
- 能力表只计入该源码版本实际实现并验证的范围；MCP 入口与用户指南、中文 README、截图和能力表均须保留在对应包中。已有 Release 附件未包含 MCP 时，不能沿用新源码能力声明冒充旧包能力。
- npm 与 Windows 包均应包含用户指南、双语 README、截图和能力表；开发与验收材料保留在源码。检查本地文档链接的目标是否随包存在，源码参考明确为在线链接。
- 核对 Release 附件的构建提交、tag 和指南对应关系，不能以 main 的最新说明替代旧安装版说明；该项按 [release-documentation-binding](../follow-ups/release-documentation-binding.md) 完成。
- 仓库可见性、拆仓及完整安装器分别决策；本轮文档整理不发布新版本或修改现有附件。

## 版本、源码与随包指南绑定

构建会把 `docs/plan/0.1.0/` 中的七份指南和 `docs/plan/0.1.x/host-control-guide.md` 生成为八份 `dist/web/*.html`，设置中的 PDF 指南使用本地 `/pdf-guide.html`。`dist/web/release-info.json` 记录 `package.json` 的软件版本、Git 提交、工作树状态和源码链接；页面也展示该信息。开发工作树含未提交改动时，`sourceTree` 为 `modified` 且 `sourceUrl` 为空：此时提交链接仅表示基础提交，不能当作该构建的精确源码。无 `.git` 的源码归档仍可构建，元数据记为 `unavailable`，提交和源码 URL 均为空；这种构建不能通过正式发行校验。用户指南 HTML 随包保存，后续 main 更新不会改变已下载的页面。

Windows 目录包由 `scripts/build-distribution.mjs` 复制双语 README、用户指南、截图、贡献及安全说明，并检查这些文档在包内的相对链接。开发材料若没有随包复制，其链接改为该次基础提交的在线源码地址。npm 包使用 `npm run pack:npm -- <输出目录>` 从临时目录生成：复制用户文档并将开发资料链接固定到来源提交，不修改工作树中的 Markdown。`npm run smoke:package` 在这一实际 tarball 上核对链接，并通过包内 HTTP 服务读取八份指南与元数据。本仓库在线源码已公开；来自其他受限来源的链接仍需相应访问权。本地指南不需要网络。Windows ZIP 的实际启动与内容验收仍须在 Windows x64 执行，macOS 上的 npm 检查不能代替它。

打标签前可在 Windows x64 的干净工作树对当前提交重建核对候选包。以下命令使用完整的 40 位提交号和一份或多份构建证据。它核对候选包的来源及内容，不能代替正式标签校验和运行验收。

```sh
node scripts/verify-candidate.mjs <完整提交号> <npm构建证据.json> <ZIP构建证据.json>
```

正式发布时先确定新的软件版本并完成源码提交，在该提交上创建与 `package.json` 一致的 `v<version>` tag；不要移动旧 tag。此前 `0.1.0` 的源码／npm 发布已撤下，Windows 新包仍待构建和验收；恢复分发时重新确定发行版本与实际验收范围，不重新标记旧预发行附件。

含 Windows 支持的正式 npm tarball 必须在 Windows x64 的干净 tag 工作树构建和验证。macOS 和 Linux 打出的本地 tarball 在清单中明确限定这两个平台。Windows x64 的构建和校验命令如下。

```sh
npm run pack:npm -- evaluation/runs/release-0.1.0
npm run verify:release -- v0.1.0 evaluation/runs/release-0.1.0/ivoraige-0.1.0.build-evidence.json
```

打包命令同时产生实际 `.tgz` 和构建证据。校验会先从该 tag 工作树重建执行文件，再逐一比对 tarball 内的源码、依赖声明、构建文件及文档，拒绝缺失、多余或内容不一致的文件；也会从该提交的 Markdown 重新生成指南，避免把旧构建误标为新版本。因此校验环境需要构建依赖和固定的 DSH 源码。发布前仍需在隔离目录安装并实际启动该包；此检查不代表 Windows／PDF 验收。

后续 Windows 版本使用干净的 tag 工作树在 Windows x64 重新构建 ZIP，并在 Windows（或 macOS 的 bsdtar 环境）运行：

```sh
npm run verify:release -- v<version> evaluation/runs/distribution-<version>/build-evidence.json
```

校验要求 tag 指向构建提交、指南元数据匹配版本与提交、构建证据中的源码一致，ZIP 大小及 SHA-256 与证据一致，并从源码 Markdown 重新生成预期页面，逐一对比 ZIP 内的元数据、HTML 与用户文档，检查相对链接及基础运行载荷是否存在。此校验不执行 Windows 程序；运行验收仍按前述 Sandbox 步骤进行。Release 正文按 [发行说明模板](release-template.md)填写精确 tag、提交、附件摘要及实际验收范围；不要把附件源码和 GitHub 自动生成的 tag 源码指向不同提交。旧 `v0.1.0-dev.0` 的版本身份与验收只作为历史事实保留；已撤下的 Release 附件不是当前下载入口，本机制不追认旧包。
