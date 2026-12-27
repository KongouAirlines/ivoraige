# BabelDOC 0.7.1 derived runtime

## Scope and migration

The optional sidecar now requires **BabelDOC 0.7.1+ivoraige.3**, a source build
of official 0.7.1 with a small, versioned source-location bridge and an opt-in
native line-split guard for low ASCII identifier underscores. This is not
compatibility with the unmodified official wheel. The native parser's default
resource limits remain enabled. BabelDOC 0.7.0 fixed the disclosed stream
expansion and CMap expansion resource-exhaustion issues affecting 0.6.4 and
earlier; this change does not claim that every possible PDF is safe.

- [Upstream release](https://github.com/funstory-ai/BabelDOC/releases/tag/v0.7.1)
- [Stream advisory](https://github.com/funstory-ai/BabelDOC/security/advisories/GHSA-h972-phhq-7368)
- [CMap advisory](https://github.com/funstory-ai/BabelDOC/security/advisories/GHSA-wrv8-h9rp-6fqq)
- [Patch contract and source](../../../sidecars/babeldoc/patches/0.7.1/README.md)

The NDJSON protocol remains v1. Records, accepted revisions, frozen snapshots,
managed originals and existing readable Markdown/JSON projections are retained.
Older 0.6.4, `0.7.1+ivoraige.1` or `.2` source bindings are **not** passed to the upgraded renderer. A translated
PDF replay returns an explicit version error and leaves the old records intact.
Re-import the original with the upgraded engine, then explicitly reconcile its
units and accepted revisions against the retained document. Do not rewrite an
old binding's version string: segmentation, locations and placeholders may
change. Source-mode PDF export still copies the verified managed original.
The new `ascii-alnum-base-v1` policy is recorded in capture configuration. It
borrows neighboring same-baseline ASCII letters' or digits' ink height only for
the line-split decision; it does not change glyph coordinates or formula
rendering. Raised/lowered baselines, differing fonts/sizes, distant symbols and
non-identifier underscores keep upstream behavior. This does not repair general
formula order or OCR. The separate native `fit-box-v1` port preserves a successful preflight box with its scale, rechecks current geometry, scale and free space, then runs normal fit checks. Its marker is required by the sidecar and is recorded in each new binding. See the [native integration evidence](evidence/babeldoc-native-fit-0.1.x.md); the old Python wrappers are not used by this runtime.

## Build and setup

Prerequisites: Git, Python 3.13, Rust **1.99.1**, a platform C/C++ linker, uv,
and maturin **1.15.0**. Install build tools from their official sources. Build
inside an isolated project directory, without provider keys or a private corpus.

```sh
uv venv evaluation/runs/babeldoc-runtime-0.7.1/.venv --python 3.13
uv pip install --python evaluation/runs/babeldoc-runtime-0.7.1/.venv/bin/python --index-url https://pypi.org/simple maturin==1.15.0
evaluation/runs/babeldoc-runtime-0.7.1/.venv/bin/python scripts/build-babeldoc-runtime.py
uv pip install --python evaluation/runs/babeldoc-runtime-0.7.1/.venv/bin/python --index-url https://pypi.org/simple --find-links evaluation/runs/babeldoc-runtime-0.7.1/wheels -r sidecars/babeldoc/requirements.lock
```

On Windows x64, use a Developer PowerShell for the x64 MSVC toolchain.
Use `Scripts/python.exe` in place of `bin/python`. The wheel build also creates
`babeldoc-source.zip` and `build-provenance.json`. Keep all three together.
If an older checkout still has CRLF in the source patch, refresh the clean
patch from Git with the repository's LF attributes before building. The
temporary generator uses the active Python and the zlib headers resolved by
the pinned Rust workspace.

For source development, `node scripts/setup-pdf.mjs` prepares a separate runtime
and the current user's BabelDOC cache. `--check-only` checks versions, native
markers and the presence of the required data.

### Windows component build

For packaging, use an explicit resource root containing `fonts`, `cmap`,
`models` and `tiktoken`. It defaults to `evaluation/runs/babeldoc-assets-0.7.1`.
The packager selects and verifies files from the wheel's active inventory.
It never calls the downloader. To populate a separate build cache with the
upstream warmup, run this from the repository root after building the wheel.

```powershell
$cacheHome = Join-Path (Get-Location) 'evaluation/runs/pdf-warmup'
New-Item -ItemType Directory -Force -Path $cacheHome | Out-Null
$oldHome, $oldProfile = $env:HOME, $env:USERPROFILE
try {
    $env:HOME = $env:USERPROFILE = $cacheHome
    node scripts/setup-pdf.mjs --runtime-dir evaluation/runs/pdf-build-runtime-0.1.0/.venv
    if ($LASTEXITCODE) { throw 'BabelDOC warmup failed' }
} finally {
    $env:HOME, $env:USERPROFILE = $oldHome, $oldProfile
}
node scripts/build-pdf-component.mjs --assets-dir "$cacheHome/.cache/babeldoc"
```

The two archives and their manifest are under
`evaluation/runs/distribution-0.1.0/components`. A custom `--wheel-dir` must
contain the matching wheel, source ZIP and build receipt. Existing copies made
before the receipt included the source ZIP need a rebuild. See the
[offline check and outstanding distribution work](evidence/windows-pdf-component.md).
No component has been published.

The tested Linux wheel requires glibc 2.34 or newer. The official wheel's glibc
2.28 requirement does not apply to this local build. A reproducible manylinux
release container and macOS packaging require their own acceptance.
Node and DSH remain on the repository's existing baseline.

## Pillow security update

The active runtime lock pins **Pillow 13.0.0**. Reinstall the entire lock in
existing environments, then rebuild frozen components. Use
the [Windows component build](#windows-component-build) with the matching resource root.
The build checks Python 3.13 and the loaded dependency versions in both the
build interpreter and the actual frozen executable, including native policy markers.
`--reuse-pyinstaller-build` is rejected for this policy migration. Newly built
output must support `--runtime-versions` with the exact runtime and policies.
The sidecar rejects old Pillow before processing a PDF. NDJSON v1 and the native
source-binding version remain unchanged.

With the installed runtime's Python, run `scripts/check-pdf-image-runtime.py`
and `sidecars/babeldoc/server.py --runtime-versions`. The first exercises normal
PIL/imageio/scikit-image paths without models or PDFs. These checks do not
replace selected real-PDF capture/render/frozen-replay acceptance. For the earlier platform coverage, see the
[versioned evidence](evidence/pillow-13.0.0.md). Historical environment snapshots
remain unchanged and are not installation inputs.

## Execution boundaries

Capture returns source text and native request identity, with no translation
model. Replay consumes only the frozen accepted text, validates exact request,
location, token sequence, used-record set and callback count, and never obtains
an LLM. Native exceptions may be swallowed by upstream; independent sidecar
error tracking prevents a partially untranslated output being treated as a
successful accepted replay.

Source paragraphs must retain four finite bounding-box coordinates, including
non-callback structure. A missing or null box is an explicit unsupported
inventory error, not a passthrough classification. The inspected pinned native
paths and tested fixtures retained boxes; this does not establish that all
styles/formula paths or PDFs do so. Arbitrary prebuilt IR is not accepted.
Null source text alone remains supported for non-callback structure.

ONNX Runtime telemetry is explicitly disabled before the layout module is
imported or any inference session is created. Python `connect` and `connect_ex`
are restricted to loopback throughout engine import, setup and execution.
This is not an OS-wide native network sandbox. Linux acceptance additionally
uses `scripts/pdf-offline-linux.py`, a child-process seccomp network-deny filter, inherited by its descendants;
it does not change host firewall settings. Strong deployment isolation on each
platform remains a separate operator/container concern.

Only native-text PDFs are supported. Image-only scans produce no translation
callbacks and fail explicitly; OCR is not enabled. Source coverage, text checks
and layout warnings must be inspected. Successful processing is not proof of
full translation, intact equations, complete reading order or unclipped text.

## 中文摘要

本版本使用官方 0.7.1 源码加两个只读观察钩子及可选的窄范围原生分行修正的派生运行时
`0.7.1+ivoraige.3`，不是原样官方 wheel。Rust 的安全解析限额保持启用；
翻译前记录完整段落位置，回调按明确页/段落身份绑定同一冻结译文，不按
原文相似度或回调顺序猜测。ONNX 原生遥测在创建 session 前禁用。

包括未进入翻译回调的结构段落在内，来源必须保留四个有限数值的边界坐标。
缺失或 null 的 box 明确报不支持的 inventory，不能据此推断为保留原文项、
填零或猜测位置。已检查的固定源码路径和实测样例保留了坐标，但不代表所有
styles/formula 路径或 PDF 都如此。不接受外部预制 IR；未调用段落的原文
为 null 仍可按既有规则保留。

旧 0.6.4、`0.7.1+ivoraige.1` 与 `.2` 绑定不能交给新 renderer；旧文档、修订、快照及可读 MD/JSON
不会被改写。需重新导入原件，再人工核对新分段并迁移接受译文，不能只
改版本字段。来源模式的 PDF 原件复制保留。扫描件没有 OCR 时明确失败。

构建需 Python 3.13、Rust 1.99.1、maturin 1.15.0 与平台链接器；先运行
上述源码构建脚本，再用 `--find-links` 安装 lock。已测 Linux 构建基线为
x86_64/glibc 2.34。[Windows x64 独立组件](evidence/windows-pdf-component.md)已用合成单页验证离线解析和回放。macOS、完整原生依赖许可闭包与二进制发布尚需单独验收。

早期真实 PDF 测试与资源数据保留在[来源桥阶段证据](evidence/babeldoc-0.7.1.md)；
`.3` 的原生回归、完整依赖与冻结程序验证及验收缺口见[原生集成记录](evidence/babeldoc-native-fit-0.1.x.md)。
