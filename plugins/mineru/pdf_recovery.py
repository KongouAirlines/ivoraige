# SPDX-License-Identifier: MIT
"""Conservative checks on typed MinerU blocks, before saving the source bundle."""
from html import escape
from io import BytesIO
from math import isfinite
import re
from statistics import median

from pdf_content import TOKEN, inconsistent_columns, is_prose

NUMBER = re.compile(r"[+−-]?\d+(?:[.,]\d+)?%?")
WORDS = re.compile(NUMBER.pattern + r"|[^\W\d_]+|[^\s]", re.UNICODE)


def read_image(body):
    """Only inspect a bounded in-memory crop emitted by this parse."""
    import numpy as np
    from docvortex.foundation._image_payload import parse_image_data_uri_strict
    from mineru.model.runtime.hybrid import AtomicModelName, AtomModelSingleton
    from PIL import Image, ImageOps

    if not body.image_base64:
        return None, []
    with Image.open(BytesIO(parse_image_data_uri_strict(body.image_base64)[0])) as original:
        if min(original.size) < 45 or original.width * original.height > 24_000_000:
            return None, []
        original.thumbnail((1800, 1800))
        image = original.convert("RGB")
    pixels = np.asarray(ImageOps.expand(image, border=12, fill="white"))[:, :, ::-1].copy()
    model = AtomModelSingleton().get_atom_model(AtomicModelName.OCR, lang="ch")
    readings = []
    for box, (text, score) in model.ocr(pixels, det=True, rec=True)[0] or []:
        if not text.strip():
            continue
        points = np.asarray(box, dtype=float) - 12
        if points.shape != (4, 2) or not np.isfinite(points).all() or not isfinite(score):
            return None, []
        x, y = points.min(axis=0)
        r, b = points.max(axis=0)
        if (abs(points[0, 1] - points[1, 1]) > 0.3 * (b - y) or r - x < 2 or b - y < 3 or
                any(t in text for t in "|\n\r") or TOKEN.search(text)):
            return None, []
        readings.append((text.strip(), float(score), tuple(map(float, (x, y, r, b)))))
    return image, readings


def table_rows(body):
    """Use DocVortex's HTML parser and cell ownership. Never guess spans."""
    from docvortex.render._internal.common.html_table import HtmlTableError, parse_html_tables

    try:
        grids = parse_html_tables(body.content)
    except HtmlTableError:
        return None
    if len(grids) != 1:
        return None
    grid = grids[0]
    if not 3 <= grid.row_count <= 120 or not 2 <= grid.column_count <= 24:
        return None
    rows = [[""] * grid.column_count for _ in range(grid.row_count)]
    for cell in grid.cells:
        if cell.rowspan > 1 or cell.colspan > 1 or cell.tag.find(True):
            return None
        rows[cell.row][cell.column] = cell.tag.get_text().strip()
    return rows


def check_columns(rows, boxes):
    """Reassign a merged or misplaced value only when two readings fully agree.

    The typed table supplies the row contents. A separate pass of the same
    OCR engine over its crop must give one consistently aligned box per cell.
    """
    if len(rows) < 3 or not boxes or len(boxes) > 600 or len(boxes) % len(rows):
        return None
    count = len(boxes) // len(rows)
    if not len(rows[0]) <= count <= min(len(rows[0]) + 3, 24):
        return None
    height = median(b - y for _, _, (_, y, _, b) in boxes)
    ordered = sorted(boxes, key=lambda entry: entry[2][1] + entry[2][3])
    found = []
    last = None
    for i, source in enumerate(rows):
        group = sorted(ordered[i * count:(i + 1) * count], key=lambda entry: entry[2][0])
        centers = [(y + b) / 2 for _, _, (_, y, _, b) in group]
        if (max(centers) - min(centers) > 0.58 * height or
                last is not None and min(centers) - last < 0.95 * height or
                any(score < 0.80 or not text for text, score, _ in group) or
                any(a[2][2] + height * 0.26 > b[2][0] for a, b in zip(group, group[1:]))):
            return None
        last = max(centers)
        labels = [text for text, _, _ in group]
        # OCR sometimes puts a number before the row label. Permit that
        # displacement but never permute names, signs, decimals or values.
        def parts(cells):
            tokens = WORDS.findall(" ".join(cells))
            return ([s for s in tokens if not NUMBER.fullmatch(s)],
                    [s for s in tokens if NUMBER.fullmatch(s)])
        words, numbers = parts(source)
        observed_words, observed = parts(labels)
        if words != observed_words:
            return None
        if numbers != observed:
            # Only expand a fused integer sequence. A different decimal
            # point, sign, percent or moved digit must keep the source.
            if (not i or len(numbers) >= len(observed) or not all(s.isdecimal() for s in numbers + observed)
                    or "".join(numbers) != "".join(observed)
                    or "".join("".join(source).split()) != "".join("".join(labels).split())):
                return None
        found.append(group)
    for col in zip(*found):
        axes = [(x, (x + r) / 2, r) for _, _, (x, _, r, _) in col]
        if min(max(axis) - min(axis) for axis in zip(*axes)) > 0.84 * height:
            return None
    values = [[text for text, _, _ in group] for group in found]
    if values == rows or inconsistent_columns(values):
        return None
    # A split cannot turn a description into speculative attributes.
    if sum(all(NUMBER.fullmatch(v) for v in column) for column in zip(*values[1:])) < 2:
        return None
    if not all(any(c.isalpha() for c in label) for label in values[0]):
        return None
    return values


