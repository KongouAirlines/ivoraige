# Optional local PDF tools (P11)

This source adapter is independent of BabelDOC and MinerU translation layout
and of the translation model. It is not an installer. Configure the host with an
explicit trusted Python executable and this runner; absence does not affect
non-PDF features. The Node adapter accepts only bytes from an already
authorized document (or an explicitly supplied upload on an authorized
entry). The owner must keep the frozen source/task/artifact identity and store
the derived output through its managed artifact path.

- Bookmarks and inspection use local `pypdf` 6.x. The candidate parser accepts
  pasted TOC text, or explicit PDF directory pages. It uses dotted/tabbed
  leaders or aligned whitespace and supports coarse numeric/indent hierarchy.
  Reported PDF page numbers are one-based; a unique explicit PDF page label
  resolves automatically, or the caller can give an offset for Arabic labels.
  Otherwise the destination stays unresolved and must be edited. Save checks
  the edited hierarchy/destinations and appends by default. Replacing the
  outline needs an explicit caller choice.
- OCR needs local OCRmyPDF (tested 16.7.0), Ghostscript, Tesseract and at
  least one installed Tesseract recognition language. It supports only
  selected physical pages or all pages when none are selected. A page with
  usable extracted text is preserved instead of trying to OCR it again, even
  if selected; an image embedded on such a page is not separately OCRed.
  No cloud path, translation, dependency installation or language download is
  executed. Optional TOC OCR needs the same local dependencies and has to
  be expressly requested.
- OCR writes a derived ordinary PDF, with no forced rasterization, rescale,
  deskew, page rotation, image cleanup or optimizer. It checks page count and
  geometries before returning bytes. Changed pixels are independently checked
  in focused fixtures; this is not a blanket guarantee for all PDF producers.
  The result lists recognized pages, selected pages skipped for existing text,
  and selected failed pages, with `complete: false` for partial success.
  Global OCR failures return failed page numbers and no published result.
  No claims of full success are made for unrecognized/blank scans.
- Edits always work on a temporary private copy; original bytes and path are
  not writable through the adapter. Encrypted input is explicitly unsupported.
  Bookmark edits decline known signed PDFs; OCR does not request signature
  invalidation. Doc/page/output and TOC limits bound the optional worker, not
  other import or translation paths.

The Python sidecar follows the host's protocol version 1 framing
(`handshake → configure → tools.* → shutdown`). The private `tools.probe`,
`tools.inspect`, `tools.suggestBookmarks`, `tools.writeBookmarks` and
`tools.makeSearchable` methods are not direct application endpoints. PDF bytes
stay out of NDJSON; host and worker exchange isolated staged file paths and
the host checks the derivative's digest and size before accepting it.

Run `node --test test/pdf-tools.test.mjs`. The optional real-engine tests
use `IVORAIGE_PDF_TOOLS_TEST_PYTHON` (default `python`). PyMuPDF provides
independent bookmark hierarchy checks when present; Pillow/reportlab generate
synthetic scans, and Poppler checks text boxes and image preservation. These
are test dependencies, not production bookmark/OCR dependencies. The
production runtime/dependency licensing, package construction and three-OS
activation are not established by these source tests.

## Project owner task integration

A trusted installation can mount `ProjectPdfTools` (after Records, Tasks and
Outputs) with its Python command and optional fixed runner arguments. The
service has no automatic startup registration. `inspect(projectId, docId)`
and `suggest(projectId, docId, options)` read the owned PDF's original bytes via
its existing source-mode output adapter, verify their stored digest, and do
not create a snapshot, Tasks record or derivative. Querying another project's
document reports not found.

`submit(projectId, docId, request)` accepts either
`{tool:'bookmarks', entries, replace?, sourceDigest?}` or
`{tool:'searchable', pages?, languages?, sourceDigest?}`. For bookmarks,
`entries` contains edited title, level and confirmed one-based page. For OCR,
`pages` uses physical PDF page numbers; absent means all pages. The optional
`sourceDigest` comes from preflight and prevents applying edits to a different
original. File paths and subprocess options are not operation inputs.

The host queues one existing export task with a source-mode snapshot and the
explicit output adapter ID `pdf-bookmarks` or `pdf-searchable`. Parameters
are persisted in the task so restart/resume uses them unchanged; output
uses the existing managed PDF artifact path, digest, snapshot, checkpoint and
file ownership. An incomplete OCR artifact carries page warnings. Explicit
adapters do not join the default PDF output selection. This adds optional
parameters to the internal durable output descriptor; existing ordinary export
requests do not get arbitrary parameters or change behavior.

