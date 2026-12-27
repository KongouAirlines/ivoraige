# Windows x64 独立 PDF 组件实测

[分发审计](../pdf-distribution-closure.md) · [构建指南](../babeldoc-0.7.1.md#windows-component-build) · [P08](../packages/pdf.md#p08)

2026-12-27（北京时间），在 `build/windows-pdf-runtime-proof` 分支上，用 Windows x64 独立归档在断网的 Windows Sandbox 完成了一页原生文本 PDF 的解析、导出和重启回放。**可运行，尚未放行分发。** 此次直接调用引擎进程，应用里的插件安装、启停和归属由后续的[插件交付与使用](../rollout.md#首发前逐个-pr)验证。

## 实物身份

| 本地构建产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| `babeldoc-0.7.1+ivoraige.3-cp310-abi3-win_amd64.whl` | 11435791 | `0ce9d91201aab0432ff5c8881de550a670e32a0acb3592a502a411ee8cf752ef` |
| `babeldoc-source.zip` | 13807122 | `447d3d7ca4e791d19a6e88ca4c3b8e68757369470788465c8997df3d1f93ccc5` |
| `babeldoc-0.7.1+ivoraige.3-win32-x64.tar.gz` | 216405657 | `83a0ba9b5bc6fbfa422b04c6823ff63c1ca77d09b0d07227eeeabed2321a4964` |
| `babeldoc-assets-0.7.1+ivoraige.3-win32-x64.tar.gz` | 235521079 | `1d0608e9f5d975bf33d3fe6db81cfc4ccbf292e184d1d81e71377eb922734466` |

这些值标识这次构建，重新构建的压缩时间、原生链接和包字节可以变化。复测时把 wheel、源码和构建记录放在旧 PyInstaller 工作目录的子目录，结束后核对三份输入的摘要，均未改变。新的临时目录按次创建，最终四个输出逐一替换，清单最后写入。若中途失败，应按清单重新核实归档，不能将文件组视为原子替换。没有上传归档。源码来自 [BabelDOC 0.7.1](https://github.com/funstory-ai/BabelDOC/tree/d922e2b0c5a353bde8731921eb442c07ae75849d)，[派生补丁](../../../../sidecars/babeldoc/patches/0.7.1/source-bridge-layout-fit-v1.patch)的 SHA-256 为 `690afea81e7ec402de70c71d3d04d9f5c180eb8ec527a4ce091798cbac954a8a`。使用 Rust 1.99.1、MSVC x64、maturin 1.15.0、CPython 3.13.12 和 PyInstaller 6.22.3。冻结程序实际报告 BabelDOC 0.7.1+ivoraige.3、PyMuPDF 1.26.7、Pillow 13.0.0、bridge 1、`fit-box-v1` 和 `ascii-alnum-base-v1`。

- 引擎包包含一个 EXE、74 个 DLL 和 239 个 PYD。`source/` 下有构建记录、配方、补丁和派生源码 ZIP。ZIP 取自应用补丁后的 Git 索引，含 Python、Rust、生成脚本、上游许可和构建配置。本次对照上游 Git 树与补丁核实 ZIP 中的 430 个文件，8 个差异路径均与补丁目标一致，wheel 所带的 77 个 Python 文件均与派生源码逐字节相同。打包时比对 wheel、归档和补丁的摘要，并核实已安装原生扩展与所选 wheel 一致。构建记录只用于对账。
- 资源归档单独交付。字体 34 个、CMap 146 个、版面模型和分词表各一个，共 352,451,566 字节。以 wheel 初始化后的实际选择为准，排除了四个未使用字体条目和目录里多余的文件。按[固定来源](../../../../sidecars/babeldoc/asset-licenses/ASSET-LICENSE-STATUS.md)对应摘要复核归档内 182 个文件，逐项相符，另有来源清单和 13 个许可材料文件。
- 三份 CycloneDX 清单的本机文件引用已转换，打包的两个安装元数据目录同步更新了相应 RECORD 记录。BabelDOC 清单以独立文件和内嵌副本提供，两者的 126 项依赖不能重复计数。原生扩展中的本机 Cargo 缓存和生成文件路径在编译时映射为构建用名称。

## 怎样复验

先运行[构建流程](../babeldoc-0.7.1.md#windows-component-build)。在新建且断网的 Windows Sandbox 中，只读提供以下文件。两个归档和 `components-manifest.json` 来自同一输出目录，另带受支持的 Node x64 和[单文件验收脚本](../../../../test/native/pdf-component.mjs)。无需安装应用或开发环境。以下命令从客体的只读输入目录执行，使用新的工作目录。

```powershell
$component = (Get-Content -Raw components-manifest.json | ConvertFrom-Json).components[0]
$root = Join-Path $env:TEMP 'pdf-check'
New-Item -ItemType Directory -Path $root -ErrorAction Stop | Out-Null
foreach ($item in $component.package, $component.assets) {
    if ((Get-FileHash -LiteralPath $item.name).Hash -ne $item.sha256) { throw 'Wrong archive' }
    tar.exe -xzf $item.name -C $root
    if ($LASTEXITCODE) { throw 'Extraction failed' }
}
.\node.exe .\pdf-component.mjs $root "$root\assets" "$root\proof"
if ($LASTEXITCODE) { throw 'Inspect proof/report.json' }
```

实测客体 Windows 10.0.26100 x64，禁用网络，无默认 IPv4 路由。运行前 PATH 中未发现 Python、Node、pnpm、uv 或 Rust。Node 26.15.1 只用于驱动测试。三个引擎进程各用空白用户目录，按 NDJSON v1 分别执行以下操作。

1. 解析脚本生成的一页 PDF，捕获 `The sample remained stable.`，得到一个可翻译单元和一次来源回调。
2. 固定接受译文“样本保持稳定。”，写入绑定和快照，关闭解析进程后首次导出。
3. 再次启动引擎，只读同一绑定和快照回放。两份输入保持原样。两次导出各匹配一条记录，文本校验通过，均未见反向 RPC 请求，引擎均报告零次模型请求。此结论限于该协议和断网样本。

独立使用 Poppler 提取两份结果，得到相同中文和句号。以 120 dpi 渲染整页，首份和回放 PNG 的 SHA-256 均为 `a71f30224c939c108bbefac7402c51db920be2232e1014f71847610495027d4a`。目视检查译文正常。渲染英文输入时提示缺少两种替代显示字体，译文页没有该提示。PDF 序列化可能不同，验收核对的是内容和页面。扫描件、公式、复杂表格及跨段排版质量仍需单独验收。

## 还需要的分发材料

[清单工具](../../../../scripts/audit-pdf-closure.py)核对了两个 tar 和含构建工具的 91 个 Python distribution。文件数量和元数据无法单独证明链接内容或分发权。

- BabelDOC 的 118 个有摘要的 Cargo 项与锁文件一致。其他路径项含工作区及内嵌 lopdf。原生通知已带出 libspatialindex、MuPDF 1.27.2 移植片段、lopdf、Unicode 和 Adobe 数据的原文。仍需映射链接的 FreeType、libpng、zlib、zstd 等库及各自的源和构建材料。
- PyMuPDF 1.26.7 的版本文件指向 MuPDF 1.26.12。该版本须单独核对 DLL、许可、构建与对应源码获取方式。FlatBuffers 25.12.19 已带 Python 版权头和 Apache 2.0 全文，仍需核对适用的 NOTICE。其他原生依赖与资源按[分发审计](../pdf-distribution-closure.md)逐项复核。
- 正式候选需在最终主体归档上独立核实 PDF 依赖边界，再以同一批插件归档完成安装、激活、导出和卸载联验。此前保留源码构建入口，继续暂停二进制发布。
