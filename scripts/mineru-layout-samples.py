# SPDX-License-Identifier: MIT
"""Original samples for local MinerU layout/replay tests. No network required."""
from io import BytesIO
from pathlib import Path
from sys import argv

import numpy as np
import pypdfium2 as pdfium
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

INK = "#163344"
JADE = "#11746D"
PALE = "#E9F4F2"


def label(pdf, x, y, value, size=12, *, bold=False, align="left", color=INK):
    pdf.setFillColor(HexColor(color))
    pdf.setFont("Helvetica-Bold" if bold else "Helvetica", size)
    getattr(pdf, {"center": "drawCentredString", "left": "drawString"}[align])(x, y, value)


def raster(draw, size, noise=False):
    from PIL import Image
    data = BytesIO()
    canvas = Canvas(data, pagesize=size, invariant=True)
    draw(canvas)
    canvas.showPage()
    canvas.save()
    with pdfium.PdfDocument(data.getvalue()) as doc:
        page = doc[0]
        bitmap = page.render(scale=3)
        image = bitmap.to_pil().convert("RGB")
        if noise:
            pixels = np.asarray(image, dtype=np.int16)
            rng = np.random.default_rng(183)
            pixels = (pixels + rng.integers(-20, 9, size=pixels.shape, dtype=np.int16)).clip(0, 255)
            image = Image.fromarray(pixels.astype("uint8"))
        bitmap.close()
        page.close()
    return ImageReader(image)


def scanned(pdf):
    label(pdf, 36, 391, "Night shift observations", 22, bold=True)
    label(pdf, 36, 344, "Table 1. Observations from three stations", 13)
    rows = [["Station", "Nights", "Usable pairs", "Missed peaks", "Legible strips"],
            ["North Cut", "42", "38", "11", "38"], ["Reed Bank", "42", "38", "6", "36"],
            ["Either site", "42", "38", "13", "38"]]
    for i, row in enumerate(rows):
        for j, s in enumerate(row):
            label(pdf, (50, 219, 318, 435, 554)[j], 284 - 42 * i, s, bold=i == 0,
                  align="center" if j else "left")
    label(pdf, 36, 78, "Counts include only complete shifts.")


def merged(pdf):
    label(pdf, 36, 391, "Stations and locations", 22, bold=True)
    label(pdf, 36, 340, "Table 2. Survey stations by region", 13)
    pdf.setStrokeColor(HexColor(INK))
    for y in [310, 270, 230, 190, 150, 110]:
        pdf.line(170 if y == 190 else 36, y, 610, y)
    for x in [36, 170, 342, 480, 610]:
        pdf.line(x, 110, x, 270 if x == 480 else 310)
    for i, row in enumerate([["Region", "Station", "Readings", ""], ["Code", "Site", "High", "Low"],
                             ["Coast", "North Cut", "42", "38"], ["", "Reed Bank", "58", "24"],
                             ["Lake", "West Jetty", "51", "33"]]):
        for j, value in enumerate(row):
            if value:
                x = 476 if (i, j) == (0, 2) else [103, 256, 411, 545][j]
                label(pdf, x, 284 - 40 * i - (20 if (i, j) == (2, 0) else 0), value, bold=i < 2, align="center")
    label(pdf, 36, 52, "The first two locations share one region.")


def flow(pdf):
    pdf.setStrokeColor(HexColor(JADE))
    pdf.setLineWidth(2)
    for x, value in [(5, "Read gauge"), (210, "Check level"), (415, "Save record")]:
        pdf.setFillColor(HexColor(PALE))
        pdf.roundRect(x, 47, 140, 60, 8, stroke=1, fill=1)
        label(pdf, x + 70, 72, value, 15, bold=True, align="center")
    for x in [145, 350]:
        pdf.line(x, 77, x + 65, 77)
        for y in [70, 84]:
            pdf.line(x + 56, y, x + 65, 77)


def chart(pdf):
    pdf.setStrokeColor(HexColor(INK))
    pdf.line(26, 39, 538, 39)
    pdf.line(26, 39, 26, 168)
    for x, h, text in [(120, 102, "North Cut"), (280, 64, "Reed Bank"), (440, 86, "West Jetty")]:
        pdf.setFillColor(HexColor(JADE))
        pdf.rect(x - 48, 40, 96, h, fill=1, stroke=0)
        label(pdf, x, 12, text, 13, align="center")
        label(pdf, x, h + 47, str(h), align="center")


def figures(pdf):
    label(pdf, 36, 405, "Observer handbook", 21, bold=True)
    for draw, title, y, height in [(flow, "Figure 1. Inspection workflow", 258, 125),
                                    (chart, "Figure 2. Records by station", 42, 178)]:
        pdf.drawImage(raster(draw, (560, height)), 44, y, 560, height)
        label(pdf, 44, y - 17, title, 11, color=JADE)


