# SPDX-License-Identifier: MIT
"""Recover misplaced tagged paragraphs and opaque white-on-white figures."""
import base64
from contextlib import closing
from io import BytesIO
from math import isclose


def covers(outer, inner, margin=0.006):
    return (inner[0] >= outer[0] - margin and inner[1] >= outer[1] - margin and
            inner[2] <= outer[2] + margin and inner[3] <= outer[3] + margin)


def conflicts(block, blocks):
    if block.type != "text" or not block.bbox:
        return False
    x0, y0, x1, y1 = block.bbox
    # A logical paragraph flowing from the bottom of one column to the top
    # of another can have a single box enclosing unrelated text and figures.
    def physical_box(other):
        if other.type in {"table", "image"}:
            body = next((child for child in other.content if child.type == other.type + "_body"), None)
            return body.bbox if body else None
        return other.bbox

    return (x1 - x0 > 0.5 and y1 - y0 > 0.2 and
            any(other is not block and other.type in {"text", "table", "image"}
                and (box := physical_box(other)) and box[3] - box[1] > 0.04
                and covers(block.bbox, box) for other in blocks))


def printed_text(block):
    if block.type != "text" or any(s.type != "text" for s in block.content):
        return ""
    return "".join(c for s in block.content for c in s.content if not c.isspace() and c != "\u00ad")


def split_columns(block, candidates, next_index):
    """Use two unique physical boxes only if they account for every character."""
    text = printed_text(block)
    if not text or block.anchor:
        return None
    x0, _, x1, _ = block.bbox
    starts, ends = [], []
    for other in candidates:
        if not other.bbox or not covers(block.bbox, other.bbox):
            continue
        part = printed_text(other)
        if len(part) < 24 or len(part) >= len(text):
            continue
        if text.startswith(part):
            starts.append((part, other.bbox))
        if text.endswith(part):
            ends.append((part, other.bbox))
    if len(starts) != 1 or len(ends) != 1:
        return None
    (first, left), (last, right) = starts[0], ends[0]
    if (first + last != text or left[2] > right[0] or left[1] < right[3] or
            left[0] - x0 > 0.02 or x1 - right[2] > 0.02):
        return None
    # Keep the actual tagged spans, including emphasis and punctuation.
    pieces = [[], []]
    remaining = len(first)
    for span in block.content:
        cut = 0
        while cut < len(span.content) and remaining:
            c = span.content[cut]
            remaining -= int(not c.isspace() and c != "\u00ad")
            cut += 1
        if cut:
            pieces[0].append(span.model_copy(update={"content": span.content[:cut]}))
        if cut < len(span.content):
            pieces[1].append(span.model_copy(update={"content": span.content[cut:]}))
    return [block.model_copy(update={"bbox": left, "content": pieces[0]}),
            block.model_copy(update={"bbox": right, "content": pieces[1], "index": next_index,
                                     "continues_prev": None})]


def recover_columns(primary, alternate, indices, fixed, unresolved):
    """Apply matching columns without changing any other text or image angle."""
    from docvortex.document.pdf.layout import read_layout_geometry

    if [p.page_idx for p in alternate.pages] != list(range(len(indices))):
        raise ValueError("Unexpected page identities in MinerU geometry analysis")
    try:
        frames = read_layout_geometry(primary.middle_json)
        subset = read_layout_geometry(alternate.middle_json)
    except ValueError:
        unresolved.update(indices)
        return
    layouts = {p["page_idx"]: p for p in primary.middle_json.extensions["docvortex_layout"]["pages"]}
    for i, candidate in zip(indices, alternate.pages):
        if not all(isclose(a, b, abs_tol=0.1) for a, b in zip(frames[i], subset[candidate.page_idx])):
            unresolved.add(i)
            continue
        page = primary.pages[i]
        blocks, remap = [], {}
        for pos, block in enumerate(page.blocks):
            # Source indices need not be consecutive. Shift later blocks by
            # exactly the number of inserted pieces, preserving existing gaps.
            index = block.index + len(blocks) - pos
            remap[str(block.index)] = str(index)
            pair = None
            if conflicts(block, page.blocks):
                pair = split_columns(block, candidate.blocks, index + 1)
                if pair:
                    fixed.add(i)
                else:
                    unresolved.add(i)
            first = pair[0] if pair else block
            blocks.append(first.model_copy(update={"index": index}))
            if pair:
                blocks.append(pair[1])
        if len(blocks) != len(page.blocks):
            page.blocks = blocks
            if rotations := layouts[i].get("image_rotations"):
                layouts[i]["image_rotations"] = {remap[k]: angle for k, angle in rotations.items() if k in remap}


def isolated(child, parent, blocks):
    """Do not bake a nearby paragraph or caption into the replacement raster."""
    if child.type != "image_body" or not child.image_base64 or not child.bbox:
        return False
    x0, y0, x1, y1 = child.bbox
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
        return False
    for group, skip in ((blocks, parent), (parent.content, child)):
        for item in group:
            if item is skip:
                continue
            if not item.bbox:
                return False
            left, top, right, bottom = item.bbox
            if left < x1 and top < y1 and right > x0 and bottom > y0:
                return False
    return True


def recover_figure(child, page_index, pdf):
    """Recrop only an empty raster. Some tagged graphics are white on colour."""
    from docvortex.foundation._image_payload import parse_image_data_uri_strict
    from PIL import Image

    def flat(data):
        with Image.open(BytesIO(data)) as image:
            return all(low == high for low, high in image.convert("RGB").getextrema())

    try:
        if not flat(parse_image_data_uri_strict(child.image_base64)[0]):
            return False
        visible = pdf.render_image(page_index, bbox=child.bbox, image_format="png").data
        if flat(visible):
            return False
    except (OSError, RuntimeError, ValueError, Image.DecompressionBombError):
        return False
    child.image_base64 = "data:image/png;base64," + base64.b64encode(visible).decode("ascii")
    return True


def recover_tagged(path, result, report, scratch):
    """Compare against MinerU's own geometry-based analysis of the same pages."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    from docvortex.document.pdf import PDFDocument
    from docvortex.document.pdf.pdfium import pdfium_guard
    from mineru.parser import parse

    used = set(report["ocr"])
    pages = {p.page_idx: p for p in result.pages if p.page_idx not in used}
    if not pages:
        return
    with pdfium_guard(), closing(pdfium.PdfDocument(path)) as source:
        if not raw.FPDFCatalog_IsTagged(source):
            return
        wanted = [i for i, p in pages.items() if any(conflicts(b, p.blocks) for b in p.blocks)]
        if wanted:
            try:
                # Import only these pages into a fresh document. The document's
                # semantic catalogue is deliberately absent in this second view.
                with closing(pdfium.PdfDocument.new()) as visual:
                    visual.import_pages(source, pages=wanted)
                    visual.save(scratch)
            except (pdfium.PdfiumError, OSError, ValueError):
                report["overlap"] = wanted
                return
    fixed, unresolved = set(), set()
    with PDFDocument(str(path)) as pdf:
        for i, page in pages.items():
            for block in page.blocks:
                if block.type == "image":
                    for child in block.content:
                        if isolated(child, block, page.blocks) and recover_figure(child, i, pdf):
                            fixed.add(i)
    if wanted:
        try:
            second = parse(scratch, tier="flash", ocr_mode="txt")
        except (ValueError, OSError, RuntimeError, pdfium.PdfiumError):
            unresolved.update(wanted)
        else:
            recover_columns(result, second, wanted, fixed, unresolved)
    if fixed:
        report["tagged"] = sorted(fixed)
    if unresolved:
        report["overlap"] = sorted(unresolved)
