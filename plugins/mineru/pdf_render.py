# SPDX-License-Identifier: MIT
"""Local typography, table spacing and inert page decoration for DocVortex."""
import os
from contextlib import closing
from dataclasses import replace
from math import isclose, isfinite
from pathlib import Path


def wrap_prose(measure, widths, em):
    """Use the pinned CJK breaker to keep punctuation and numbers together."""
    def rows(result):
        if result.kind == 0:
            return [("".join(words), slack) for slack, words in result.lines]
        # A formula occupies space even though its callback has no text.
        return [("".join(w.text or "\ufffc" for w in line.words), line.extraSpace) for line in result.lines]

    def boundaries(lines):
        issues = set()
        for i, ((left, _), (right, _)) in enumerate(zip(lines, lines[1:])):
            a, b = left.rstrip(), right.lstrip()
            if a and b and (a[-1] in "（【《「『“‘" or b[0] in "，。！？、：；）】》」』”’" or
                            b[0].isdigit() and (a[-1] in "+−" or a[-1].isdigit())):
                issues.add(i)
        return issues

    def objects(result):
        return [(i, id(word.cbDefn)) for i, line in enumerate(result.lines)
                for word in getattr(line, "words", ()) if hasattr(word, "cbDefn")]

    original = measure(widths)
    if not isinstance(widths, (tuple, list)) or not widths or not 2 <= len(original.lines) <= 128:
        return original
    lines = rows(original)
    issues = boundaries(lines)
    if not issues:
        return original
    text = "".join(s for s, _ in lines)
    callbacks = objects(original)
    available = list(widths) + [widths[-1]] * (len(lines) - len(widths))
    limits = available.copy()
    # Move the last character of the preceding line down. A new break can
    # displace another mark. Cap work and keep the first layout if too tight.
    for _ in range(8):
        for i in issues:
            limits[i] -= max(0, lines[i][1]) + em * 0.25
            if limits[i] < 4 * em:
                return original
        candidate = measure(limits.copy())
        new = rows(candidate)
        if (len(new) != len(lines) or "".join(s for s, _ in new) != text or
                objects(candidate) != callbacks):
            return original
        issues = boundaries(new)
        # The breaker may hang CJK stops outside the requested width.
        issues.update(i for i, (_, slack) in enumerate(new) if limits[i] - slack > available[i] + 0.01)
        if not issues:
            return candidate
        lines = new
    return original


def header_spans(table, verified=None):
    """Older captures support headings only. New grids must match every span."""
    declared = getattr(table, "repeatRows", 0)
    occupied = set()
    spans = []
    for command, start, end in table._spanCmds:
        x0, y0 = start
        x1, y1 = end
        if (command != "SPAN" or not all(type(n) is int for n in (*start, *end)) or
                not 0 <= x0 <= x1 < table._ncols or not 0 <= y0 <= y1 < table._nrows or
                start == end or (verified is None and (y1 >= table._nrows - 1 or declared and y1 >= declared))):
            return None
        slots = {(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)}
        if slots & occupied:
            return None
        occupied.update(slots)
        spans.append((start, end))
    if verified is not None:
        actual = sorted([y, x, ey - y + 1, ex - x + 1] for (x, y), (ex, ey) in spans)
        return spans if actual == sorted(verified) else None
    # MinerU often emits td instead of th. Lower groups must then sit
    # beneath a wider parent heading, not an unrelated vertical body span.
    for (x0, y0), (x1, _) in spans:
        if y0 and not declared and not any(px <= x0 <= x1 <= qx and qx - px > x1 - x0 and qy == y0 - 1
                                           for (px, _), (qx, qy) in spans):
            return None
    return spans


