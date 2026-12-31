# MinerU source plugin

This MIT-licensed ivoraige adapter connects a local MinerU 4.5.8 and
DocVortex 0.11.5 runtime to PDF import and same-engine PDF replay. The plugin
package contains the bridge code. It does not include Python, third-party
packages, models, or fonts, and it does not mirror those files.

To build the adapter alone, run `node scripts/build-plugin-delivery.mjs
--adapter mineru --output <existing-directory>` from the ivoraige checkout.
The command prints the archive name, byte count and SHA-256.

On Windows x64, open **Plugins → MinerU**, review the terms and download, and
confirm. The adapter comes from the project's GitHub Release. The preparation
module downloads pinned Python 3.13.12, 100 package archives and 15 model files
directly from Python.org, PyPI and Hugging Face, verifies their recorded SHA-256
values, and prepares an isolated local runtime. Those third-party files total
615,244,764 bytes. The main installer does not carry them. The lock is a
byte-identification and source list, not permission to redistribute them.

If prompted, install or repair the [Microsoft Visual C++ Redistributable
(x64)](https://aka.ms/vc14/vc_redist.x64.exe) and retry the plugin installation.
Windows may ask for administrator approval. The installer comes from Microsoft.
ivoraige checks for the required libraries before downloading the runtime and
models, then loads ONNX Runtime once during setup to confirm it works.

The CLI equivalent is `ivoraige plugins install mineru --confirm`; use
`--file PATH` to supply a trusted local adapter `.tar.gz`. A local adapter
still needs the third-party runtime download. Use `ivoraige plugins list` to
check status, or `ivoraige plugins disable mineru`, `enable mineru`, and
`remove mineru` to change selection. Save work, stop the host and reopen it
after a change; confirm **Ready** before importing a PDF. A failed download or
verification can be retried after checking network access and free space.

Choose **Basic** for tables, formulas or scanned pages. This is the default
for a managed installation. **Flash** is faster for text previews and may
miss table structure. Both modes share the local runtime. The equivalent
command is `ivoraige import paper.pdf --adapter mineru --source-lang en
--parse-mode basic`. Substitute `flash` for a quick preview. A later import
in a different mode keeps its own source and revisions.

For development, an existing local runtime may be supplied through the
plugin's `directory`, `command`, `args`, and `modelDirs` configuration. A custom
`standard` deployment keeps its own VLM configuration and does not advertise
the two local ONNX modes. The host owns the document store. The adapter keeps
MinerU source resources in a separate directory beside that store. Leave the runtime and saved source
resources in place while documents depend on them. A managed runtime is probed
when installed or on host startup; opening the plugin page does not launch it.
Missing runtime or models leave TXT and other available capabilities usable.

MinerU runs locally with `MINERU_MODEL_SOURCE=local`, the ONNX small-model
backend, and offline Hugging Face and Transformers settings. It does not fetch
models while parsing. Parsing and replay require no translation service.
Import and translated replay require the matching source binding;
translated replay also requires the original managed plugin delivery.
Keep the matching runtime and profile for older documents. A 4.0.10 source
can still provide the original PDF from a verified bundle. Use the original
runtime to render a translated PDF from its frozen revisions. OCR,
tables, formulas, reading order, and page layout can need human review. A
working installation does not establish accuracy for every PDF.

Before choosing the download, read the [MinerU license and service terms](https://github.com/opendatalab/MinerU/blob/mineru-4.5.8-released/LICENSE.md)
and the [model repository README](https://huggingface.co/opendatalab/MinerU-4.5_models_onnx/blob/c1c1ce8617bb98df6bf67a2b3ee09bed8bfa16dc/README.md).
MinerU's open-source terms include thresholds for monthly active users and
revenue above which a commercial license is required, and terms for providing
online services. Decide whether your intended use meets those terms. Model
source licenses and attribution for some converted models remain under review;
their repository label alone does not settle every original model's rights.
See [NOTICES.md](NOTICES.md) for sources and the limits of this review.
