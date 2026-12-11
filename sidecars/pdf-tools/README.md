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