def repair_table(body):
    rows = table_rows(body)
    if not rows:
        return False
    # Check fused pairs even when the parser joined every row in a column,
    # or emitted the digits without the space (e.g. 4238 instead of 42 38).
    cells = [s for row in rows[1:] for s in row]
    if not (inconsistent_columns(rows) or any(not s or len(NUMBER.findall(s)) > 1 for s in cells)
            or any(re.fullmatch(r"[0-9]{4,}", s) for s in cells)
            or sum(any(c.isalpha() for c in s) and any(c.isdigit() for c in s) for s in cells) >= 2):
        return False
    _, words = read_image(body)
    values = check_columns(rows, words)
    if not values:
        return False
    candidate = "<table>" + "".join("<tr>" + "".join(f"<td>{escape(s)}</td>" for s in row) +
                                    "</tr>" for row in values) + "</table>"
    if table_rows(body.model_copy(update={"content": candidate})) != values:
        return False
    body.content = candidate
    return True


def figure_labels(body):
    """Only bind isolated horizontal labels on an unbroken light background."""
    import numpy as np

    image, words = read_image(body)
    if not image or not 1 <= len(words) <= 60:
        return []
    width, height = image.size
    data = np.asarray(image, dtype=np.int16)
    labels = []
    for text, score, rect in words:
        if (score < 0.94 or len(text) > 72 or not is_prose(text) or
                sum(ch.isalpha() for ch in text) < 2 or
                not re.fullmatch(r"[\w \-–()/%.,:°]+", text) or sum(ch.isdigit() for ch in text) > 3):
            continue
        x0, y0, x1, y1 = map(round, rect)
        h = y1 - y0
        if h < 12 or x1 - x0 < 1.12 * h or h > height * 0.52:
            continue
        x, y = max(0, x0 - 3), max(0, y0 - 2)
        r, b = min(width, x1 + 3), min(height, y1 + 2)
        if r - x < h or b - y < h * 0.90 or any(
                other is not rect and left < r and right > x and top < b and bottom > y
                for _, _, other in words for left, top, right, bottom in [other]):
            continue
        tile = data[y:b, x:r]
        ring = np.concatenate([tile[0], tile[-1], tile[:, 0], tile[:, -1]])
        color = np.median(ring, axis=0).astype(int)
        if min(color) < 170 or np.max(np.abs(ring - color)) > 46:
            continue
        ink = np.max(np.abs(tile - color), axis=2) > 60
        if not 0.018 < ink.mean() < 0.52:
            continue
        # No isolated connecting lines or decorative strokes through the mask.
        if np.max(ink.mean(axis=1)) > 0.86:
            continue
        box = [x / width, y / height, r / width, b / height]
        if any(a < box[2] and c > box[0] and d > box[1] and t < box[3]
               for a, t, c, d in (entry["box"] for entry in labels)):
            continue
        labels.append({"text": text, "box": box, "fill": color.tolist()})
    ordered = []
    while labels:
        line = min(item["box"][1] for item in labels)
        group = [item for item in labels if item["box"][1] - line <= (item["box"][3] - item["box"][1]) * 0.38]
        ordered.extend(sorted(group, key=lambda item: item["box"][0]))
        labels = [item for item in labels if item not in group]
    return ordered


def column_run(blocks):
    """Use two or three separate bands of substantial prose. Skip grids and sidebars."""
    if not 4 <= len(blocks) <= 180 or any(not b.bbox or b.type != "text" or b.anchor or
            b.continues_prev or b.bbox[2] - b.bbox[0] < 0.16 or b.bbox[3] - b.bbox[1] < 0.026 or
            sum(c.isalpha() for span in b.content if span.type == "text" for c in span.content) < 36
            for b in blocks):
        return None
    bands = []
    for block in sorted(blocks, key=lambda b: b.bbox[0]):
        if not bands or block.bbox[0] >= max(b.bbox[2] for b in bands[-1]) + 0.018:
            bands.append([block])
        else:
            bands[-1].append(block)
    if not 2 <= len(bands) <= 3 or any(len(band) < 2 for band in bands):
        return None
    for band in bands:
        band.sort(key=lambda b: b.bbox[1])
        if (max(b.bbox[0] for b in band) - min(b.bbox[0] for b in band) > 0.075 or
                any(a.bbox[3] > b.bbox[1] + 0.005 for a, b in zip(band, band[1:]))):
            return None
    if min(band[-1].bbox[3] for band in bands) - max(band[0].bbox[1] for band in bands) < 0.23:
        return None
    # Repeated seam-to-seam alignment may represent questions and answers,
    # paired fields or facing prose, even when all columns use one script.
    # Geometry alone cannot outweigh the parser's ordering in that case.
    if len({len(band) for band in bands}) == 1 and all(
            max(b.bbox[1] for b in row) - min(b.bbox[1] for b in row)
            <= 0.25 * min(b.bbox[3] - b.bbox[1] for b in row)
            for row in zip(*bands)):
        return None
    # Parallel Han and Latin translations can deliberately alternate rows.
    # Do not convert such a facing-text layout to column-major order.
    scripts = []
    for band in bands:
        prose = [c for block in band for span in block.content if span.type == "text"
                 for c in span.content if c.isalpha()]
        scripts.append(sum("\u3400" <= c <= "\u9fff" for c in prose) / len(prose))
    if max(scripts) - min(scripts) > 0.6:
        return None
    return [b for band in bands for b in band]


