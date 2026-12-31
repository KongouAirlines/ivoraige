# SPDX-License-Identifier: MIT
"""Run with the optional MinerU runtime. This uses only locally generated pages."""
import base64
import hashlib
import json
import sys
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch

from PIL import Image, ImageChops
from docvortex.document.pdf import PDFDocument
from mineru.parser.base import ParseResult
from mineru.parser.writer import FileBasedDataWriter
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "mineru"))
import runner
from pdf_content import project, table_join
from pdf_pages import equation_crop, recover_scripts
from pdf_render import layout_warnings, restore_line_art


def sample():
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(520, 360), invariant=True)
    canvas.setFont("Helvetica-Bold", 21)
    canvas.drawString(40, 292, "Harbor water level")
    canvas.setFont("Helvetica", 16)
    canvas.drawString(40, 200, "East pier: 42 meters")
    canvas.drawString(40, 150, "West pier: 38 meters")
    canvas.showPage()
    canvas.drawString(10, 50, "One river")
    canvas.drawString(10, 50, "Two rivers")
    canvas.showPage()
    canvas.drawString(500, 320, "Too close to the edge")
    canvas.showPage()
    canvas.saveState()
    canvas.scale(0.4, 0.4)
    canvas.setFont("Helvetica", 12)
    canvas.drawString(50, 120, "Too small")
    canvas.restoreState()
    canvas.showPage()
    canvas.drawString(45, 160, "This is under the image")
    canvas.drawImage(ImageReader(Image.new("RGB", (180, 80), "blue")), 30, 140)
    canvas.showPage()
    canvas.save()
    return buffer.getvalue()


def native_pdf():
    """Draw P to the seventh power but give its raised digit a broken text map."""
    stream = BytesIO()
    canvas = Canvas(stream, pagesize=(200, 100), invariant=True)
    for x, y, size, text in [(10, 80, 14, "Title"), (60, 40, 14, "P"), (70, 47, 9, "7"),
                             (80, 40, 14, "=r"), (94, 47, 9, "3")]:
        canvas.setFont("Helvetica", size)
        canvas.drawString(x, y, text)
    canvas.save()
    writer = PdfWriter(clone_from=PdfReader(stream))
    cmap = DecodedStreamObject()
    pairs = [("P", "𝑃"), ("r", "𝑟"), ("7", "!")]
    rows = "\n".join(f"<{ord(a):02x}><{b.encode('utf-16be').hex()}>" for a, b in pairs)
    cmap.set_data(("begincmap\n1 begincodespacerange\n<00><ff>\nendcodespacerange\n3 beginbfchar\n"
                   + rows + "\nendbfchar\nendcmap").encode())
    writer.pages[0]["/Resources"]["/Font"]["/F1"][NameObject("/ToUnicode")] = writer._add_object(cmap)
    result = BytesIO()
    writer.write(result)
    return result.getvalue()


