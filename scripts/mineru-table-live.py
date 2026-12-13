# SPDX-License-Identifier: MIT
"""Original two-page table fixture and independent checks for mineru-complex-live.mjs."""
import json
import sys
from pathlib import Path

from pypdfium2 import PdfDocument
from reportlab.lib.colors import HexColor
from reportlab.pdfgen.canvas import Canvas


def generate(path):
    pdf = Canvas(str(path), pagesize=(595, 842), invariant=1)
    pdf.setTitle("Tidal stations | field notes")

    def text(x, y, value, size=11, bold=False, color="#213344"):
        pdf.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        pdf.setFillColor(HexColor(color))
        pdf.drawString(x, y, value)

    def rule(x, y, x1, y1, color="#8dabb6", width=0.45):
        pdf.setLineWidth(width)
        pdf.setStrokeColor(HexColor(color))
        pdf.line(x, y, x1, y1)

    for page in range(2):
        suffix = " (continued)" if page else ""
        text(43, 800, "OBSERVATION LOG   /   WINTER SURVEY", 9, True, "#126f69")
        text(509, 800, f"0{page + 1} / 02", 9, False, "#126f69")
        rule(43, 789, 552, 789, "#126f69", 1.1)
        text(43, 748, "Water levels at the winter moorings" + suffix, 19, True)
        text(43, 715, "At each site, observers checked the water level against a fixed mark on the pier.", 11.5)
        text(43, 697, "They wrote down the reading before moving the gauge. Each record has a three-digit code.", 11.5)
        text(43, 656, "Table 1. Readings at the two stations" + suffix, 12, True)
        columns = [43, 186, 261, 352, 451, 552]
        data = [["Date", "Code", "Station", "Level", "Status"]]
        for k in range(7 * page, 7 * page + 7):
            data.append([f"{6 + k} February 2026", f"{7 + k:03d}", "North Cut" if k % 2 else "East Pier",
                         f"{1.46 + k * 0.013:.3f} m", "Pending" if k % 3 else "Checked"])
        for row, cells in enumerate(data):
            y = 635 - row * 32
            if row % 2 == 0:
                pdf.setFillColor(HexColor("#f3f7f8" if row else "#d9eae7"))
                pdf.rect(43, y - 32, 509, 32, fill=1, stroke=0)
            for x, cell in zip(columns, cells):
                text(x + 7, y - 20, cell, 10.5, row == 0)
        for x in columns:
            rule(x, 635, x, 379)
        for y in range(635, 378, -32):
            rule(43, y, 552, y)

        for x, title, lines in [
            (43, "Field checks", ["Only the first reading of the day enters the log.",
                                  "A second observer reviews it before sunset.",
                                  "During a storm, the first observer can delay",
                                  "the reading until the pier opens again."]),
            (311, "Daily summary", ["Both teams use the same reference height.",
                                    "The three decimal places in the log represent",
                                    "the original scale. Staff keep leading zeros",
                                    "when they copy the station codes."]),
        ]:
            text(x, 334, title, 13, True)
            for i, line in enumerate(lines):
                text(x, 309 - 16 * i, line, 10.5)
            for i, line in enumerate(["The log is stored at the station overnight.",
                                      "The operator checks each page in the morning.",
                                      "Records are grouped by date and location.",
                                      "Codes remain fixed for the entire season."]):
                text(x, 220 - 16 * i, line, 10.5)
        rule(43, 101, 552, 101)
        text(43, 79, "Source: field notebook. Units are metres. Unchecked readings remain provisional.", 9)
        pdf.showPage()
    pdf.save()


def position(page, label):
    search = page.search(label)
    result = search.get_next()
    assert result and search.get_next() is None, label
    x, y0, _, y1 = page.get_charbox(result[0])
    return x, (y0 + y1) / 2, y1 - y0


def verify(original, translated, markdown, records):
    md = markdown.read_text(encoding="utf-8")
    units = json.loads(records.read_text(encoding="utf-8"))["units"]
    tables = [u for u in units if u["locator"].get("grid")]
    assert [u["locator"]["pageIndex"] for u in tables] == [0, 1]
    measurements = []
    with PdfDocument(original) as source, PdfDocument(translated) as result:
        assert len(source) == len(result) == 2
        for page, unit in enumerate(tables):
            src, dst = source[page].get_textpage(), result[page].get_textpage()
            lines = dst.get_text_bounded().splitlines()
            grid = unit["text"].splitlines()
            assert len(grid) == 9 and md.count(unit["text"]) == 1
            assert lines.count("日期 编号 站点 水位 状态") == 1
            assert sum(line.startswith("2026-02-") for line in lines) == 7
            errors, centers = [], []
            for row in range(7):
                k = page * 7 + row
                code = f"{k + 7:03d}"
                cells = [f"2026-02-{6 + k:02d}", code, "北汊" if k % 2 else "东码头",
                         f"1.{460 + 13 * k:03d} m", "待核对" if k % 3 else "已核对"]
                assert grid[row + 2] == "| " + " | ".join(cells) + " |", (page, row, cells)
                assert lines.count(" ".join(cells)) == 1, (page, row, lines)
                _, original_y, original_size = position(src, code)
                _, y, size = position(dst, code)
                assert size >= 0.9 * original_size, (code, size, original_size)
                errors.append(abs(y - original_y))
                centers.append(y)
            left, right = position(dst, "现场核查"), position(dst, "每日汇总")
            assert left[0] < 100 and right[0] > 290 and max(left[1], right[1]) < centers[-1] - 20
            assert all(30 < a - b < 34 for a, b in zip(centers, centers[1:])), (page, centers)
            assert max(errors) < 3, (page, errors)
            measurements.append({"pitch": round((centers[0] - centers[-1]) / 6, 2),
                                 "maxOffset": round(max(errors), 2)})
    print(json.dumps(measurements))


if __name__ == "__main__":
    if len(sys.argv) == 2:
        generate(Path(sys.argv[1]))
    elif len(sys.argv) == 5:
        verify(*map(Path, sys.argv[1:]))
    else:
        raise SystemExit("usage: mineru-table-live.py SOURCE_PDF [PDF MD JSON]")
