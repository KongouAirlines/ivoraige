# MinerU 4.5.8 的解析方式和 Windows 插件验证

2026-12-31，P08、P09。基于 #189 的 0.1.1 候选分支，在 Windows x64 和本地 ONNX CPU 上验证。使用项目自制的研究简报和扫描页，不包含用户文档。此记录不代表已经发布。

## 为什么默认用 Basic

同一张英文简报包含两栏正文、一个三列表格、一个公式和少量中文。表格题注为 “Table 1. Fictional observations”，表头依次为 Plot、Water (L)、Index。下表记录上游同一进程两次解析的用时，单位为秒，不含写出文件。各组合单独启动，首轮包含模型初始化。该页的 SHA-256 为 `60a22f7723944dacbb18f5e08b2de9cb507aacdc884529b733828ccf2064b3d1`。

| 引擎和模式 | 首次 | 再次 | 表头和题注 |
| --- | ---: | ---: | --- |
| 4.0.10 Flash | 9.113 | 0.121 | 表头并入题注 |
| 4.5.8 Flash | 11.713 | 0.122 | 表头仍并入题注 |
| 4.5.8 Basic | 17.135 | 1.847 | 题注独立，三列表头和九个数据格均正确 |

Basic 的原始结果已经把表头放回表格。三行分别为 A / 12 / 0.71、B / 18 / 0.64、C / 25 / 0.58。本次未添加猜测题注中哪些文字属于表头的规则。Flash 可用于快速查看正文。两种模式共用运行时和模型，不在两者之间自动重跑。这是一页的对照，不推断其他文档的准确率、吞吐量或 GPU 性能。

## 分发与版本

- [Windows x64 清单](../../../../plugins/mineru/windows-x64.lock.json)固定 Python 3.13.12、[MinerU 4.5.8](https://github.com/opendatalab/MinerU/releases/tag/mineru-4.5.8-released)、[DocVortex 0.11.5](https://github.com/myhloli/DocVortex/tree/v0.11.5) 和 `onnxruntime-windowsml` 1.30.1.202610302006。CPU 测试时 ONNX 发出 `Init provider bridge failed` 提示，随后成功建立 CPU 会话并完成推理。保留 Windows VC++ x64 运行库检查。
- 下载量包括 Python 嵌入包、99 个 wheel、1 个 jieba 源码包及 [15 个 ONNX 模型文件](https://huggingface.co/opendatalab/MinerU-4.5_models_onnx/tree/c1c1ce8617bb98df6bf67a2b3ee09bed8bfa16dc)。总计由 1,099,193,111 降至 615,244,764 字节，减少约 44%。其中模型占 433,220,824 字节。主程序和适配包均不内置这些第三方文件，使用条件和未决事项见[第三方说明](../../../../plugins/mineru/NOTICES.md)。
- 项目适配器仍独立编号。运行 `node scripts/build-plugin-delivery.mjs --adapter mineru --output <现有目录>`，得到 `ivoraige-mineru-adapter-0.1.0.tar.gz`，82,405 字节，SHA-256 为 `60e7415c0c4356cfd018f7420022179fa03167106a2c6ff94b4b77302efa9fef`。与本次生成的宿主目录一致。由实际安装流程读取本地适配包，传输接口使用事先取回的 116 份上游原始文件。完成校验、解包、启用和运行时探测。没有测试尚未上线的正式下载地址。

## 对用户流程的核对

1. CLI 的 `plugins list` 返回就绪状态、运行时版本和两种解析方式。使用 `import <文件> --adapter mineru --source-lang en --parse-mode flash` 完成导入。无头 Edge 中文工作台通过正常入口新建项目，确认默认 Basic，切换至 Flash 再切回，选择同一份 PDF，等待任务完成并看到 13 个单元的文档卡。检查宽屏和 412 像素窄屏的选项布局。在英文深色模式下用键盘切到 Flash。另开没有 PDF 插件的配置，选择 PDF 文件收到插件页指引，未向宿主提交任务。工作台与 CLI 检查使用同一代码的适配包，最后统一清单换行符并补充说明后重新打包。
2. 同一库、同一来源依次使用默认 Basic 和显式 Flash 导入，产生独立文档和来源目录。两者均能按字节取回原件。使用人工填写的测试修订，分别导出 PDF、Markdown 和 JSON，三种格式共用一次冻结快照。Basic 样张渲染后目视核对了中文题注、中文表头、数据与表格线。重启宿主后分别重放两个快照，PDF 摘要均与各自首次导出一致，未启动翻译任务。
3. 文本页和扫描页组成的两页文件只对第二页执行 OCR，第二页能读取英文及中文。复用原有旋转和纠偏计划，关闭上游的额外透视校正，保持原页校对坐标一致。Middle JSON 2.1 的图表组框可含题注和脚注，按主体框对齐结构化内容并保留组框核对原块。重排时兼容 DocVortex 取整后的 A4 页面尺寸。
4. 用 4.0.10 实际导入并接受一条中文修订，切换新插件后导出原始 PDF，字节一致。Markdown 和 JSON 仍包含该修订。旧译稿重新排成 PDF 需要原配插件及运行时。新版不跨引擎重排，不自动迁移旧文档。详见[迁移说明](../migration-distribution.md)。

## 验证范围

- `npm run check:ui` 通过 37 项。随后重建工作台，导入、插件目录和样式定向测试通过 24 项。两组有重叠。
- `test/mineru-plugin.test.mjs`、`test/adapter-contracts.test.mjs`、`test/plugin-delivery.test.mjs` 通过 58 项，4 项因当前文件系统大小写规则、Windows 符号链接和 Unix 进程信号要求跳过。
- 系统 Python 的 `test/mineru-pdf-guards.py` 通过 37 项，投影 5 冻结回放边界检查通过。真实插件环境的 `test/mineru-document-checks.py` 通过 6 项。`scripts/mineru-live-models.py <运行时目录> --verify` 核对了全部 15 个模型。
- 本机临时记录在 `evaluation/runs/mineru-table-0.1.x/` 和 `evaluation/runs/mineru-lock-0.1.x/`，不提交第三方文件和测试输出。旧版 Windows 安装证据仍说明当时的构建。公开发布前需从整合后的同一提交重新生成宿主、目录和插件包，再通过正式分发入口核对安装与导入。
