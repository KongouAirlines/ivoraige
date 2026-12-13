# SPDX-License-Identifier: MIT
"""Original two-page table fixtures and independent checks for mineru-complex-live.mjs."""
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


def generate_ledger(path):
    """The last record on page one has a measurement and half its note on page two."""
    pdf = Canvas(str(path), pagesize=(595, 842), invariant=1)
    pdf.setTitle("Harbour survey | observation ledger")

    def text(x, y, label, size=11, bold=False, centered=False, color="#162f42"):
        pdf.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        pdf.setFillColor(HexColor(color))
        fn = pdf.drawCentredString if centered else pdf.drawString
        fn(x, y, label)

    def line(x, y, x1, y1, weight=0.6, color="#577d8e"):
        pdf.setStrokeColor(HexColor(color))
        pdf.setLineWidth(weight)
        pdf.line(x, y, x1, y1)

    for p in (0, 1):
        text(42, 806, "HARBOUR STUDY     /     OPERATIONS", 9, True, color="#0e7365")
        text(513, 806, f"0{p + 1} / 02", 9, True, color="#0e7365")
        line(42, 797, 553, 797, 1.0, "#0e7365")
        if p == 0:
            text(42, 752, "Notes from the tide stations", 23, True)
            text(42, 719, "Each crew checks the gauge at high and low tide. The last column records field notes.", 11.5)
            text(42, 701, "Water levels are measured in metres. Codes identify one observation per row.", 11.5)
            text(42, 663, "Inspection method", 14, True)
            for i, s in enumerate([
                    "Compare the float against the mark on the pier. Photograph any change in the reading.",
                    "Leave a space for the next observer when a measurement cannot be completed.",
                    "The watch desk checks the figures before the next crew takes over."]):
                text(42, 638 - i * 17, s)
            text(42, 565, "Table 2. Harbour readings and observations", 12, True)
        else:
            text(42, 766, "Table 2. Harbour readings and observations (continued)", 12, True)
        cols = [42, 100, 190, 256, 322, 553]
        top = 545 if p == 0 else 745
        step = 40
        head = 2
        first, last = (0, 10) if p == 0 else (9, 18)
        count = last - first
        start = top - step * head
        bottom = start - step * count
        pdf.setFillColor(HexColor("#dcefe9"))
        pdf.rect(cols[0], start, cols[-1] - cols[0], step * head, fill=1, stroke=0)
        for i, label in enumerate(["Code", "Station", "High", "Low", "Field notes"]):
            center = (cols[i] + cols[i + 1]) / 2
            y = start + step * (0.5 if i in (2, 3) else head / 2) - 4
            text(center, y, label, 11, True, True)
        text((cols[2] + cols[4]) / 2, top - step / 2 - 4, "Water level", 11, True, True)
        line(cols[2], top - step, cols[4], top - step)
        notes = ["The gauge is dry.", "Clean the scale.", "Check the mooring.", "The float is free.", "The pier is clear."]
        for r, i in enumerate(range(first, last)):
            data = [f"{i + 120:03d}", "East Pier" if i % 2 else "North Cut", f"{2.1 + i * .013:.3f}",
                    f"{.5 + i * .007:.3f}", notes[i % len(notes)]]
            if i == 9:
                if p == 0:
                    data[-1] = "Reset the float after the"
                    data[3] = ""
                else:
                    data = ["", "", "", data[3], "tide turns at noon."]
            y = start - step * r
            if r % 2 == 1:
                pdf.setFillColor(HexColor("#f3f7f8"))
                pdf.rect(cols[0], y - step, cols[-1] - cols[0], step, fill=1, stroke=0)
            for j, cell in enumerate(data):
                text(cols[j] + 8, y - step / 2 - 4, cell, 11)
        for j, x in enumerate(cols):
            line(x, top - step if j == 3 else top, x, bottom)
        line(cols[0], top, cols[-1], top)
        for r in range(count + 1):
            line(cols[0], start - step * r, cols[-1], start - step * r)
        if p:
            text(42, 259, "Handover", 14, True)
            text(42, 235, "The next crew may adjust the float only after signing the station log.")
            text(42, 218, "Measurements from different stations are never added together.")
        line(42, 43, 553, 43)
        text(42, 28, "Survey desk   /   Harbour measurements", 9)
        pdf.showPage()
    pdf.save()


