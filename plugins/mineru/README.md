# MinerU source plugin

This MIT-licensed ivoraige adapter connects a local MinerU 4.0.10 and
DocVortex 0.6.21 runtime to PDF import and same-engine PDF replay. The plugin
package contains the bridge code. It does not include Python, third-party
packages, models, or fonts, and it does not mirror those files.

To build the adapter alone, run `node scripts/build-plugin-delivery.mjs
--adapter mineru --output <existing-directory>` from the ivoraige checkout.
The command prints the archive name, byte count and SHA-256.

The Windows x64 preparation module exports
`prepareRuntime({ directory, signal, onProgress })`. After the user chooses
MinerU and agrees to the third-party terms and download, the caller may invoke
it to prepare an isolated temporary directory. It downloads the pinned Python
3.13.12 embedded runtime, 117 package archives, and 16 model files directly
from the sources listed in `windows-x64.lock.json`, verifies their recorded
SHA-256 values, and returns `{ command, args, modelDirs }` for installation.
The main application has not yet connected this preparation step to its plugin
install flow. The lock is a byte-identification and source list, not permission
to redistribute the downloaded files.

For development, an existing local runtime may be supplied through the
plugin's `directory`, `command`, `args`, and `modelDirs` configuration. The
host owns the document store; the adapter keeps MinerU source resources in a
separate directory beside that store. Leave the runtime and saved source
resources in place while documents depend on them. A managed runtime is probed
when installed or on host startup; opening the plugin page does not launch it.
Missing runtime or models leave TXT and other available capabilities usable.

MinerU runs locally with `MINERU_MODEL_SOURCE=local`, the ONNX small-model
backend, and offline Hugging Face and Transformers settings. It does not fetch
models while parsing. Parsing and replay require no translation service.
Import and translated replay require the matching source binding;
translated replay also requires the original managed plugin delivery. OCR,
tables, formulas, reading order, and page layout can need human review. A
working installation does not establish accuracy for every PDF.

Before choosing the download, read the [MinerU license and service terms](https://github.com/opendatalab/MinerU/blob/mineru-4.0.10-released/LICENSE.md)
and the [model repository README](https://huggingface.co/opendatalab/MinerU-4_models_onnx/blob/358310b4f64b95f9fefc372ad899356e4111f376/README.md).
MinerU's open-source terms include thresholds for monthly active users and
revenue above which a commercial license is required, and terms for providing
online services. Decide whether your intended use meets those terms. Model
source licenses and attribution for some converted models remain under review;
their repository label alone does not settle every original model's rights.
See [NOTICES.md](NOTICES.md) for sources and the limits of this review.