def prose(pdf):
    label(pdf, 36, 397, "Reading the gauge", 22, bold=True)
    left = ["First, record the time and tide together.", "A complete row has a date and a depth.",
            "When the next reader checks the chart,", "the first measurement remains visible.",
            "Second, compare the two station cards.", "A yellow card indicates a delayed visit.",
            "If one date differs, keep both readings", "until another crew confirms the date."]
    right = ["Third, measure the depth of the inlet.", "The harbor master marks each depth.",
             "A second crew checks the final mark", "and signs a separate station record.",
             "Finally, if the lower marker disappears,", "leave a note for the night shift before",
             "returning the key. The following day,", "the incoming crew must verify that"]
    for x, lines in ((36, left), (342, right)):
        for i, line in enumerate(lines):
            label(pdf, x, 340 - i * 34 - (34 if i >= 4 else 0), line, 13)


def formula(pdf):
    label(pdf, 36, 408, "the mark was restored before recording the next observation.", 13)
    label(pdf, 36, 346, "Calibration", 20, bold=True)
    for y, pieces in [(280, [("For the first station, x", 0), ("12", -4), (" = y", 0), ("2", 6),
                            (" + z", 0), ("3", -4), (" is recorded at noon.", 0)]),
                      (210, [("Compare the H", 0), ("2", -4), ("O reading with CO", 0), ("2", -4),
                             (" in the control sample.", 0)]),
                      (144, [("The reference value is 5.0 m", 0), ("2", 6), (" for each section.", 0)])]:
        x = 36
        for part, dy in pieces:
            label(pdf, x, y + dy, part, 10 if dy else 15)
            x += pdf.stringWidth(part, "Helvetica", 10 if dy else 15)


def generate(path):
    size = (648, 454)
    pdf = Canvas(str(path), pagesize=size, invariant=True)
    pdf.setTitle("Harbor observations")
    pdf.drawImage(raster(scanned, size, True), 0, 0, *size)
    pdf.showPage()
    for draw in (merged, figures, prose, formula):
        draw(pdf)
        pdf.showPage()
    pdf.save()


def check(path):
    """Measure the finished PDF. Do not infer placement from the projection."""
    from pypdf import PdfReader

    pages = PdfReader(path).pages
    assert len(pages) == 5
    text = ["".join(page.extract_text().split()) for page in pages]
    assert "北汊42381138芦滩4238636任一站点42381338" in text[0]
    assert "海岸北汊4238芦滩5824湖区西堤5133" in text[1]
    assert "读取水尺核对水位保存记录" in text[2] and "北汊芦滩西堤" in text[2]
    assert text[3].index("第一步") < text[3].index("第二步") < text[3].index("第三步") < text[3].index("最后")
    assert text[3].endswith("必须确认") and text[4].startswith("标记已恢复")
    assert all(value in text[4] for value in ("x12=y2+z3", "H2O", "CO2", "5.0m2"))
    with pdfium.PdfDocument(path) as doc:
        for i in range(len(doc)):
            page = doc[i]
            width, height = page.get_size()
            assert (width, height) == (648, 454)
            tp = page.get_textpage()
            s = tp.get_text_range()
            boxes = [tp.get_charbox(j) for j in range(tp.count_chars())]
            assert len(s) == len(boxes)
            assert all(0 <= x <= r <= width and 0 <= y <= b <= height
                       for c, (x, y, r, b) in zip(s, boxes) if not c.isspace())
            if i == 0:
                start = s.index("芦滩")
                assert boxes[s.index("38", start)][0] - boxes[s.index("42", start)][0] > 50
            elif i == 1:
                a, b, c = [boxes[s.index(t)][1] for t in ("北汊", "海岸", "芦滩")]
                assert a > b + 10 and b > c + 10 and abs((a + c) / 2 - b) < 3
            elif i == 2:
                for labels in (("读取水尺", "核对水位", "保存记录"), ("北汊", "芦滩", "西堤")):
                    a, b, c = [boxes[s.index(t)] for t in labels]
                    assert a[2] + 100 < b[0] < c[0] - 100 and max(a[1], b[1], c[1]) - min(a[1], b[1], c[1]) < 3
            elif i == 4:
                for term, direction in (("x12", -1), ("y2", 1), ("z3", -1), ("H2", -1), ("m2", 1)):
                    j = s.index(term)
                    assert (boxes[j + 1][1] - boxes[j][1]) * direction > 2
            tp.close()
            page.close()


if __name__ == "__main__":
    if argv[1] == "--check":
        check(Path(argv[2]))
    else:
        generate(Path(argv[1]))
