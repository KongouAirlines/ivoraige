# SPDX-License-Identifier: MIT
"""Run with the optional MinerU runtime. This uses only locally generated pages."""
import base64
import hashlib
import sys
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main

from PIL import Image
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "mineru"))
import runner
from pdf_render import layout_warnings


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
