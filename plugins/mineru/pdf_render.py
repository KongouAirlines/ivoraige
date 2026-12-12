# SPDX-License-Identifier: MIT
"""Optional local Han fonts and inert page decoration for DocVortex 0.6.21."""
import os
from contextlib import closing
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


def render_original(document, resolver, warnings):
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

    class LocalRenderer(OriginalPdfRenderer):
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
    return renderer.render()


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


def restore_line_art(rendered, source, document, rotations, warning_pages, ocr_pages):
    """Underlay inert artwork omitted by structured PDF rendering.

    The only page imported by pypdf comes from an in-memory ReportLab canvas.
    The original PDF never contributes active objects, actions or text layers.
    """
    from io import BytesIO
    import pypdfium2 as pdfium
    from docvortex.document.pdf.pdfium import pdfium_guard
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
                if abs(float(out.mediabox.width) - w) > 0.1 or abs(float(out.mediabox.height) - h) > 0.1:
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
            canvas = Canvas(layer, pagesize=(w, h), invariant=True)
            canvas.drawImage(ImageReader(image), 0, 0, w, h)
            canvas.showPage()
            canvas.save()
            out.merge_page(PdfReader(layer).pages[0], over=False)
            changed = True
    if not changed:
        return rendered
    result = BytesIO()
    writer.write(result)
    return result.getvalue()