def position(page, label, max_x=600, max_y=850):
    search = page.search(label)
    hits = []
    while result := search.get_next():
        x, y0, _, y1 = page.get_charbox(result[0])
        if x < max_x and y0 < max_y:
            hits.append((x, (y0 + y1) / 2, y1 - y0))
    assert len(hits) == 1, (label, hits)
    return hits[0]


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


def verify_ledger(original, translated, markdown, records):
    units = json.loads(records.read_text(encoding="utf-8"))["units"]
    table, = [u for u in units if u["locator"].get("grid")]
    continuation, = table["locator"]["continuations"]
    assert (continuation["pageIndex"], continuation["row"], continuation["headers"]) == (1, 12, 2)
    assert markdown.read_text(encoding="utf-8").count(table["text"]) == 1
    lines = table["text"].splitlines()
    assert len(lines) == 21
    assert lines[:3] == ["| 编号 | 测站 | 水位 |  | 观测备注 |", "| --- | --- | --- | --- | --- |",
                         "|  |  | 高潮 | 低潮 |  |"]
    notes = ["水尺干燥。", "擦净刻度。", "检查系泊装置。", "浮子活动自如。", "码头畅通。"]
    measurements = []
    with PdfDocument(original) as src, PdfDocument(translated) as out:
        assert len(src) == len(out) == 2
        for page in (0, 1):
            before, after = src[page].get_textpage(), out[page].get_textpage()
            printed = after.get_text_bounded().splitlines()
            assert printed.count("编号 测站") == printed.count("水位") == printed.count("高潮 低潮") == 1
            assert printed.count("观测备注") == 1
            top = 745 if page else 545
            for label, x, y in [("编号", 48, top - 40), ("观测备注", 328, top - 40), ("水位", 246, top - 20),
                                ("高潮", 196, top - 60), ("低潮", 262, top - 60)]:
                tx, ty, _ = position(after, label, max_y=top)
                assert abs(tx - x) < 3 and abs(ty - y) < 3, (label, tx, ty)
            errors = []
            for i in (range(9, 18) if page else range(10)):
                code, high, low = str(120 + i), f"2.{100 + 13 * i:03d}", f"0.{500 + 7 * i:03d}"
                note = "正午潮汐转向后，重新调整浮子。" if i == 9 else notes[i % len(notes)]
                row = [code, "东码头" if i % 2 else "北汊", high, low, note]
                assert lines[i + 3] == "| " + " | ".join(row) + " |", row
                fields = [code, high, low]
                if i == 9:
                    row = [low, "重新调整浮子。"] if page else [*row[:3], "正午潮汐转向后，"]
                    fields = [low] if page else [code, high]
                    assert not any(("正午" if page else "重新") in line for line in printed)
                assert printed.count(" ".join(row)) == 1, (page, row)
                for value in fields:
                    max_x = 90 if value == code else 320
                    x0, y0, h0 = position(before, value, max_x=max_x)
                    x1, y1, h1 = position(after, value, max_x=max_x)
                    assert h1 >= .9 * h0
                    errors.append((abs(x1 - x0), abs(y1 - y0)))
            if page:
                assert position(after, "交接班")[1] < position(after, "137", max_x=90)[1] - 30
            dx, dy = map(max, zip(*errors))
            assert dx < 3 and dy < 2, (page, dx, dy)
            measurements.append({"numbers": len(errors), "maxX": round(dx, 2), "maxY": round(dy, 2)})
    print(json.dumps(measurements))


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[:1] == ["--ledger"]:
        generate, verify = generate_ledger, verify_ledger
        args = args[1:]
    if len(args) == 1:
        generate(Path(args[0]))
    elif len(args) == 4:
        verify(*map(Path, args))
    else:
        raise SystemExit("usage: mineru-table-live.py [--ledger] SOURCE_PDF [PDF MD JSON]")
