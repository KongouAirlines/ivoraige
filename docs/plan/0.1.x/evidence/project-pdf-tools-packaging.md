# P11 local source-runner packaging evidence

This is an optional local review archive, not a published component or bundled
runtime. Base: PR #116 head `6abc13dc11fc66b5a681e5d127a9ed3af51f0153`,
exact tree `ea215765574283d6f11bca0dfbb860a434aae0d7`, plus this packaging
change. Install instructions and optional dependency notices are in
[the source runner guide](../../../../sidecars/pdf-tools/README.md).

## Reproduction and results

```sh
node scripts/smoke-pdf-tools-package.mjs "$(command -v python)"
node scripts/smoke-pdf-tools-package.mjs "$(command -v python)" --bookmarks-only
```

Debian 13 x86-64, Node 24.24.0 compatibility line, npm 11.21.3 and Python
3.12. Two independent source staging directories emitted byte-identical
archives, SHA-256
`75f4913cbf5637d701ddb8abe4a2665e658170d0c02146ae3f6e0e298fbcc09d`.
The archive names exactly its source runner, manifest, README, license and
pinned pypdf requirements. Fresh-prefix npm installation used a fresh cache,
offline mode and no lifecycle scripts; each installed file digest was checked
against its source. The installed runner path outside the checkout was used for
all component calls, including the resumed project task.

- **Full optional install: 4/4, no skips.** Local preinstalled pypdf 6.21.4,
  OCRmyPDF 16.7.0, Ghostscript 10.05.1, Tesseract 5.5.0 and `eng`.
  Independent PyMuPDF checked existing and edited outline hierarchies and
  physical destinations. Pure scanned and mixed synthetic PDFs gained an
  aligned text layer confirmed by Poppler extraction and bounding boxes;
  observed OCR-page raster images were byte-identical at 72 DPI. Existing
  native text was not duplicated, and a blank scan was reported as a failed
  page rather than claimed as searchable. Originals were unchanged.
- **Bookmarks-only install: 3/3, no skips.** The runtime test process used
  an empty PATH so OCR cannot resolve, while explicit absolute Node/Python
  paths still worked. Bookmarks remained available and finished; no OCR
  fallback or install was attempted.
- **Owner and data.** Real DSH/SQLite project task reopened paused with its
  frozen input parameters and source snapshot. Starting without the optional
  component refused to resume; explicit activation from the installed runner
  completed the same task as a managed PDF artifact, with zero translation
  calls. Read-only preflight and cross-project denials were tested. This
  verifies the owner service and artifact storage, not browser pairing/HTTP or
  a native window.

## Remaining evidence

The system OCR dependencies were already present, not independently installed
from a clean OS image. Package smoke proves only the runner packaging and
explicit activation boundary; no Windows/macOS dependency closure, Windows
installer, native Tauri or plugin-catalog download was exercised or published.
Before representing those as supported deliverables, repeat activation,
bookmarks and searchable-copy checks from a fresh Windows profile using the
actual native workbench and a standalone PDF viewer, and verify the approved
system dependencies and distribution notices. If a packaged OCR runtime is
later shipped rather than locally supplied, audit its complete dependency,
language-data and license closure separately.
