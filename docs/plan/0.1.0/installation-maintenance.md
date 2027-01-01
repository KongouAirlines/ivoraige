# 0.1.1 发行构建与验收

本文供维护者使用。用户入口见[安装指南](installation-guide.md)。首发仍在准备，官方安装包、便携包和 npm 包尚未发布，在线安装、更新及插件下载服务尚未开通。2026-10-19 撤下的预览附件仅有[历史记录](installation.md)，不能作为本次发行的下载来源。

## 维护者构建

在单独的源码检出中使用官方 Node.js 26.15.1 x64、npm 和 Git。Windows x64 还需要 MSVC 和 Windows SDK，见[开发指南](development-guide.md)。从仓库根目录运行 `npm ci`。

| 目的 | 入口 | 产物 |
| --- | --- | --- |
| 整套候选或本地演练 | [Windows 构建说明](../../../installer/README.md#preparing-a-production-release-candidate) | 在线和离线 EXE、更新频道、签名证据、便携 ZIP、npm 包和独立 MinerU 适配器 |
| 单独检查 Windows 向导 | [组件输入与编译](../../../installer/README.md#windows-x64-component-inputs) | 用临时测试密钥构建的两个 EXE 和对应的本地频道 |
| 单独构建便携包 | `npm run setup:dsh` 后运行 `npm run build:distribution` | `evaluation/runs/distribution-0.1.1/` 下的 ZIP 和 `build-evidence.json` |
| 单独构建 npm 包 | `npm run setup:dsh` 后运行 `npm run pack:npm -- evaluation/runs/npm-0.1.1` | 本地 `.tgz` 和同名 `.build-evidence.json` |

整套构建会重建便携程序目录。先保留上一轮候选和证据，无需再运行各个单项构建。含 Windows 支持的 npm 包须在 Windows x64 构建。macOS 和 Linux 构建的 npm 包仅面向这两个平台。

### 0.1.1 发布顺序

1. **固定提交。** 在干净的 Windows x64 检出中，按[正式构建步骤](../../../installer/README.md#preparing-a-production-release-candidate)使用长期发布密钥和 `https://kongouairlines.github.io/ivoraige/updates/windows-x64/current.json`。需要同步 npm 时加 `--registry`。0.1.1 不传 `--plugin-manifest`。私钥只用于本地签名，不进入仓库、附件或 Pages。
2. **核对候选。** 执行[候选校验](#版本源码与随包指南绑定)，核对实际文件与[第三方声明](../../../THIRD_PARTY.md)。另查 `attachments/ivoraige-mineru-adapter-0.1.0.tar.gz`，构建脚本会与插件目录比对文件名、大小和 SHA-256。按下文复验安装入口和最终的 npm 包。[13B 联验](../0.1.x/evidence/windows-13b-0.1.1.md)使用开发签名和本地来源，禁止把该批文件混入发行附件。
3. **确认后发 GitHub Release。** 在同一提交建立 `v0.1.1`，用原文件再做标签校验。按[双语说明模板](release-template.md)附上两个 EXE、便携 ZIP、npm TGZ、独立适配器和 SHA-256 清单。更新服务还需要 `ivoraige-0.1.1-windows-x64-channel.tar` 及同一 Windows 目录的 `build-evidence.json`、`build-evidence.sig`。不要用便携包的同名证据覆盖它。
4. **核对公开下载。** 从 main 执行 [Pages 工作流](../../../.github/workflows/publish-update-pages.yml)，选择上述标签，首次部署留空 `renewed_manifest`。审批后检查两个签名清单、在线安装器和组件的公网回读。另从插件页验证实际 Release 附件、第三方下载、重启和 PDF 导入。正式清单有效期为 30 天，到期前按[续签步骤](../../../installer/README.md#github-release-and-pages-update-channel-operation)维护。
5. **同步 npm。** 只发布已验收的同一份 TGZ，核对公开版本并从 registry 实装。具体检查见[首次正式发布](#npm-首次正式发布与后续-trusted-publishing)。

### 独立 PDF 组件（BabelDOC 维护路径）

BabelDOC 仅供独立开发和验证。首发用户按[安装指南](installation-guide.md#可选-pdf)从插件页安装 MinerU。

主程序不含 PDF 引擎。按[派生运行时指南](../0.1.x/babeldoc-0.7.1.md)准备匹配的 wheel 和对应源码。另行准备有权使用的 `fonts`、`cmap`、`models`、`tiktoken` 四个资产子目录。构建按锁定的 BabelDOC 元数据选择并核对文件，不能用开发机的个人缓存替代。

```powershell
node scripts/build-pdf-component.mjs --wheel-dir evaluation/runs/babeldoc-runtime-0.7.1/wheels --assets-dir evaluation/runs/babeldoc-assets-0.7.1
```

`evaluation/runs/distribution-0.1.1/components/` 下的 `components-manifest.json`、引擎和资源归档是配套输入。单文件插件 TAR 另含适配器，按[交付接口复测](../0.1.x/evidence/windows-plugin-delivery.md)单独构建。兼容的 BabelDOC 插件 TAR 可在[插件页或命令行](installation-guide.md#可选-pdf)本地安装。对外分发前须核对[实际成品的许可和对应源码](pdf-license-audit.md#6-恢复二进制分发前的验收)，本地构建成功不能证明拥有再分发权。

### Windows Sandbox 验收

**便携 ZIP** 使用全新断网沙盒。将专用输入目录只读映射至 `C:\Input`，将独立空结果目录可写映射至 `C:\Results`。不要映射账户配置、密钥或整个工作区。输入目录只放本次 ZIP、取自该 ZIP 且已核对官方摘要的 `runtime\node.exe` 副本和同提交的三个脚本。把 Node 副本命名为 `node.exe`，所有文件放在输入目录根下。

- `scripts/run-sandbox-acceptance.mjs`
- `scripts/smoke-distribution.mjs`
- `scripts/smoke-package-process.mjs`

在客体中执行以下命令。

```cmd
C:\Input\node.exe C:\Input\run-sandbox-acceptance.mjs --core-only
```

核对退出码为零，并检查 `C:\Results\report.json` 的 `scope` 为 `core-only` 且 `passed` 为真。失败时查看所停阶段和同目录的日志。这个结果只覆盖便携程序。省略 `--core-only` 会要求本地 PDF 清单和两个归档，不能验证独立插件 TAR。若要证明无 PowerShell 也能运行，须使用实际未安装 PowerShell 的镜像并加 `--require-no-powershell`，仅缩减 PATH 不足以验证。

### 离线安装器的真实界面

**安装版 EXE** 按[向导沙盒步骤](../../../installer/README.md#windows-sandbox-checks)另测。用资源管理器双击，检查实际文字显示、默认选择和返回改选，确认完成前没有抢先打开工作台。关闭后从托盘重开并操作页面。再从新目录双击同一 EXE，在托盘和工作台运行时移除桌面，验证只剩图标，再加回桌面并确认页面可用。另验取消启动、两种安装范围、修改、修复、卸载及数据保留。按照[两版本更新流程](../0.1.x/evidence/windows-update-channel.md)验证交接和断网回退。回环站测试不能代替公网验收。

## 发布前的文档核对

- 对照源码、便携、npm 和安装版的实际入口核对双语 README。截图使用可公开样本。能力和限制以本次成品能做的事为准。
- 构建会将此目录的六份指南、能力表与 [host-control-guide.md](../0.1.x/host-control-guide.md) 生成八份本地 HTML。检查工作台内的帮助、跨页链接、标题定位和截图。没有选择工作台时，不应要求用户从工作台进入帮助。
- npm 和便携包应保留双语 README、指南、能力表及许可说明。开发材料链接指向对应源码提交。完成构建后用 `npm run smoke:package` 检查隔离安装和本地帮助，另对候选实物执行下方核对。

## 版本、源码与随包指南绑定

`dist/web/release-info.json` 记录软件版本、源码提交及工作树状态。正式候选要求干净工作树。含本地修改或缺少 Git 元数据的构建不能证明对应确切提交。请在同一 Windows x64 工作树核对真实文件、来源和随包文档。

在 PowerShell 中将 `$candidate` 设为整套正式构建输出的 `evaluation/runs/release-0.1.1-…` 目录，`$commit` 设为已审定的 40 位提交号。`$approvedPublicKeyPath` 指向独立核实、与此前候选相同的发布公钥。测试密钥演练只用[测试包校验命令](../../../installer/README.md#preparing-a-production-release-candidate)。

```powershell
$portableEvidence = 'evaluation\runs\distribution-0.1.1\build-evidence.json'
$npmEvidence = Join-Path $candidate 'npm\ivoraige-0.1.1.build-evidence.json'
$windowsEvidence = Join-Path $candidate 'windows\build-evidence.json'
$env:IVORAIGE_RELEASE_PUBLIC_KEY_FILE = $approvedPublicKeyPath
node scripts/verify-candidate.mjs $commit $portableEvidence $npmEvidence $windowsEvidence
```

候选核对不会创建标签。正式发行确认并在同一提交创建 `v0.1.1` 后，用原文件再次核对标签和证据。文件校验不能代替运行验收。

```powershell
npm run verify:release -- v0.1.1 $portableEvidence
npm run verify:release -- v0.1.1 $npmEvidence
npm run verify:release -- v0.1.1 $windowsEvidence $approvedPublicKeyPath
```

[发行说明](release-template.md)应列明准确标签、提交、文件摘要和实际验收范围。GitHub Release、npm 和 [Pages 更新频道](../../../installer/README.md#github-release-and-pages-update-channel-operation)分别发布和验收。仅在公开下载和指定版本安装均验证后更新对外说明。

### npm 首次正式发布与后续 Trusted Publishing

默认 npm 包仅供本地使用。准备注册表候选时，在整套构建命令上加 `--registry`。这只改变打包方式，不执行发布。使用 npm 网站确认名称、账户权限与双重认证。不要把令牌存入仓库或日志。

先在隔离的 Windows x64 项目中安装这份 `--registry` 生成的 TGZ。检查包名为 `ivoraige`、版本为 `0.1.1`、未标记 `private`、系统限制允许 Windows，且包含 `dist/host/win32-x64/ivoraige.node`。用项目本地的 `ivoraige.cmd` 验证 `help`、`serve`、宿主就绪和正常退出。默认 `smoke:package` 自行打包，不能代替这一步。

随后在原构建目录的 PowerShell 会话中对同一份归档做试运行。

```powershell
$tarball = Join-Path $candidate 'npm\ivoraige-0.1.1.tgz'
npm publish $tarball --registry=https://registry.npmjs.org --access=public --tag=latest --ignore-scripts --dry-run
```

公开发布需单独确认，使用已验收的原归档。发布后核对版本、`dist.integrity`、`dist.shasum` 和 `dist-tags`，并从公开源实际安装。npm 的名称和版本组合不能重复发布。账户与自动化配置见 [npm 双重认证](https://docs.npmjs.com/configuring-two-factor-authentication/)、[发布参数](https://docs.npmjs.com/cli/publish/)和 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。