def reading_order(page):
    """Full-width content and non-prose blocks delimit independent reading zones."""
    changed = False
    start = 0
    for i, block in enumerate([*page.blocks, None]):
        if block and block.type == "text" and block.bbox and block.bbox[2] - block.bbox[0] <= 0.484:
            continue
        original = page.blocks[start:i]
        ordered = column_run(original)
        if ordered and any(a is not b for a, b in zip(original, ordered)):
            page.blocks[start:i] = [b.model_copy(update={"index": old.index}) for old, b in zip(original, ordered)]
            changed = True
        start = i + 1
    return changed


def recover_layout(result, report, enable_ocr):
    from PIL import Image

    labels = {}
    layout = {row["page_idx"]: row for row in result.middle_json.extensions.get("docvortex_layout", {}).get("pages", [])}
    corrections, ordered, skipped = set(), set(), set()
    remaining = 96
    for page in result.pages:
        number = page.page_idx
        if reading_order(page):
            ordered.add(number)
        if not enable_ocr:
            continue
        rotations = layout.get(number, {}).get("image_rotations", {})
        for pos, block in enumerate(page.blocks):
            if block.type not in ("table", "chart", "image") or not block.bbox:
                continue
            bodies = [(j, c) for j, c in enumerate(block.content) if c.type == block.type + "_body"]
            if len(bodies) != 1:
                continue
            index, body = bodies[0]
            if not body.bbox or not body.image_base64 or rotations.get(str(body.index)):
                continue
            if block.type == "table" and number not in report["ocr"]:
                continue
            if not remaining:
                skipped.add(number)
                continue
            remaining -= 1
            try:
                if block.type == "table":
                    if repair_table(body):
                        corrections.add(number)
                elif all(c.bbox for c in block.content):
                    found = figure_labels(body)
                    if found:
                        labels[f"{number}/{pos}/{index}"] = found
            except (OSError, ValueError, ArithmeticError, LookupError, RuntimeError, TypeError, ImportError,
                    Image.DecompressionBombError):
                skipped.add(number)
    for key, pages in (("recoveredTables", corrections), ("readingOrder", ordered), ("layoutSkipped", skipped)):
        if pages:
            report[key] = sorted(pages)
    return labels


def bound_label(projection, block, row):
    """Bind replacements to immutable image geometry. The client supplies no drawing primitives."""
    j, i = row["childOrder"], row["itemIndex"]
    if (type(j) is not int or j < 0 or type(i) is not int or i < 0 or block["type"] not in {"image", "chart"}
            or row.get("grid") or TOKEN.search(row["text"]) or len(row["text"]) > 288 or
            len(row["text"].splitlines()) > 1):
        raise ValueError("Invalid label")
    child = block["content"][j]
    key = f"{row['pageIndex']}/{row['blockIndex']}/{j}"
    label = projection["figureLabels"][key][i]
    box, fill = label["box"], label["fill"]
    if (child["type"] != block["type"] + "_body" or not child.get("image_path") or
            row["sourceText"] != label["text"] or NUMBER.findall(label["text"]) != NUMBER.findall(row["text"]) or
            len(box) != 4 or not all(type(v) in (int, float) and isfinite(v) and 0 <= v <= 1 for v in box) or
            box[2] <= box[0] or box[3] <= box[1] or len(fill) != 3 or
            any(type(v) is not int or not 170 <= v <= 255 for v in fill)):
        raise ValueError("Invalid image binding")
    x, y, r, b = child["bbox"]
    expected = [x + (r - x) * box[0], y + (b - y) * box[1], x + (r - x) * box[2], y + (b - y) * box[3]]
    if len(row["childBbox"]) != 4 or any(not abs(a - b) <= 1e-10 for a, b in zip(expected, row["childBbox"])):
        raise ValueError("Label rectangle moved")
    return {**label, "text": row["text"]}
