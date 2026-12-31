# Third-party sources and notices

The MIT license covers the ivoraige MinerU adapter and its Python bridge. See
[LICENSE](LICENSE). This file identifies third-party material used by an
optional local runtime. The adapter package does not redistribute that
material. A user-initiated preparation retrieves it from its original
hosts, retains included package notices, and uses the pinned versions and
hashes in [windows-x64.lock.json](windows-x64.lock.json).

- [MinerU 4.5.8](https://github.com/opendatalab/MinerU/tree/mineru-4.5.8-released)
  is by OpenDataLab. Read its [license and service terms](https://github.com/opendatalab/MinerU/blob/mineru-4.5.8-released/LICENSE.md)
  before installation or use. Its terms include conditions beyond the
  Apache-2.0 base text, including commercial-license thresholds and online
  service conditions.
- [DocVortex 0.11.5](https://github.com/myhloli/DocVortex/tree/v0.11.5)
  is a separate upstream project. Its [source license](https://github.com/myhloli/DocVortex/blob/v0.11.5/LICENSE.md),
  PyPI package metadata, and bundled [font notice](https://github.com/myhloli/DocVortex/blob/v0.11.5/src/docvortex/resources/fonts/NOTICE)
  should be read together; a top-level MIT label does not replace embedded
  font and dependency notices.
- [ONNX Runtime for Windows ML](https://pypi.org/project/onnxruntime-windowsml/1.30.1.202610302006/) requires
  the [Microsoft Visual C++ Redistributable (x64)](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist).
  Microsoft provides its own installer and license. ivoraige neither bundles
  nor runs that installer.
- [Python 3.13.12](https://www.python.org/downloads/release/python-31312/)
  is supplied by the Python Software Foundation under the
  [Python license](https://docs.python.org/3.13/license.html).
- The pinned [MinerU ONNX model revision](https://huggingface.co/opendatalab/MinerU-4.5_models_onnx/tree/c1c1ce8617bb98df6bf67a2b3ee09bed8bfa16dc)
  is attributed to OpenDataLab and upstream model authors identified in its
  [manifest](https://huggingface.co/opendatalab/MinerU-4.5_models_onnx/blob/c1c1ce8617bb98df6bf67a2b3ee09bed8bfa16dc/manifest.json)
  and [README](https://huggingface.co/opendatalab/MinerU-4.5_models_onnx/blob/c1c1ce8617bb98df6bf67a2b3ee09bed8bfa16dc/README.md).
  Layout, OCR, formula, and table models may have different original sources.
  Attribution and redistribution rights for every converted file have not yet
  been confirmed. In particular, the original source and notice for the table
  UNet model remain unresolved.

The lock records 100 Python package archives from `files.pythonhosted.org`
and 15 model files from `huggingface.co`, each with an expected SHA-256. Their
own license and notice files remain applicable. This notice does not claim
that the runtime, dependencies, fonts, or models have completed a
redistribution-rights review. ivoraige does not host a mirror of those files.
