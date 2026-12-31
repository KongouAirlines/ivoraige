# SPDX-License-Identifier: MIT
"""Prepare local page ranges for MinerU without changing the managed PDF."""
import re
from collections import Counter
from contextlib import closing
from itertools import islice
from math import atan2, degrees, isfinite
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory


class PdfInputError(ValueError):
    """Fixed reason codes only. Never return parser diagnostics to a caller."""


def upright_rotation(angles):
    """PDFium reports the text matrix clockwise before the page's /Rotate."""
    counts = Counter()
    total = 0
    for angle in angles:
        total += 1
        if isfinite(angle):
            quadrant = round(angle / 90)
            if abs(angle - quadrant * 90) < 4:
                counts[-quadrant * 90 % 360] += 1
    if counts:
        rotation, votes = counts.most_common(1)[0]
        if votes >= 32 and votes >= total * 0.9:
            return rotation
    return None


def inspect_page(page, auto):
    import pypdfium2.raw as raw
    from docvortex.document.pdf.classification_visuals import page_image_coverage, image_text_signal

    # Only sample letters with an unambiguous horizontal writing convention.
    # A vertical CJK column, chart labels or one page number cannot turn a page.
    with closing(page.get_textpage()) as text:
        count = text.count_chars()
        letters = []
        for i in range(0, count, max(1, (count + 511) // 512)):
            code = raw.FPDFText_GetUnicode(text, i)
            if 65 <= code <= 90 or 97 <= code <= 122:
                letters.append(degrees(raw.FPDFText_GetCharAngle(text, i)))
        rotation = upright_rotation(letters)
    scan = False
    if auto:
        # A scan may cover only part of a larger sheet. A stamp, running
        # header or invisible search layer does not make it a text page.
        coverage = page_image_coverage(page)
        if coverage >= 0.2:
            scan = count < 80 or image_text_signal(page, count, 50)["image_backed_ocr"]
        elif count < 80:
            # Outlined glyphs have neither a text layer nor a bitmap. Do not
            # force OCR on empty pages or a few decorative rules.
            paths = (obj for obj in page.get_objects() if obj.type == raw.FPDF_PAGEOBJ_PATH)
            scan = next(islice(paths, 79, 80), None) is not None
    return rotation, scan, count


def rotation_from_lines(first, reverse, axis):
    """Require several readable lines and a clear win over the reverse side."""
    def score(rows):
        letters = [sum(c.isalpha() for c in text) for text, confidence in rows if confidence >= 0.88]
        return sum(n for n in letters if n >= 6) if sum(n >= 6 for n in letters) >= 3 else 0

    left, right = score(first), score(reverse)
    if max(left, right) < 32 or max(left, right) < 3 * min(left, right):
        return None
    return axis if left > right else (axis + 180) % 360


def stable_skew(angles):
    """Use only a dominant text baseline, never one tilted stamp or caption."""
    if len(angles) < 8 or not all(map(isfinite, angles)):
        return 0
    tilt = median(angles)
    if 1.5 <= abs(tilt) <= 9 and sum(abs(a - tilt) <= 0.8 for a in angles) >= 0.75 * len(angles):
        return round(tilt, 2)
    return 0


def fit_scan(page, tilt):
    import ctypes
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw

    bounds = page.get_bbox()
    left, bottom, right, top = bounds
    # OCR uses top-down image coordinates, PDF uses a bottom-up y axis.
    x, y = (left + right) / 2, (bottom + top) / 2
    transform = pdfium.PdfMatrix().translate(-x, -y).rotate(tilt, ccw=True)
    x0, y0, x1, y1 = transform.on_rect(*bounds)
    scale = min((right - left) / (x1 - x0), (top - bottom) / (y1 - y0))
    matrix = transform.scale(scale, scale).translate(x, y).to_raw()
    return bool(raw.FPDFPage_TransFormWithClip(page, ctypes.byref(matrix), None))


def deskew_scan(doc, index, tilt):
    """Straighten a pure scan in a transient parse copy, never the managed PDF."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw

    with closing(doc[index]) as page:
        bounds = page.get_bbox()
        left, bottom, right, top = bounds
        clipped = bounds != page.get_mediabox()
        has_image = False
        for obj in page.get_objects(max_depth=1):
            if obj.type != raw.FPDF_PAGEOBJ_IMAGE:
                return False
            x0, y0, x1, y1 = obj.get_bounds()
            if not (left <= x0 < x1 <= right and bottom <= y0 < y1 <= top):
                clipped = True
            has_image = True
        if not has_image:
            return False
        if not clipped and raw.FPDFPage_GetAnnotCount(page) == 0:
            return fit_scan(page, tilt)
        # A transform on the underlying image could reveal data outside a
        # CropBox or leave annotations in their old positions. Use only the
        # visible pixels, in the already corrected cardinal orientation.
        w, h = page.get_size()
        with closing(page.render(scale=min(3, 2600 / max(w, h)), draw_annots=True)) as bitmap:
            image = pdfium.PdfImage.new(doc)
            image.set_bitmap(bitmap)
            image.set_matrix(pdfium.PdfMatrix().scale(w, h))
    with closing(doc.new_page(w, h, index + 1)) as upright:
        upright.insert_obj(image)
        upright.gen_content()
        applied = fit_scan(upright, tilt)
    doc.del_page(index if applied else index + 1)
    return applied


def long_lines(image, ocr):
    import numpy as np

    horizontal, vertical = [], []
    for box in ocr.ocr(image, det=True, rec=False)[0] or []:
        p = np.asarray(box, dtype=np.float32)
        if p.shape != (4, 2) or not np.isfinite(p).all():
            continue
        p = np.clip(p, 0, np.asarray(image.shape[1::-1], dtype=np.float32))
        u = (p[1] - p[0] + p[2] - p[3]) * 0.5
        v = (p[3] - p[0] + p[2] - p[1]) * 0.5
        if np.linalg.norm(v) > np.linalg.norm(u):
            u, v = v, u
        length, height = np.linalg.norm(u), np.linalg.norm(v)
        if height >= 7 and length > max(110, 4 * height):
            lines = horizontal if abs(u[0]) > abs(u[1]) else vertical
            slope = (degrees(atan2(u[1], u[0])) + 45) % 90 - 45
            lines.append((length, slope, p))
    return horizontal, vertical


def read_region(image, region):
    """Use the same local recognition cache on the requested area only."""
    import numpy as np
    from mineru.model.runtime.hybrid import AtomicModelName, AtomModelSingleton
    from PIL import ImageOps

    x, y, right, bottom = region
    crop = image.crop((int(x * image.width), int(y * image.height),
                       min(image.width, int(right * image.width) + 1),
                       min(image.height, int(bottom * image.height) + 1)))
    if min(crop.size) < 3:
        return ""
    crop = ImageOps.expand(crop, border=12, fill="white")
    pixels = np.asarray(crop.convert("RGB"))[:, :, ::-1].copy()
    ocr = AtomModelSingleton().get_atom_model(AtomicModelName.OCR, lang="ch")
    lines = ocr.ocr(pixels, det=True, rec=True)[0] or []
    return "\n".join(text for _, (text, _) in lines if text.strip())[:32768]


def scan_correction(page):
    """Reuse MinerU's own OCR cache. Compare at most six long lines each way."""
    import numpy as np
    from mineru.model.ocr.image import get_rotate_crop_image
    from mineru.model.runtime.hybrid import AtomicModelName, AtomModelSingleton

    ocr = AtomModelSingleton().get_atom_model(AtomicModelName.OCR, lang="ch")
    with closing(page.render(scale=1250 / max(page.get_size()), draw_annots=False)) as bitmap:
        image = np.asarray(bitmap.to_pil().convert("RGB"))[:, :, ::-1].copy()
    horizontal, vertical = long_lines(image, ocr)
    if max(len(horizontal), len(vertical)) < max(3, 3 * min(len(horizontal), len(vertical))):
        return None, 0
    axis = 0
    if len(vertical) > len(horizontal):
        # A vertical quadrilateral can start at either end of a printed
        # line. Detect again on a horizontal image rather than infer its
        # reading direction from corner order.
        axis = 90
        image = np.rot90(image, -1).copy()
        horizontal, vertical = long_lines(image, ocr)
        if len(horizontal) < max(3, 3 * len(vertical)):
            return None, 0
    tilt = stable_skew([slope for _, slope, _ in horizontal])
    crops = []
    for _, _, points in sorted(horizontal, key=lambda line: line[0], reverse=True)[:6]:
        if tilt:
            crops.append(get_rotate_crop_image(image, points))
        else:
            x0, y0 = points.min(axis=0).astype(int)
            x1, y1 = points.max(axis=0).astype(int)
            crops.append(image[y0:y1, x0:x1])

    def read(angle):
        inputs = [np.rot90(crop, -(angle // 90)).copy() for crop in crops]
        return ocr.ocr(inputs, det=False, rec=True)[0] or []

    return rotation_from_lines(read(0), read(180), axis), tilt


def recover_pdf(source, destination):
    """Ask qpdf to rebuild a missing cross-reference table in an isolated copy."""
    from io import BytesIO

    try:
        import pikepdf
    except ImportError as exc:
        raise PdfInputError("repair-unavailable") from exc
    data = source.read_bytes()
    # With no end marker qpdf can discard the last object, including a page.
    if data.rstrip().endswith(b"endobj"):
        data += b"\n%%EOF\n"
    try:
        with pikepdf.open(BytesIO(data), attempt_recovery=True) as recovered:
            if recovered.is_encrypted:
                raise PdfInputError("locked")
            if not recovered.pages or any(
                    word in warning.lower() for warning in recovered.get_warnings()
                    for word in ("pages tree", "ignoring", "eof after", "missing page", "invalid page")):
                raise PdfInputError("damaged")
            recovered.save(destination, deterministic_id=True)
    except pikepdf.PasswordError as exc:
        raise PdfInputError("locked") from exc
    except pikepdf.PdfError as exc:
        raise PdfInputError("damaged") from exc


def prepare(source, destination, auto):
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    from docvortex.document.pdf.pdfium import pdfium_guard

    rotations, scans, uncertain, deskewed = {}, [], [], []
    with pdfium_guard(), closing(pdfium.PdfDocument(source)) as doc:
        count = len(doc)
        normalized = not raw.FPDF_DocumentHasValidCrossReferenceTable(doc)
        for index in range(count):
            with closing(doc[index]) as page:
                rotation, scan, _ = inspect_page(page, auto)
                tilt = 0
                if scan:
                    scans.append(index)
                    try:
                        correction, tilt = scan_correction(page)
                    except (ImportError, RuntimeError, ValueError, TypeError, IndexError):
                        correction, tilt = None, 0
                    if correction is None:
                        uncertain.append(index)
                        rotation = None
                    else:
                        rotation = (page.get_rotation() + correction) % 360
                if rotation is not None and page.get_rotation() != rotation:
                    rotations[index] = rotation
                    page.set_rotation(rotation)
            if tilt and deskew_scan(doc, index, tilt):
                deskewed.append(index)
        if rotations or deskewed or normalized:
            doc.save(destination)
    return count, rotations, scans, uncertain, deskewed, normalized


def merge_ranges(results, count, retry=None):
    from docvortex.schema import MiddleJson
    from mineru.parser.base import ParseResult

    def aligned(wanted, result):
        layout = result.middle_json.extensions.get("docvortex_layout", {})
        if (layout.get("version") != 1 or [p.page_idx for p in result.pages] != wanted or
                [p["page_idx"] for p in layout.get("pages", [])] != wanted):
            raise ValueError("MinerU page range returned unexpected page identities")
        return zip(result.pages, layout["pages"])

    ordered = sorted((pair for group in results for pair in aligned(*group)), key=lambda pair: pair[0].page_idx)
    if [p.page_idx for p, _ in ordered] != list(range(count)):
        raise ValueError("MinerU page ranges do not cover the original PDF")
    accepted = []
    if retry:
        for page, layout in aligned(*retry):
            if prefer_ocr(ordered[page.page_idx][0], page):
                accepted.append(page.page_idx)
                ordered[page.page_idx] = page, layout
    base = results[0][1].middle_json
    pages = [page for page, _ in ordered]
    extensions = {**base.extensions, "docvortex_layout": {
        **base.extensions["docvortex_layout"], "pages": [layout for _, layout in ordered]}}
    # Keep typed pages including in-memory image payloads. ParseResult.save()
    # materializes the merged tree and validates all references in one operation.
    return ParseResult(MiddleJson(pages=pages, metadata=base.metadata, extensions=extensions,
                                  is_full_document=True)), accepted


def large_images(page):
    for block in page.blocks:
        if block.type == "image":
            body = next((child for child in block.content if child.type == "image_body"), None)
            if not body or not body.bbox:
                continue
            # Middle JSON 2.1 encloses captions in the parent box. The scan
            # coverage decision concerns only the image itself.
            x0, y0, x1, y1 = body.bbox
            if (x1 - x0) * (y1 - y0) >= 0.2:
                yield body


def printed_lines(data_uri):
    """Probe only an existing image payload. Never resolve a URL or path."""
    if not data_uri:
        return False
    from io import BytesIO

    import numpy as np
    from docvortex.foundation._image_payload import parse_image_data_uri_strict
    from mineru.model.runtime.hybrid import AtomicModelName, AtomModelSingleton
    from PIL import Image

    try:
        with Image.open(BytesIO(parse_image_data_uri_strict(data_uri)[0])) as source:
            source.thumbnail((1200, 1200))
            image = np.asarray(source.convert("RGB"))[:, :, ::-1].copy()
        ocr = AtomModelSingleton().get_atom_model(AtomicModelName.OCR, lang="ch")
        return max(map(len, long_lines(image, ocr))) >= 6
    except (OSError, ValueError, RuntimeError, TypeError, IndexError):
        return False


def hidden_prose(page):
    """A large scan can sit beside native paragraphs, even on the same sheet."""
    for body in large_images(page):
        if len(re.findall(r"[^\W\d_]", body.content)) >= 240 or printed_lines(body.image_base64):
            return True
    return False


def overlap_fraction(rect, region):
    left, top, right, bottom = rect
    width = max(0, min(right, region[2]) - max(left, region[0]))
    height = max(0, min(bottom, region[3]) - max(top, region[1]))
    return width * height / ((right - left) * (bottom - top))


def prefer_ocr(original, candidate):
    """Recover a missed column without sacrificing selectable paragraphs.

    Both views are from MinerU on exactly the same physical page. Only adopt
    its OCR layout if prose actually appeared inside the old image and native
    paragraphs survived. Never mix coordinates or guess a split/merged link.
    """
    if any(b.type in {"table", "list", "index", "code", "equation", "chart", "ref_text"}
           for b in original.blocks):
        return False

    def letters(block):
        return "".join(c.lower() for span in block.content if isinstance(span.content, str)
                       for c in span.content if c.isalnum())

    regions = [b.bbox for b in large_images(original)]
    inline_types = {"text", "header", "footer", "doc_title", "paragraph_title", "page_footnote"}
    prose = [(b, letters(b)) for b in candidate.blocks if b.type in inline_types and b.bbox]
    if not any(b.type == "text" and len(text) >= 100 and any(overlap_fraction(b.bbox, r) >= 0.85 for r in regions)
               for b, text in prose):
        return False
    restored = []
    for source in original.blocks:
        if source.type not in {"text", "paragraph_title", "doc_title", "page_footnote"}:
            continue
        if not source.bbox or getattr(source, "anchor", None) or any(span.type != "text" for span in source.content):
            return False
        native = letters(source)
        if len(native) < 10 and not any(span.styles for span in source.content):
            continue
        matched = [b for b, text in prose if text == native and
                   min(overlap_fraction(source.bbox, b.bbox), overlap_fraction(b.bbox, source.bbox)) >= 0.75]
        if len(matched) == 1 and not any(b is matched[0] for _, b in restored):
            restored.append((source, matched[0]))
        elif any(span.styles for span in source.content) or native not in "".join(
                text for b, text in prose if max(overlap_fraction(b.bbox, source.bbox),
                                                 overlap_fraction(source.bbox, b.bbox)) >= 0.65):
            return False
    for source, target in restored:
        target.content = source.content
    return True


def recover_insets(result, report, parse_ocr):
    """The first pass is usable even when optional recognition fails."""
    used = set(report["ocr"])
    retry = [p.page_idx for p in result.pages if p.page_idx not in used and hidden_prose(p)]
    if not retry:
        return result
    try:
        fallback = parse_ocr(retry)
    except (OSError, ImportError, RuntimeError, ValueError):
        report["unconfirmed"] = retry
        return result
    # Invalid page identities are protocol errors, never a quality fallback.
    count = len(result.pages)
    merged, accepted = merge_ranges([(list(range(count)), result)], count, (retry, fallback))
    report["ocr"] = sorted(used.union(accepted))
    missing = sorted(set(retry) - set(accepted))
    if missing:
        report["unconfirmed"] = missing
    return merged


def region_chars(geometry, bounds):
    x0, y0, x1, y1 = bounds
    return [c for c in geometry.chars if not c["is_generated"] and
            x0 <= (c["bbox"][0] + c["bbox"][2]) / 2 <= x1 and
            y0 <= (c["bbox"][1] + c["bbox"][3]) / 2 <= y1]


def script_line(geometry, bounds):
    """Look for one unambiguous horizontal assignment with raised/lowered letters.

    Keep the parser's reading order everywhere else. PDF text operators often
    write all subscripts *after* the baseline, even within a sentence.
    """
    from docvortex.analyzers.pdf import classify_char_script_roles

    chars = region_chars(geometry, bounds)
    equals = [c for c in chars if c["char"] == "="]
    if len(equals) != 1:
        return None
    anchor = equals[0]
    line = sorted((c for c in chars if abs(c["origin"][1] - anchor["origin"][1]) <=
                   anchor["font"]["size"] * 0.60), key=lambda c: c["bbox"][0])
    if len(line) > 300 or any(c["rotation"] or len(c["char"]) != 1 for c in line):
        return None
    roles = classify_char_script_roles(line, tight_bboxes=geometry.tight_bboxes, origins=geometry.origins)
    base, scripts, math = [], [], []
    for c, role in zip(line, roles):
        char = c["char"]
        if char.isspace():
            continue
        if role == "body":
            base.append(char)
            math.append(char)
        elif char.isascii() and char.isalnum() and math and math[-1].isalnum():
            scripts.append(char)
            math.append(("_" if role == "sub" else "^") + "{" + char + "}")
        else:
            return None
    if not scripts:
        return None
    expression = "".join(math)
    atom = r"[a-zA-Z0-9](?:[_^]\{[a-zA-Z0-9]\})?"
    match = re.search(r"(?<!\w)" + atom + "=" + atom + r"(?:[+\-*/]" + atom + r")*(?![\w=])", expression)
    if not match or not all(ch in match.group() for ch in ("{", "}")):
        return None
    prefix, suffix = expression[:match.start()], expression[match.end():]
    if any(c in prefix + suffix for c in "_^{}"):
        return None
    return prefix, match.group(), suffix, "".join(base), "".join(scripts)


def scripted_body(span, evidence):
    """Require an exact, unique native line, including every displaced glyph."""
    from docvortex.schema import EquationInlineSpan

    prefix, formula, suffix, base, scripts = evidence
    indexes = [i for i, c in enumerate(span.content) if not c.isspace()]
    source = "".join(span.content[i] for i in indexes)
    displaced = base + scripts
    ordered = prefix + re.sub(r"[_^]\{(.)\}", r"\1", formula) + suffix
    matches = {line for line in (displaced, ordered) if line in source}
    if len(matches) != 1 or span.styles:
        return None
    line = matches.pop()
    if source.count(line) != 1:
        return None
    start = source.index(line)
    end = start + len(line)
    left = span.content[:indexes[start + len(prefix)]]
    right = span.content[indexes[end - 1] + 1:]
    if suffix:
        last = end - (len(scripts) if line == displaced else 0)
        right = span.content[indexes[last - len(suffix)]:indexes[last - 1] + 1] + right
        if suffix[0].isalnum():
            right = " " + right
    return ([span.model_copy(update={"content": left})] if left else []) + [
        EquationInlineSpan(type="equation_inline", content=formula)
    ] + ([span.model_copy(update={"content": right})] if right else [])


# A Word equation may be a plain title in the typed result. Restrict this
# repair to isolated mathematical italic Latin variables and simple powers.
# Other alphabets (e.g. bold vectors) must not be folded into plain letters.
VARIABLE = r"[𝐴-𝑧ℎ]"
FACTOR = VARIABLE + r"[⁰¹²³⁴⁵⁶⁷⁸⁹0-9!\ufffd]?"
ASSIGNMENT = re.compile(rf"(?:{FACTOR})+=(?:{FACTOR})+")


def assignment_text(block):
    if (block.type not in ("text", "paragraph_title", "doc_title") or block.anchor or
            not block.bbox or any(s.type != "text" or s.styles for s in block.content)):
        return None
    raw = "".join(s.content for s in block.content)
    if "=" not in raw or len(raw) > 128:
        return None
    text = "".join(raw.split())
    if len(text) <= 48 and ASSIGNMENT.fullmatch(text):
        return text
    return None


def native_power(text, chars):
    """Confirm the whole native line. A raised unmapped glyph is a hole, never a guessed digit."""
    from unicodedata import normalize

    line = sorted((c for c in chars if not c["char"].isspace()), key=lambda c: c["bbox"][0])
    if ("".join(c["char"] for c in line) != text or
            any(c["rotation"] or c["text_render_mode"] != 0 or len(c["char"]) != 1 or
                not c.get("tight_bbox") or not c.get("origin") or
                not all(map(isfinite, (*c["tight_bbox"], *c["origin"]))) for c in line)):
        return None
    baseline = line[text.index("=")]["origin"][1]
    height = max(c["tight_bbox"][3] - c["tight_bbox"][1] for c in line)
    if not 0 < height < 100:
        return None
    formula = ""
    for c in line:
        ch = c["char"]
        rise = (baseline - c["origin"][1]) / height
        if abs(rise) <= 0.12:
            if ch in "⁰¹²³⁴⁵⁶⁷⁸⁹":
                formula += "^{" + normalize("NFKC", ch) + "}"
            elif ch == "\ufffd":
                return None
            else:
                # A real factorial on the baseline is punctuation.
                formula += normalize("NFKC", ch)
        elif (0.3 <= rise <= 1 and c["tight_bbox"][3] < baseline - height * 0.2 and
              ch in "0123456789!\ufffd"):
            formula += "^{" + (ch if ch.isdigit() else "?") + "}"
        else:
            return None
    return formula


def read_power(image):
    """Use the same local MinerU formula recognizer as the main parse."""
    from io import BytesIO
    import numpy as np
    from PIL import Image
    from mineru.model.runtime.hybrid import AtomicModelName, AtomModelSingleton

    with Image.open(BytesIO(image)) as crop:
        pixels = np.asarray(crop.convert("RGB"))
        box = [0, 0, crop.width, crop.height]
    model = AtomModelSingleton().get_atom_model(AtomicModelName.MFR)
    result = model.predict([{"label": "display_formula", "bbox": box}], pixels)
    return re.sub(r"\s|\\[:,;]", "", result[0]["latex"]) if len(result) == 1 else ""


def checked_power(template, small, large):
    """Allow one missing digit only when two scales agree with every other native symbol."""
    if "?" not in template:
        return template
    if template.count("?") == 1 and small and small != large:
        try:
            first = read_power(small)
            if first in (template.replace("?", n) for n in "0123456789") and read_power(large) == first:
                return first
        except (ImportError, OSError, RuntimeError, ValueError, TypeError, LookupError):
            # The local recognition model is optional. Keep the visual source.
            pass
    return ""


def equation_crop(pdf, index, bounds, scale):
    """Rasterize only the owned region. Do not import source objects or annotations."""
    from io import BytesIO

    left, top, right, bottom = bounds
    # Render the bounded PDFium crop directly, without drawing annotations.
    with pdf._open_page(index) as page:
        width, height = page.get_size()
        crop = (left, height - bottom, width - right, top)
        with closing(page.render(scale=scale, crop=crop, draw_annots=False)) as bitmap:
            image = BytesIO()
            bitmap.to_pil().save(image, format="PNG")
            return image.getvalue()


def native_equation(pdf, page, block, geometry, bounds, recognize):
    from base64 import b64encode
    from docvortex.schema import EquationBlock

    text = assignment_text(block)
    if not text:
        return None
    x0, y0, x1, y1 = block.bbox
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1) or any(
            b is not block and b.bbox and b.bbox[0] < x1 and b.bbox[2] > x0 and
            b.bbox[1] < y1 and b.bbox[3] > y0 for b in page.blocks):
        return None
    left, top, right, bottom = bounds
    if not (0 < right - left <= 800 and 0 < bottom - top <= 100):
        return None
    chars = region_chars(geometry, bounds)
    template = native_power(text, chars)
    if not template or any(not (left <= c["tight_bbox"][0] < c["tight_bbox"][2] <= right and
                                top <= c["tight_bbox"][1] < c["tight_bbox"][3] <= bottom)
                           for c in chars if not c["char"].isspace()):
        return None
    # The transcript is for text views. Keep the glyphs independently so
    # surrounding text or an OCR mistake can never change the visible PDF.
    try:
        image = equation_crop(pdf, page.page_idx, bounds, 8)
    except (ValueError, ArithmeticError, RuntimeError, OSError):
        # Optional native crop: PDFium can reject a nonempty rectangle after
        # pixel rounding, or PNG encoding can fail. Keep the old render block.
        return None
    small = None
    if recognize and template.count("?") == 1:
        try:
            small = equation_crop(pdf, page.page_idx, bounds, 4)
        except (ValueError, ArithmeticError, RuntimeError, OSError):
            # Recognition is optional; don't discard the high-resolution crop.
            pass
    formula = checked_power(template, small, image)
    return EquationBlock(type="equation", bbox=block.bbox, index=block.index,
                         content=formula, image_base64="data:image/png;base64," + b64encode(image).decode("ascii"))


def preserve_saved_equations(document, source, plan, edited, warning_pages):
    """Repair only the renderer's view of an untouched title in a saved projection.

    The frozen source text and locators remain authoritative. Never reparse
    or use a recognition model in replay, even if one is installed.
    """
    # DocVortex prefers to typeset nonempty equation content. Only clear the
    # renderer's copy for exactly the native crops saved by this adapter.
    locations = plan.get("nativeFormulas", [])
    if not isinstance(locations, list):
        raise ValueError("Invalid native equation plan")
    visited = set()
    for pair in locations:
        if (not isinstance(pair, list) or len(pair) != 2 or any(type(i) is not int or i < 0 for i in pair)
                or pair[0] >= len(document.pages) or pair[1] >= len(document.pages[pair[0]].blocks)
                or tuple(pair) in visited or pair[0] in plan.get("ocr", [])):
            raise ValueError("Invalid native equation position")
        index, pos = pair
        visited.add((index, pos))
        block = document.pages[index].blocks[pos]
        if block.type != "equation" or not block.image_path or (index, pos) in edited:
            raise ValueError("Invalid native equation binding")
        if not block.content:
            warning_pages.setdefault("pdf_formula_fallback", set()).add(index)
        block.content = ""
    # Captures which used an upright scratch page need its original transform.
    skip = set(plan.get("ocr", [])) | set(dict(plan["rotations"]))
    candidates = []
    for page in document.pages:
        blocks = [(i, b) for i, b in enumerate(page.blocks)
                  if (page.page_idx, i) not in edited and assignment_text(b)]
        if blocks:
            warning_pages.setdefault("pdf_formula_fallback", set()).add(page.page_idx)
            if page.page_idx not in skip and len(blocks) <= 64:
                candidates.append((page, blocks))
    if not candidates:
        return
    from docvortex.document.pdf import PDFDocument

    with PDFDocument(source) as pdf:
        for page, blocks in candidates:
            index = page.page_idx
            if pdf.page_char_count(index) > 50_000:
                continue
            try:
                width, height = pdf.page_size(index)
                geometry = pdf.get_page_chars_with_geometry(index)
            except (ValueError, ArithmeticError, RuntimeError):
                continue
            for pos, block in blocks:
                x0, y0, x1, y1 = block.bbox
                bounds = (x0 * width, y0 * height, x1 * width, y1 * height)
                equation = native_equation(pdf, page, block, geometry, bounds, recognize=False)
                if equation is not None:
                    equation.content = ""
                    page.blocks[pos] = equation


def recover_scripts(path, result, report, recognize):
    from docvortex.document.pdf import PDFDocument
    from docvortex.schema import EquationBlock, TextBlock, TextSpan, TitleBlockBase

    changes = []
    ocr = set(report["ocr"])
    with PDFDocument(str(path)) as pdf:
        for page in result.pages:
            if page.page_idx in ocr:
                continue
            candidates = [b for b in page.blocks if isinstance(b, (TextBlock, TitleBlockBase)) and
                          any(isinstance(s, TextSpan) and "=" in s.content for s in b.content)]
            if not candidates or len(candidates) > 64 or pdf.page_char_count(page.page_idx) > 50_000:
                continue
            try:
                geometry = pdf.get_page_chars_with_geometry(page.page_idx)
                width, height = pdf.page_size(page.page_idx)
            except (ValueError, ArithmeticError, RuntimeError):
                # Geometry is an optional repair hint. Retain the typed result.
                continue
            recovered = set()
            for block in candidates:
                if not block.bbox or not any(b is block for b in page.blocks):
                    continue
                x0, y0, x1, y1 = block.bbox
                try:
                    bounds = (x0 * width, y0 * height, x1 * width, y1 * height)
                    equation = native_equation(pdf, page, block, geometry, bounds, recognize)
                    if equation is not None:
                        page.blocks[page.blocks.index(block)] = equation
                        recovered.add(id(equation))
                        continue
                    line = script_line(geometry, bounds)
                except (ValueError, ArithmeticError):
                    continue
                if not line:
                    continue
                prefix, formula, suffix, base, scripts = line
                if prefix or suffix:
                    for i, span in enumerate(block.content):
                        if isinstance(span, TextSpan) and "=" in span.content and (parts := scripted_body(span, line)):
                            block.content[i:i+1] = parts
                            changes.append(page.page_idx)
                            break
                    continue
                # A separate script sometimes becomes a tiny contained block.
                # Never consume a neighbour outside that exact formula region.
                enclosed = [b for b in page.blocks if b is not block and b.bbox and
                            x0 <= b.bbox[0] and b.bbox[2] <= x1 and y0 <= b.bbox[1] and b.bbox[3] <= y1]
                group = [block, *enclosed]
                if any(not isinstance(b, (TitleBlockBase, TextBlock)) or b.anchor or
                       any(not isinstance(s, TextSpan) for s in b.content) for b in group):
                    continue
                kept = "".join(s.content for s in block.content if not {"subscript", "superscript"}.intersection(s.styles))
                extra = "".join(s.content for b in group for s in b.content
                                if b is not block or {"subscript", "superscript"}.intersection(s.styles))
                if "".join(kept.split()) != base or Counter(extra) != Counter(scripts):
                    continue
                page.blocks[page.blocks.index(block)] = EquationBlock(
                    type="equation", bbox=block.bbox, index=block.index, content=formula)
                for other in enclosed:
                    page.blocks.remove(other)
                changes.append(page.page_idx)
            if recovered:
                report.setdefault("nativeFormulas", []).extend(
                    [page.page_idx, pos] for pos, block in enumerate(page.blocks) if id(block) in recovered)
    return sorted(set(changes))


def parse_pages(source, output, tier, mode, ocr_tier=None):
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    from mineru.parser import parse
    from mineru.parser.page_range import format_page_range

    with TemporaryDirectory(dir=output.parent, prefix="pages-") as scratch:
        repaired = None
        prepared = Path(scratch, "upright.pdf")
        try:
            count, rotations, scans, uncertain, deskewed, normalized = prepare(source, prepared, mode != "txt")
        except pdfium.PdfiumError as exc:
            if exc.err_code in (raw.FPDF_ERR_PASSWORD, raw.FPDF_ERR_SECURITY):
                raise PdfInputError("locked") from exc
            if exc.err_code != raw.FPDF_ERR_FORMAT:
                raise
            repaired = output / "repaired.pdf"
            recover_pdf(source, repaired)
            source = repaired
            count, rotations, scans, uncertain, deskewed, normalized = prepare(source, prepared, mode != "txt")
        path = prepared if rotations or deskewed or normalized else source
        report = {"rotations": [[i, angle] for i, angle in rotations.items()], "ocr": [],
                  "uncertain": uncertain, "repaired": repaired is not None, "normalized": normalized}
        if deskewed:
            report["deskewed"] = deskewed
        if mode == "ocr":
            scans = list(range(count))
        if scans:
            report["ocr"] = scans
            ocr_set = set(scans)
            text = [i for i in range(count) if i not in ocr_set]
            if text:
                results = [(indices, parse(path, tier=quality, ocr_mode=route,
                                            page_range=format_page_range(i + 1 for i in indices)))
                           for indices, route, quality in [(text, "txt", tier), (scans, "ocr", ocr_tier or tier)]]
                result, _ = merge_ranges(results, count)
            else:
                result = parse(path, tier=ocr_tier or tier, ocr_mode="ocr")
        else:
            result = parse(path, tier=tier, ocr_mode=mode)
            if result.middle_json.extensions.get("mineru", {}).get("parse_mode") == "ocr":
                report["ocr"] = list(range(count))
        if [p.page_idx for p in result.pages] != list(range(count)):
            raise ValueError("MinerU did not return the original page sequence")
        if mode == "auto":
            def parse_ocr(indices):
                return parse(path, tier=ocr_tier or tier, ocr_mode="ocr",
                             page_range=format_page_range(i + 1 for i in indices))

            result = recover_insets(result, report, parse_ocr)
        if tier == "flash" and mode != "ocr":
            from pdf_tagged import recover_tagged
            recover_tagged(path, result, report, Path(scratch, "physical.pdf"))
        report["scripts"] = recover_scripts(path, result, report, mode != "txt")
        return result, report