class PageChecks(TestCase):
    @classmethod
    def setUpClass(cls):
        runner.dispatch({"jsonrpc": "2.0", "method": "handshake", "params": {"protocolVersion": 1}})
        runner.configure({})
        cls.data = sample()

    def test_final_layout_warning_pages(self):
        found = {}
        layout_warnings(self.data, found)
        self.assertEqual(found, {"pdf_layout_text_overlap": {1}, "pdf_layout_outside_page": {2},
                                 "pdf_layout_small_text": {3}, "pdf_layout_image_text": {4}})

    def test_table_continuation_uses_body_boxes_not_caption_groups(self):
        def table(body, group, html, caption):
            return {"type": "table", "bbox": group, "continues_prev": True,
                    "content": [{"type": "table_caption", "bbox": caption, "content": []},
                                {"type": "table_body", "bbox": body, "content": html}]}

        first = table([0, .8, 1, 1], [0, .6, 1, 1],
                      '<table><tr><th>ID</th><th>Note</th></tr><tr><td>008</td><td>Start</td></tr>'
                      '<tr><td>009</td><td>Left</td></tr></table>', [0, .6, 1, .7])
        second = table([0, 0, 1, .2], [0, 0, 1, .4],
                       '<table><tr><th>ID</th><th>Note</th></tr><tr><td></td><td> right</td></tr>'
                       '<tr><td>010</td><td>End</td></tr></table>', [0, .3, 1, .4])
        second["cell_merge"] = [1, 1]
        self.assertEqual(table_join(first, second)["cells"], ["009", "Left right"])
        second["content"][1]["bbox"] = [0, .3, 1, .4]
        self.assertIsNone(table_join(first, second))

    def test_replay_artwork_scales_with_rounded_page_geometry(self):
        import pypdfium2 as pdfium

        source = BytesIO()
        canvas = Canvas(source, pagesize=(200.2756, 100.1102), invariant=True)
        canvas.setStrokeColorRGB(0, 0, 0)
        canvas.setLineWidth(2)
        canvas.line(20.02756, 10.01102, 20.02756, 90.09918)
        canvas.showPage()
        canvas.save()
        rendered = BytesIO()
        canvas = Canvas(rendered, pagesize=(200, 100), invariant=True)
        canvas.showPage()
        canvas.save()
        middle = SimpleNamespace(pages=[SimpleNamespace(page_idx=0, blocks=[])])
        result = restore_line_art(rendered.getvalue(), source.getvalue(), middle, {}, {}, set())
        size = PdfReader(BytesIO(result)).pages[0].mediabox
        self.assertEqual((float(size.width), float(size.height)), (200, 100))
        with pdfium.PdfDocument(result) as pdf:
            image = pdf[0].render(scale=2).to_pil().convert("L")
        # The source line is at 10% of its width; the output stays there.
        self.assertLess(image.getpixel((40, 100)), 100)
        self.assertGreater(image.getpixel((60, 100)), 240)
        wrong = BytesIO()
        canvas = Canvas(wrong, pagesize=(205, 100), invariant=True)
        canvas.showPage()
        canvas.save()
        with self.assertRaisesRegex(ValueError, "changed the page size"):
            restore_line_art(wrong.getvalue(), source.getvalue(), middle, {}, {}, set())

    def test_native_equation_pixels_survive_title_replacement_with_and_without_a_transcript(self):
        def title(i, box, text):
            return {"type": "paragraph_title", "index": i, "bbox": box, "level": 2,
                    "content": [{"type": "text", "content": text}]}

        def region(data):
            with PDFDocument(data) as pdf:
                crop = equation_crop(pdf, 0, (58, 42, 102, 65), 8)
                return Image.open(BytesIO(crop)).convert("L")

        source = native_pdf()
        original = region(source)
        self.assertLess(original.getextrema()[0], 100)
        heading = title(0, [.05, .06, .5, .25], "Title")
        math = title(1, [.29, .42, .51, .65], "𝑃! = 𝑟3")
        for recognize in [True, False]:
            with self.subTest(recognize=recognize), TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                path = root / "source.pdf"
                path.write_bytes(source)
                result = ParseResult.from_dict({
                    "schema": "docvortex.middle", "schema_version": "2.1", "is_full_document": True,
                    "metadata": {"file_suffix": "pdf", "producer": {"name": "mineru", "version": "4.5.8"}},
                    "extensions": {"mineru": {"tier": "flash", "parse_mode": "txt"}, "docvortex_layout": {
                        "version": 1, "pages": [{"page_idx": 0, "width_pt": 200, "height_pt": 100}]}},
                    "pages": [{"page_idx": 0, "blocks": [heading, math]}]})
                plan = {"ocr": [], "rotations": [], "repaired": False, "normalized": False}
                with patch("pdf_pages.read_power", return_value="P^{7}=r^{3}") as read:
                    recover_scripts(path, result, plan, recognize)
                    self.assertEqual(read.call_count, 2 if recognize else 0)
                self.assertEqual(plan["nativeFormulas"], [[0, 1]])
                result.save(FileBasedDataWriter(str(root)))
                middle = json.loads((root / "middle_json.json").read_bytes())
                equation = middle["pages"][0]["blocks"][1]
                self.assertEqual(equation["content"], "P^{7}=r^{3}" if recognize else "")
                projection = dict(project(middle), pagePlan=plan, figureLabels={})
                self.assertEqual(list(projection["items"]), ["0/0"])
                (root / "projection.json").write_text(json.dumps(projection), encoding="utf8")
                files = []
                for item in root.rglob("*"):
                    if item.is_file():
                        data = item.read_bytes()
                        files.append(dict(path=item.relative_to(root).as_posix(), size=len(data),
                                          sha256=hashlib.sha256(data).hexdigest()))
                output = root / "out.pdf"
                replacement = dict(pageIndex=0, blockIndex=0, index=0, bbox=heading["bbox"],
                                   sourceText="Title", text="Edited")
                with patch("pdf_pages.read_power") as read:
                    replay = runner.rebuild(dict(bundlePath=str(root), outputPath=str(output),
                                                 layout="original", files=files, replacements=[replacement],
                                                 rotations=[], projectionVersion=5))
                    read.assert_not_called()
                self.assertEqual(replay.get("warningPages", {}).get("pdf_formula_fallback"), None if recognize else [0])
                with PDFDocument(str(output)) as pdf:
                    self.assertEqual("".join(c["char"] for c in pdf.get_page_chars(0)), "Edited")
                self.assertIsNone(ImageChops.difference(original, region(output.read_bytes())).getbbox())

    def test_saved_projection_crop_failure_keeps_rendering_other_blocks(self):
        # Two native pages let an optional crop fail on one page and verify
        # that an independent candidate on the next page is still recovered.
        single = native_pdf()
        writer = PdfWriter()
        writer.append(PdfReader(BytesIO(single)))
        writer.append(PdfReader(BytesIO(single)))
        stream = BytesIO()
        writer.write(stream)
        source = stream.getvalue()
        heading = {"type": "paragraph_title", "index": 0, "bbox": [.05, .06, .5, .25],
                   "level": 2, "content": [{"type": "text", "content": "Title"}]}
        formula = {"type": "paragraph_title", "index": 1, "bbox": [.29, .42, .51, .65],
                   "level": 2, "content": [{"type": "text", "content": "𝑃! = 𝑟3"}]}
        with TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                (root / "source.pdf").write_bytes(source)
                result = ParseResult.from_dict({
                    "schema": "docvortex.middle", "schema_version": "2.1", "is_full_document": True,
                    "metadata": {"file_suffix": "pdf", "producer": {"name": "mineru", "version": "4.5.8"}},
                    "extensions": {"mineru": {"tier": "flash", "parse_mode": "txt"}, "docvortex_layout": {
                        "version": 1, "pages": [{"page_idx": i, "width_pt": 200, "height_pt": 100}
                                                for i in range(2)]}},
                    "pages": [{"page_idx": i, "blocks": [heading, formula]} for i in range(2)]})
                result.save(FileBasedDataWriter(str(root)))
                middle = json.loads((root / "middle_json.json").read_bytes())
                plan = {"ocr": [], "rotations": [], "repaired": False, "normalized": False}
                projection = dict(project(middle), pagePlan=plan, figureLabels={})
                (root / "projection.json").write_text(json.dumps(projection), encoding="utf8")
                frozen = {item.relative_to(root).as_posix(): item.read_bytes()
                          for item in root.rglob("*") if item.is_file()}
                files = [dict(path=name, size=len(data), sha256=hashlib.sha256(data).hexdigest())
                         for name, data in frozen.items()]
                output = root / "out.pdf"
                replacement = dict(pageIndex=0, blockIndex=0, index=0, bbox=heading["bbox"],
                                   sourceText="Title", text="Edited")

                def crop(pdf, page, bounds, scale):
                    if page == 0:
                        raise ValueError("simulated empty bitmap")
                    return equation_crop(pdf, page, bounds, scale)

                with patch("pdf_pages.equation_crop", side_effect=crop) as cropped, \
                        patch("pdf_pages.read_power") as read:
                    replay = runner.rebuild(dict(bundlePath=str(root), outputPath=str(output),
                                                 layout="original", files=files, replacements=[replacement],
                                                 rotations=[], projectionVersion=projection["version"]))
                    read.assert_not_called()
                self.assertEqual([call.args[1] for call in cropped.call_args_list], [0, 1])
                self.assertEqual(replay["warningPages"]["pdf_formula_fallback"], [0, 1])
                with PDFDocument(str(output)) as pdf, PDFDocument(source) as original:
                    self.assertIn("Edited", "".join(c["char"] for c in pdf.get_page_chars(0)))
                    region = (58, 42, 102, 65)
                    before = Image.open(BytesIO(equation_crop(original, 1, region, 8))).convert("L")
                    after = Image.open(BytesIO(equation_crop(pdf, 1, region, 8))).convert("L")
                    self.assertIsNone(ImageChops.difference(before, after).getbbox())
                self.assertEqual({name: (root / name).read_bytes() for name in frozen}, frozen)

    def test_original_and_crop(self):
        with TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "source.pdf"
            path.write_bytes(self.data)
            params = dict(path=str(path), page=1, sha256=hashlib.sha256(self.data).hexdigest())
            result = runner.inspect_page(params)
            self.assertNotIn("text", result)
            with Image.open(BytesIO(base64.b64decode(result["png"]))) as page:
                self.assertEqual(page.size, (result["width"], result["height"]))
                self.assertEqual(page.width, 1350)
            self.assertEqual(runner.inspect_page(dict(params, rotation=90))["height"], 1350)
            for wrong in ({"page": True}, {"page": 6}, {"region": [0, 0, 2, 1]}, {"region": [0, 0, 0, 0.2]},
                          {"region": [0.5, 0, 0.4, 1]}, {"sha256": "0" * 64}):
                with self.assertRaises(runner.SidecarError):
                    runner.inspect_page(dict(params, **wrong))
            text = runner.inspect_page(dict(params, region=[0.04, 0.36, 0.72, 0.50]))["text"]
            self.assertIn("42", text)
            self.assertNotIn("38", text)
            self.assertEqual(path.read_bytes(), self.data)


if __name__ == "__main__":
    main()
