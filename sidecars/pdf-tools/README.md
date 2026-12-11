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