For source-checkout preview, set `IVORAIGE_PDF_TOOLS_PYTHON` to the absolute
path of a trusted local Python interpreter before starting the resident owner.
The source checkout supplies the runner; set `IVORAIGE_PDF_TOOLS_RUNNER` only
if using a separately installed copy of this trusted runner (absolute path).
Neither variable is a WebUI/plugin-origin override and neither triggers any
dependency download. Use a fresh acceptance data directory or stop the previous
local owner before starting with a different optional runtime configuration.

## Install a local review archive

The private npm source package `@ivoraige/pdf-tools-runner` contains only this
runner, its pinned bookmark requirements file, metadata, notice and this guide.
It contains no executable installers, Node hooks, Python interpreter, wheels,
OCR engine, model/language data or external release manifest. It is not part of
the core ivoraige npm package and does not appear as a public download in the
plugin catalogue.

From the ivoraige source checkout, using a fresh prefix you control:

```sh
mkdir -p /path/to/review-pdf-tools/archives /path/to/review-pdf-tools/install
npm pack --offline --ignore-scripts --pack-destination /path/to/review-pdf-tools/archives ./sidecars/pdf-tools
npm install --offline --ignore-scripts --no-audit --no-fund --prefix /path/to/review-pdf-tools/install \
  /path/to/review-pdf-tools/archives/ivoraige-pdf-tools-runner-0.1.0.tgz
```

Choose a dedicated Python environment and prepare its
`requirements-bookmarks.txt` using your package manager or approved local
wheelhouse (e.g. `python -m pip install --no-index --find-links <approved-wheelhouse> -r <installed-runner-directory>/requirements-bookmarks.txt`).
For optional searchable PDF/TOC OCR, explicitly install OCRmyPDF, Ghostscript,
Tesseract, and the recognition language data using trusted local packages. The
runner probes these installed prerequisites; it does not fetch them.
Observed review dependency versions: pypdf **6.21.4**, Debian OCRmyPDF
**16.7.0**, Tesseract **5.5.0** with `eng`; this is not a list of validated
versions on other platforms.

The installed runner path is
`<prefix>/node_modules/@ivoraige/pdf-tools-runner/runner.py`. Start or
restart the owner with both trusted, absolute paths:

```sh
export IVORAIGE_PDF_TOOLS_PYTHON=/absolute/path/to/python
export IVORAIGE_PDF_TOOLS_RUNNER=/absolute/install/prefix/node_modules/@ivoraige/pdf-tools-runner/runner.py
npm start
```

In Windows PowerShell, assign the paths with
`$env:IVORAIGE_PDF_TOOLS_PYTHON = (Resolve-Path <venv>\Scripts\python.exe).Path`
and `$env:IVORAIGE_PDF_TOOLS_RUNNER = (Resolve-Path <prefix>\node_modules\@ivoraige\pdf-tools-runner\runner.py).Path`
before starting the host or source desktop launcher in that environment. Those
paths are operator configuration, never input from WebUI, a document or a remote
API. To disable the component, unset both variables and restart the owner;
existing projects and exports stay in place. Changing just the terminal
environment does not change an already-running owner. Linux review smoke does
not establish Windows native install, Tauri startup or dependency closure.

### Local smoke and third-party notices

`node scripts/smoke-pdf-tools-package.mjs /absolute/path/to/python` packs in two
independent temporary directories, verifies identical archive bytes and exact
file allowlists, and installs offline in a fresh prefix without lifecycle
scripts. It requires working optional review test dependencies, runs the
bookmark/OCR tests against the installed runner outside the checkout, and
verifies a managed PDF copy across real DSH/SQLite restart. Use
`--bookmarks-only` to exercise the no-OCR installation path; it does not claim
OCR coverage. The full smoke uses PyMuPDF as an independent outline reader,
Pillow/reportlab to generate synthetic scanned pages and Poppler to inspect
text/geometry and compare page images. None are bundled.

This archive's source is MIT; its independently installed local prerequisites
retain their own notices. In the tested Debian distribution, pypdf declares
BSD-3-Clause, OCRmyPDF's primary license is MPL-2.0, Ghostscript's is
AGPL-3.0-or-later, and Tesseract/English data use Apache-2.0. The locally
installed packages can contain further terms and notices; this source archive
does not redistribute them or imply clearance to ship their binaries.
