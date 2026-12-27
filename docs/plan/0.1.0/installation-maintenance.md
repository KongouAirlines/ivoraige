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

### 离线安装器的真实界面

上述脚本只覆盖便携包。Windows x64 离线安装 ZIP 另走[安装器沙盒步骤](../../../installer/README.md#reproduce-the-offline-installer-journey)。先核对签名和文件摘要，使用全新的沙盒，确保安装界面可交互。探针通过图形界面安装和修复，不传 `--request`。报告同时给出测试阶段和产品结果，探针执行完毕仍可能判定产品失败。见[候选复现记录](../0.1.x/evidence/windows-setup-journey.md)。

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

正式发布时完成源码提交并验收候选介质，在该提交上创建与 `package.json` 一致的正式 `v<version>` tag；此轮首发采用 0.1.0，旧标签的历史来源见下文。此前的旧预览 Release 和附件已撤下，不重新标记旧预发行附件。

含 Windows 支持的正式 npm tarball 必须从 Windows x64 的干净待发布源码构建，并核对候选源码；正式 tag 创建后再复核版本和提交一致性。macOS 和 Linux 打出的本地 tarball 在清单中明确限定这两个平台。Windows x64 的构建和校验命令如下。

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

### npm 首次正式发布与后续 Trusted Publishing

本节仅是维护者流程，构建和校验不会发布包。正式首发仍采用 0.1.0；2026-12-26 已清理旧历史 tag，不保留归档 tag，原有历史提交和验收记录保留（旧 v0.0.0 对应 27eec146，旧 v0.1.0 对应 cb7e4a4c，旧 v0.1.0-dev.0 对应 a6dcc2be）。在最终确认发布之前不创建新的 v0.1.0；正式 tag、npm 和 GitHub Release 必须使用同一验收通过的源码提交，绝不将历史预览附件作为新发行产物。npm 公开登记对名称和版本分别查询；查询不到不代表账户有写入权限，也不能保证名称在发布时仍可用。

首次发布由维护者登录 npm 官方网站、确认邮箱及启用账户双重认证（如 WebAuthn 安全密钥），在终端运行：

```sh
npm login --registry=https://registry.npmjs.org --auth-type=web
npm whoami --registry=https://registry.npmjs.org
npm view ivoraige versions --json --registry=https://registry.npmjs.org
```

登录和双重认证由维护者本人完成。不要复制账户令牌到仓库、日志或 CI，不使用绕过 2FA 的长期写入令牌。先在 Windows x64 的干净候选源码构建并验证；获得正式发布确认、创建正确 tag 后复核同一 tarball：

```sh
npm run pack:npm -- evaluation/runs/release-<version> --registry
node scripts/verify-candidate.mjs <完整提交号> evaluation/runs/release-<version>/ivoraige-<version>.build-evidence.json
# 正式发布确认并创建对应 tag 后，再核对同一介质
npm run verify:release -- v<version> evaluation/runs/release-<version>/ivoraige-<version>.build-evidence.json
npm publish evaluation/runs/release-<version>/ivoraige-<version>.tgz --registry=https://registry.npmjs.org --access=public --tag=latest --ignore-scripts --dry-run
```

上述 npm dry-run 不发布包；应另外核对实际 tarball 的 SHA-256、构建证据的来源提交、全部安装验收及发行附件摘要。发布时只移除 dry-run 标志，使用相同的已经验证的 tarball，不从源码目录重新打包。npm 的名称与版本组合发布后不能重复使用，即使后续撤下；如果发布后的返回摘要不一致，不要尝试覆盖同版。用 npm view 核对正式版本及 dist.integrity、dist.shasum 和 dist-tags，然后验证用户可从公开 registry 安装和 GitHub Releases/Pages 下载到已验收的同版介质。GitHub 与 npm 发布都是外部操作，分别核对最终确认，不能把两者视为原子事务。GitHub Pages 更新渠道的签名介质、手动保护部署和上线验收参见 [安装维护者指南](../../../installer/README.md#github-release-and-pages-update-channel-operation)。

后续可通过 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 接入 GitHub Actions OIDC。正式 npm 包创建并确认所有者后，在其 Settings 添加固定的 KongouAirlines/ivoraige GitHub Actions 工作流名及专用受保护的 environment；使用 GitHub-hosted runner、Node 26.15.1 和 npm >=11.5.1（如需通过 OIDC 管理 dist-tag，使用 npm >=11.21.0），发布 job 单独授予 id-token: write 与最少的读取权限。先把工作流放入仓库、明确仅指定版本的手动批准发行触发，不因 PR、普通分支推送自动发布，构建和验证 job 不应持有发布权限。npm 当前配置在创建后两天内必须首次成功发布验证，否则需重建；因此等下一次发行就绪再配置。不要提前开启不准备实际发行的可信发布连接，不把首次发布验收混入现有 CI。OIDC 验证后可在 npm 设置限制传统访问令牌，公开仓库的公开包通过该流程获得 npm provenance；手工首发无 OIDC provenance 不等同于没有源码或完整性证据。

参考：[npm 公共包发布](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/) · [npm 2FA](https://docs.npmjs.com/configuring-two-factor-authentication/) · [npm publish 参数及版本不可复用](https://docs.npmjs.com/cli/publish/)。

确认正式发行真实可访问以后，再同步双语 README、installation-guide、MCP 指南及 THIRD_PARTY 中的当前可用性描述。保留 2026-10-19 撤下历史 Release 的事实，不把历史预览标成这次发行。Windows 安装介质、npm CLI/Web/MCP 以及各客户端须按实际验收范围介绍，暂未验收的 PDF 引擎或 Authenticode 不宣称已交付。维护者不应在 npm 包、GitHub Releases 和 Pages 仍不可访问时预先写成发布成功。