def rule_fractions(profile, count):
    """Use unambiguous internal rules solely as hints for an existing grid."""
    width = len(profile)
    runs = []
    margin = max(2, width // 80)
    for x in range(margin, width - margin):
        if profile[x] < 153:
            continue
        if runs and x == runs[-1][1] + 1:
            runs[-1][1] = x
        else:
            runs.append([x, x])
    if len(runs) != count - 1 or any(b - a > margin for a, b in runs):
        return None
    bounds = [0, *((a + b + 1) / 2 for a, b in runs), width]
    return [(b - a) / width for a, b in zip(bounds, bounds[1:])]


def grid_fractions(image, columns, rows):
    if not image:
        return None, None
    from io import BytesIO
    from PIL import Image

    try:
        with Image.open(BytesIO(image), formats=("JPEG", "PNG")) as crop:
            if (crop.width * crop.height > 12_000_000 or crop.width < 16 * columns or
                    crop.height < 64 or max(crop.size) > 8192):
                return None, None
            ink = crop.convert("L").point(lambda p: 255 if p < 160 else 0)
            bands = ink.resize((ink.width, 2), Image.Resampling.BOX).tobytes()
            # A grouped heading interrupts a vertical rule in the upper half.
            # Require at least 60% coverage overall and in the lower half.
            vertical = [min(b, (a + b) // 2) for a, b in zip(bands, bands[ink.width:])]
            horizontal = ink.resize((1, ink.height), Image.Resampling.BOX).tobytes()
            return rule_fractions(vertical, columns), rule_fractions(horizontal, rows)
    except (ValueError, OSError, Image.DecompressionBombError):
        return None, None


def space_columns(table, columns, width, spare, fractions):
    # DocVortex distributes spare width evenly. Recover its per-column
    # preferred widths before adjusting a fresh, unwrapped table in place.
    slack = spare / columns
    if fractions:
        plan = table.column_plan
        widths = [width * fraction for fraction in fractions]
        available = min(w - (original - slack) for w, original in zip(widths, plan.widths))
        if available >= 0 and plan.widths is table._argW:
            plan.widths[:] = widths
            slack = available
    if slack >= 10:
        table.setStyle([(side, (0, 0), (-1, -1), 6) for side in ("LEFTPADDING", "RIGHTPADDING")])


def span_fits(table, start, end):
    _, _, width, height = table._spanRects[start]
    return (isclose(width, sum(table._colWidths[start[0]:end[0] + 1]), abs_tol=.001) and
            isclose(height, sum(table._rowHeights[start[1]:end[1] + 1]), abs_tol=.001))


def fit_table_rows(item, peers, image=None, verified=None):
    """Try a more readable grid inside the source box. Keep the validated fit on failure."""
    fit = item.fit
    if (len(fit.measurements) != 1 or fit.scale != 1 or not item.draw_rect or
            not 0 < fit.height < 0.8 * item.height):
        return item
    flow, width, _, gap = fit.measurements[0]
    if (gap or not getattr(flow, "tables", None) or len(flow.tables) != 1 or
            flow.failure or flow.fallback_flow or flow.angle or flow.scale != 1):
        return item
    left, top, right, bottom = item.original_rect
    if (not all(map(isfinite, (*item.original_rect, *item.draw_rect, width))) or
            any(abs(a - b) > 0.001 for a, b in zip(item.draw_rect[:3], (left, top, right))) or
            abs(width - (right - left)) > 0.001):
        return item
    # DocVortex may have moved a title, a formula or a second table into this area.
    for peer in peers:
        if peer is item:
            continue
        x0, y0, x1, y1 = peer.draw_rect or peer.original_rect
        if x0 < right and x1 > left and y0 < bottom and y1 > top:
            return item

    def padding(table, value):
        table.setStyle([(side, (0, 0), (-1, -1), value) for side in ("TOPPADDING", "BOTTOMPADDING")])

    try:
        base = flow.tables[0]
        spans = header_spans(base, verified)
        if spans is None or base._nrows < 2 or base._ncols < 2:
            return item
        fractions, heights = grid_fractions(image, base._ncols, base._nrows) if spans else (None, None)
        # Rebuild from the engine's own parsed grid. Its preferred width accounts
        # for actual glyphs. Do not enlarge text by introducing new line breaks.
        for size in (10.5, flow.font_size):
            table, = flow.build(width, size)
            spare = width - table.column_plan.preferred
            if not isfinite(spare) or spare < 0:
                continue
            space_columns(table, base._ncols, width, spare, fractions)
            padding(table, 0)
            natural_width, ink = table.wrap(width, 1e9)
            if not (isfinite(natural_width + ink) and 0 < natural_width <= width + 0.001 and ink > 0):
                continue
            # Leave room for the outer stroke and bound growth on oversized OCR boxes.
            pad = min(size * (1.5 if spans else 1), (item.height - 1 - ink) / (2 * base._nrows))
            if pad < 1:
                continue
            pads = [(p * (item.height - 1) - h) / 2 for p, h in zip(heights, table._rowHeights)] if heights else []
            if spans:
                # ReportLab caches every cell rectangle on the first wrap
                # of a spanned table. Measuring again with changed padding
                # would move only the rules. Draw a fresh table instead.
                table, = flow.build(width, size)
                if (table._nrows != base._nrows or table._ncols != base._ncols or
                        table._spanCmds != base._spanCmds):
                    continue
                space_columns(table, base._ncols, width, spare, fractions)
                for (x, y), (end_x, _) in spans:
                    if x < end_x:
                        from reportlab.lib.enums import TA_CENTER
                        for paragraph in table._cellvalues[y][x]:
                            style = paragraph.style
                            paragraph.style = style.clone(style.name + " Group", alignment=TA_CENTER)
                table.setStyle([("VALIGN", start, end, "MIDDLE") for start, end in spans])
            if pads and all(1 <= value <= 1.5 * size for value in pads):
                table.setStyle([(side, (0, i), (-1, i), value) for i, value in enumerate(pads)
                                for side in ("TOPPADDING", "BOTTOMPADDING")])
            else:
                padding(table, pad)
            w, h = table.wrap(width, 1e9)
            if not (isfinite(w + h) and 0 < w <= width + 0.001 and fit.height < h <= item.height):
                continue
            if any(not span_fits(table, start, end) for start, end in spans):
                continue
            trial = flow.fork()
            trial.tables, trial.heights = [table], [h]
            trial.width, trial.height, trial.font_size = width, h, size
            trial.validate(trial)  # Draw on the engine's scratch canvas first.
            return replace(item, fit=replace(fit, height=h, measurements=[(trial, width, h, 0)]),
                           flowables=[trial], draw_rect=(left, top, right, top + h))
    except Exception:
        # Optional typography must never replace a successful fit with an image
        # or abort export when the pinned renderer cannot measure a larger font.
        return item
    return item


FIGURE_LABEL_SOURCE = "pdf_figure_label_source"


def draw_figure_labels(renderer, canvas, item, labels, drawn, warning_pages):
    """Overlay only approved label boxes on the actual fitted, unrotated image."""
    from docvortex.schema import TextSpan
    from reportlab.lib.enums import TA_CENTER
    from statistics import median

    def retain_source():
        warning_pages.setdefault(FIGURE_LABEL_SOURCE, set()).add(item.page_idx)

    if len(item.fit.measurements) != 1:
        retain_source()
        return
    image, width, height, gap = item.fit.measurements[0]
    bounds = item.draw_rect or item.original_rect
    k = item.fit.scale
    if (getattr(image, "angle", None) != 0 or not bounds or
            not all(map(isfinite, (*bounds, width, height, gap, k, item.page_height))) or
            min(width, height, k) <= 0):
        retain_source()
        return
    left, top, right, bottom = bounds
    image_top = top + gap * k
    if (min(left, image_top) < -0.01 or image_top < top - 0.01 or
            left + width * k > right + 0.01 or
            image_top + height * k > min(bottom, item.page_height) + 0.01):
        retain_source()
        return
    top_y = item.page_height - image_top
    typical = median((entry["box"][3] - entry["box"][1]) * height * k for entry in labels)
    for label in labels:
        x, y, r, b = label["box"]
        w, h = (r - x) * width * k, (b - y) * height * k
        x0, y0 = left + x * width * k, top_y - b * height * k
        size = min(16.0, h * 0.85, typical * 0.77)
        style = renderer.styles.body.clone("figure-label", fontSize=size, leading=size * 1.15,
                                           alignment=TA_CENTER, firstLineIndent=0, spaceBefore=0, spaceAfter=0)
        paragraph = renderer._paragraph([TextSpan(type="text", content=label["text"])],
                                        style, item.page_idx, item.block, max_width=w)
        fit = renderer._fit_block(canvas, [paragraph], w, h)
        # Do not paint over the source until the complete replacement fits.
        if (not all(map(isfinite, (fit.scale, fit.height))) or not 0 < fit.scale <= 1 or
                not 0 < fit.height <= h + 0.01):
            retain_source()
            continue
        canvas.saveState()
        try:
            canvas.translate(x0, y0)
            canvas.setFillColorRGB(*(v / 255 for v in label["fill"]))
            canvas.rect(0, 0, w, h, stroke=0, fill=1)
            mask = canvas.beginPath()
            mask.rect(0, 0, w, h)
            canvas.clipPath(mask, stroke=0, fill=0)
            canvas.translate(0, (h - fit.height) / 2)
            canvas.scale(fit.scale, fit.scale)
            paragraph.drawOn(canvas, 0, 0)
        finally:
            canvas.restoreState()
        drawn.setdefault(item.page_idx, []).append((x0, y0, x0 + w, y0 + h))


def render_original(document, resolver, warnings, translated_grids, translated_labels=None, drawn_labels=None,
                    warning_pages=None):
    """Use the pinned engine's own paragraph, fitting, table and formula layout."""
    from docvortex.document.pdf.layout import read_layout_geometry
    from docvortex.render._internal.pdf.original import OriginalPdfRenderer
    from docvortex.render._internal.pdf.paragraph import CJKParagraph, PlainCJKParagraph
    from docvortex.render._internal.pdf.styles import HAN_FONT
    from docvortex.schema import TitleBlockBase
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont, TTFError

    if document.metadata.file_suffix != "pdf":
        raise ValueError("MinerU original layout requires a PDF source")

    def load_font(key, name):
        path = os.environ.get(key)
        if not path:
            return None
        try:
            if not Path(path).is_absolute() or not Path(path).is_file():
                raise ValueError("Invalid local font path")
            font = TTFont(name, path)
            if not all(ord(c) in font.face.charWidths for c in "中文字体，。"):
                raise ValueError("Font lacks basic Han glyphs")
            return font
        except (OSError, TTFError, ValueError, KeyError):
            warnings.add("pdf_font_fallback")
            return None

    class BodyParagraph(PlainCJKParagraph):
        def breakLinesCJK(self, maxWidths):
            return wrap_prose(super().breakLinesCJK, maxWidths, self.style.fontSize)

    # Only independent bodies of validated, translated grids are eligible. Keep
    # untouched tables, source images and groups lacking a child box as fitted.
    bodies = {id(child): translated_grids[page.page_idx, pos]
              for page in document.pages for pos, block in enumerate(page.blocks)
              if (page.page_idx, pos) in translated_grids and block.type == "table"
              for child in block.content if child.type == "table_body"}
    peers = {page: [] for page, _ in translated_grids}
    translated_labels = translated_labels or {}
    if warning_pages is None:
        warning_pages = {}
    if drawn_labels is None:
        drawn_labels = {}
    figures = {id(document.pages[p].blocks[n].content[j]): (p, labels)
               for (p, n, j), labels in translated_labels.items()}

    class LocalRenderer(OriginalPdfRenderer):
        def _prepare_block(self, block, page_idx, *args, **kwargs):
            prepared = super()._prepare_block(block, page_idx, *args, **kwargs)
            if page_idx in peers and len(prepared) == 1 and prepared[0].block is block:
                peers[page_idx].append(prepared[0])
            return prepared

        def _draw_fitted(self, canvas, item):
            if id(item.block) in bodies:
                image, spans = bodies[id(item.block)]
                item = fit_table_rows(item, peers[item.page_idx], image, spans)
            super()._draw_fitted(canvas, item)
            if id(item.block) in figures:
                _, labels = figures.pop(id(item.block))
                draw_figure_labels(self, canvas, item, labels, drawn_labels, warning_pages)

        def _paragraph(self, spans, style, page_idx, block, **kwargs):
            paragraph = super()._paragraph(spans, style, page_idx, block, **kwargs)
            # Keep DocVortex's CJK wrapping and formula measurements. Substitute
            # only complete Han fragments for which the local font has coverage.
            emphasized = {s.content for s in spans if s.type == "text" and "bold" in s.styles}
            for frag in paragraph.frags:
                if getattr(frag, "fontName", None) != HAN_FONT or not getattr(frag, "text", ""):
                    continue
                strong = isinstance(block, TitleBlockBase) or frag.text in emphasized
                font = bold if strong and bold else regular
                if font and all(ord(c) in font.face.charWidths for c in frag.text):
                    frag.fontName = font.fontName
                elif font:
                    warnings.add("pdf_font_fallback")
            if (type(paragraph) in (PlainCJKParagraph, CJKParagraph) and block.type == "text" and
                    not kwargs.get("anchor") and not kwargs.get("preserve_newlines") and not paragraph.bulletText
                    and not any(getattr(f, "link", None) or hasattr(f, "lineBreak") for f in paragraph.frags)):
                return BodyParagraph("", paragraph.style, frags=paragraph.frags)
            return paragraph

    regular = load_font("IVORAIGE_MINERU_HAN_FONT", "IvoraigeHan")
    bold = load_font("IVORAIGE_MINERU_HAN_BOLD_FONT", "IvoraigeHanBold")
    renderer = LocalRenderer(document, asset_resolver=resolver, document_title=None,
                             page_sizes=read_layout_geometry(document))
    if bold:
        pdfmetrics.registerFont(bold)
    if regular:
        pdfmetrics.registerFont(regular)
        renderer.styles.body.fontSize = 11.5
        renderer.styles.body.leading = 17.5
    payload = renderer.render()
    if figures:
        warning_pages.setdefault(FIGURE_LABEL_SOURCE, set()).update(page for page, _ in figures.values())
    return payload


def line_art(page, blocks, dimensions, native):
    """Keep unclaimed artwork, excluding annotations and original type."""
    import pypdfium2.raw as raw
    from PIL import ImageChops, Image, ImageDraw

    # If parsing found no blocks, retain the page's visible contents in
    # place. This also covers stamps on pages classified as blank.
    has_art = not blocks
    # Illustrations in native PDFs can interleave gradient fills, raster
    # fragments and paths. Keep the layers together. On OCR pages, a raster
    # can contain the old text itself and must never underlay the translation.
    for obj in page.get_objects(max_depth=15 if native else 1) if blocks else ():
        if obj.type == raw.FPDF_PAGEOBJ_PATH or (native and obj.type in {
                raw.FPDF_PAGEOBJ_IMAGE, raw.FPDF_PAGEOBJ_SHADING}):
            has_art = True
        elif native and obj.type == raw.FPDF_PAGEOBJ_FORM and obj.level < 14:
            continue  # Filter its children in the same traversal.
        elif not raw.FPDFPageObj_SetIsActive(obj, False):
            raise ValueError("Cannot isolate source line art")
    if not has_art:
        return None
    scale = min(2, 2048 / max(dimensions))
    with closing(page.render(scale=scale, draw_annots=False)) as bitmap:
        image = bitmap.to_pil().convert("RGB")
    width, height = image.size
    mask = ImageDraw.Draw(image)
    for block in blocks:
        # DocVortex already draws these regions. Mask the full block, including
        # cells and formula strokes, so no earlier value shows below a revision.
        if block.bbox is None:
            raise ValueError("Cannot mask a block without coordinates")
        x0, y0, x1, y1 = block.bbox
        rect = (max(0, int(x0 * width) - 2), max(0, int(y0 * height) - 2),
                min(width, int(x1 * width) + 2), min(height, int(y1 * height) + 2))
        # A shaded callout can cross several text boxes. Restore only a single
        # dominant, light background colour, never ink from a prior value.
        fill = "white"
        colors = image.crop(rect).getcolors(128)
        if colors:
            area, color = max(colors)
            if area > 0.8 * (rect[2] - rect[0]) * (rect[3] - rect[1]) and min(color) >= 196:
                fill = color
        mask.rectangle(rect, fill=fill)
    if ImageChops.difference(image, Image.new("RGB", image.size, "white")).getbbox():
        return image
    return None


def layout_warnings(data, warning_pages, drawn_labels=None):
    """Inspect the actual output. Findings are page-level review aids, never edits."""
    from math import hypot
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    from docvortex.document.pdf.pdfium import pdfium_guard

    def flag(code):
        warning_pages.setdefault(code, set()).add(idx)

    with pdfium_guard(), closing(pdfium.PdfDocument(data)) as pdf:
        for idx in range(len(pdf)):
            with closing(pdf[idx]) as page:
                left, bottom, right, top = page.get_bbox()
                area = (right - left) * (top - bottom)
                rectangles = []
                for i, obj in enumerate(page.get_objects(filter=[raw.FPDF_PAGEOBJ_TEXT, raw.FPDF_PAGEOBJ_IMAGE])):
                    if i >= 25000:
                        flag("pdf_inspection_partial")
                        break
                    if obj.level:  # Form coordinates are local.
                        flag("pdf_inspection_partial")
                        continue
                    x, y, r, t = obj.get_bounds()
                    w, h = r - x, t - y
                    if w < 0.5 or h < 0.5:
                        continue
                    picture = obj.type == raw.FPDF_PAGEOBJ_IMAGE
                    if picture and w * h >= 0.88 * area:  # inert page underlay
                        continue
                    if not picture:
                        matrix = obj.get_matrix()
                        if obj.get_font_size() * hypot(matrix.c, matrix.d) < 5.99:
                            flag("pdf_layout_small_text")
                        if x < left - 1 or y < bottom - 1 or r > right + 1 or t > top + 1:
                            flag("pdf_layout_outside_page")
                    label = not picture and any(x >= x0 - 1 and y >= y0 - 1 and r <= x1 + 1 and t <= y1 + 1
                                                for x0, y0, x1, y1 in (drawn_labels or {}).get(idx, []))
                    rectangles.append((y, t, x, r, picture, w * h, label))
                active = []
                for box in sorted(rectangles):
                    y, t, x, r, picture, size, label = box
                    active = [a for a in active if a[1] > y + 1]
                    if len(active) > 512:
                        flag("pdf_inspection_partial")
                        break
                    for _, other_top, other_x, other_r, other_picture, other_area, other_label in active:
                        if (picture and (other_picture or other_label)) or (other_picture and label):
                            continue
                        width = min(r, other_r) - max(x, other_x)
                        if width < 1.5:
                            continue
                        overlap = width * (min(t, other_top) - y)
                        if overlap > min(size, other_area) * 0.42:
                            flag("pdf_layout_image_text" if picture or other_picture else "pdf_layout_text_overlap")
                    active.append(box)


def restore_line_art(rendered, source, document, rotations, warning_pages, ocr_pages):
    """Underlay inert artwork omitted by structured PDF rendering.

    The only page imported by pypdf comes from an in-memory ReportLab canvas.
    The original PDF never contributes active objects, actions or text layers.
    """
    from io import BytesIO
    import pypdfium2 as pdfium
    from docvortex.document.pdf.pdfium import pdfium_guard
    from docvortex.foundation._pdf_layout import round_layout_dimension
    from pypdf import PdfReader, PdfWriter
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen.canvas import Canvas

    writer = PdfWriter(clone_from=PdfReader(BytesIO(rendered)))
    changed = False
    with pdfium_guard(), closing(pdfium.PdfDocument(source)) as original:
        if len(writer.pages) != len(original) or len(document.pages) != len(original):
            raise ValueError("MinerU PDF replay changed the page count")
        for idx, (page_info, out) in enumerate(zip(document.pages, writer.pages)):
            if page_info.page_idx != idx:
                raise ValueError("MinerU PDF replay changed the page sequence")
            with closing(original[idx]) as page:
                if idx in rotations:
                    page.set_rotation(rotations[idx])
                w, h = page.get_size()
                output_w, output_h = float(out.mediabox.width), float(out.mediabox.height)
                # DocVortex draws normalized blocks on integer-point pages.
                # Scale the original artwork by the same axes, so fractional
                # source MediaBoxes still align with translated blocks.
                if (abs(output_w - (round_layout_dimension(w) or 0)) > 0.1 or
                        abs(output_h - (round_layout_dimension(h) or 0)) > 0.1):
                    raise ValueError("MinerU PDF replay changed the page size")
                try:
                    image = line_art(page, page_info.blocks, (w, h), idx not in ocr_pages)
                except (ValueError, OSError, pdfium.PdfiumError, AttributeError):
                    # Isolation is optional. Never fall back to copying all
                    # unfiltered page objects when the drawing pass fails.
                    warning_pages.setdefault("pdf_drawing_layer_incomplete", set()).add(idx)
                    continue
                if image is not None and not page_info.blocks:
                    warning_pages.setdefault("pdf_unrecognized_page_image", set()).add(idx)
            if image is None:
                continue
            layer = BytesIO()
            canvas = Canvas(layer, pagesize=(output_w, output_h), invariant=True)
            canvas.drawImage(ImageReader(image), 0, 0, output_w, output_h)
            canvas.showPage()
            canvas.save()
            out.merge_page(PdfReader(layer).pages[0], over=False)
            changed = True
    if not changed:
        return rendered
    result = BytesIO()
    writer.write(result)
    return result.getvalue()
