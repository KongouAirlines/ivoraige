# SPDX-License-Identifier: MIT
"""Lossless editable slots for MinerU / DocVortex PDF blocks.

The saved MiddleJson remains authoritative. Projection and replay use the same
function so a replacement cannot create formatting, links, formulas or cells.
"""
from datetime import date
from math import isfinite
import re

TOKEN = re.compile(r"</?[biuslf][0-9]+>")
STYLES = {"bold": "b", "italic": "i", "underline": "u", "strikethrough": "s"}
PROSE = {"text", "paragraph_title", "doc_title", "page_footnote"}


def visible(span):
    value = span.get("content", "")
    if isinstance(value, list):
        return "".join(visible(item) for item in value)
    return value if isinstance(value, str) else ""


def is_prose(value):
    """Keep labels like 007, standalone subscripts and equations out of the LLM."""
    value = value.strip()
    if not any(c.isalpha() for c in value):
        return False
    if re.fullmatch(r"[A-Za-z]", value) and value not in {"I", "A"}:
        return False
    # Some layout models report short code lines and page labels as headings.
    if re.fullmatch(r"(?:[A-Za-z]{1,3}[-.][0-9]+|[A-Za-z0-9]+(?:_\w+)+|\w+://\S+|\S+@\S+\.\S+)", value):
        return False
    if re.match(r"^(?:async +)?(?:def|class|function)\s+[\w.]+[(:{]", value) or re.match(
            r"^(?:if|elif|while|for|except|with)\s+.+:\s*$|^else:$|^return\s+(?:['\x22]|[\w.]+\()|"
            r"^(?:const|let|var)\s+\w+\s*=|^(?:from\s+[\w.]+\s+)?import\s+[\w.]+(?:\s+as\s+\w+)?$", value):
        return False
    if re.search(r"[=<>≤≥±]", value) and re.fullmatch(r"[a-zA-Z0-9\s+\-−*/=<>≤≥±^.,%()_{}]+", value):
        return not all(len(s) == 1 for s in re.findall(r"[a-zA-Z]+", value))
    return True


def script_groups(spans):
    """Keep a script with its base and short equations as one immutable slot.

    A private object character stands for one typed script while matching.
    Restore the exact list of original spans, including their style and order.
    """
    if len(spans) > 300 or not any(s.get("styles") for s in spans):
        return spans
    chunks, scripts = [], []
    for span in spans:
        value = span.get("content")
        if span.get("type") != "text" or not isinstance(value, str) or "\ufffc" in value:
            return spans
        if not span.get("styles"):
            chunks.append(value)
        elif (span["styles"] in (["subscript"], ["superscript"]) and
              re.fullmatch(r"[A-Za-z0-9+−-]{1,8}", value)):
            scripts.append(span)
            chunks.append("\ufffc")
        else:
            return spans
    raw = "".join(chunks)
    if len(raw) > 12000:
        return spans
    atom = r"(?:[A-Za-z]{1,3}|\d{1,8})(?:\ufffc{1,2}[A-Z]?)?"
    expression = r"(?<![A-Za-z0-9])" + atom + r"(?:\s*[=+−*/≤≥-]\s*" + atom + r"){0,12}(?![A-Za-z0-9])"
    result = []
    last = index = 0
    for match in re.finditer(expression, raw):
        if "\ufffc" not in match.group():
            continue
        if "\ufffc" in raw[last:match.start()]:
            return spans
        if last < match.start():
            result.append({"type": "text", "content": raw[last:match.start()]})
        parts, readable = [], ""
        for pos, fragment in enumerate(match.group().split("\ufffc")):
            if pos:
                script = scripts[index]
                index += 1
                parts.append(script)
                sub = script["styles"] == ["subscript"]
                digits = "₀₁₂₃₄₅₆₇₈₉₊₋₋" if sub else "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻"
                v = script["content"]
                readable += (("_" if sub else "^") + "{" + v + "}" if any(c.isalpha() for c in v)
                             else v.translate(str.maketrans("0123456789+-−", digits)))
            if fragment:
                parts.append({"type": "text", "content": fragment})
                readable += fragment
        result.append({"type": "script_group", "content": readable, "parts": parts})
        last = match.end()
    if index != len(scripts):
        return spans
    if last < len(raw):
        result.append({"type": "text", "content": raw[last:]})
    return result


def inline(target, translated=None, *, protect_scripts=False):
    spans = target.get("content")
    if not isinstance(spans, list) or not spans:
        return None
    if protect_scripts:
        spans = script_groups(spans)
    plain = "".join(visible(span) for span in spans)
    if not plain.strip():
        return None
    if TOKEN.search(plain):
        return {"text": plain, "editable": False, "reason": "literal-token"}
    pieces, markers, slots = [], [], []
    prose = []

    def mark(code, value=""):
        markers.append([code, value])
        pieces.append(code)

    for i, span in enumerate(spans):
        value = visible(span)
        styles = span.get("styles", [])
        if (span["type"] == "hyperlink" and len(span.get("content", [])) == 1 and
                span["content"][0].get("type") == "text" and is_prose(value) and value != span.get("url")):
            prose.append(value)
            mark(f"<l{i}>")
            pieces.append(value)
            mark(f"</l{i}>")
            slots.append(("link", span))
            continue
        if span["type"] != "text" or any(style in ("subscript", "superscript") for style in styles):
            mark(f"<f{i}>", value)
            slots.append(("group" if span["type"] == "script_group" else "fixed", span))
            continue
        prose.append(value)
        if styles and len(spans) > 1 and value.strip():
            tag = next((STYLES[s] for s in styles if s in STYLES), "b")
            mark(f"<{tag}{i}>")
            pieces.append(value)
            mark(f"</{tag}{i}>")
            slots.append(("style", span))
        else:
            pieces.append(value)
    text = "".join(pieces)
    if not is_prose("".join(prose)):
        return {"text": plain, "editable": False}
    if translated is not None:
        tokens = [key for key, _ in markers]
        if tokens != TOKEN.findall(translated):
            raise ValueError("Invalid protected token sequence")
        if len(spans) == 1 and not markers:
            return [{**spans[0], "content": translated}]
        # Only unstyled text between protected slots can be freely recombined.
        fields = iter(TOKEN.split(translated))
        result = []
        for role, slot in slots:
            if value := next(fields):
                result.append({"type": "text", "content": value})
            if role == "link":
                label = next(fields)
                if not label.strip():
                    raise ValueError("Link label was lost")
                result.append({**slot, "content": [{**slot["content"][0], "content": label}]})
            elif role == "style":
                value = next(fields)
                if not value.strip():
                    raise ValueError("Styled content was lost")
                result.append({**slot, "content": value})
            elif role == "group":
                result.extend(slot["parts"])
            else:
                result.append(slot)
        if value := next(fields):
            result.append({"type": "text", "content": value})
        return result
    return {"text": text, "editable": True, **({"markers": markers} if markers else {})}


MONTHS = "January February March April May June July August September October November December".lower().split()


def cell_date(value):
    en = re.fullmatch(r"([0-9]{1,2})\s+([A-Za-z]{3,9})(?:\s+([0-9]{4}))?", value)
    if en:
        month = next((i for i, full in enumerate(MONTHS, 1) if en[2].lower() in (full, full[:3])), None)
        if month:
            return en[3], month, int(en[1])
    zh = re.fullmatch(r"(?:([0-9]{4})\s*年\s*)?([0-9]{1,2})\s*月\s*([0-9]{1,2})\s*[日号]", value)
    if zh:
        return zh[1], int(zh[2]), int(zh[3])
    iso = re.fullmatch(r"([0-9]{4})([-/.])([0-9]{1,2})\2([0-9]{1,2})", value)
    if iso:
        return iso[1], int(iso[3]), int(iso[4])


def same_cell(source, target):
    if source == target:
        return True
    if parts := cell_date(source):
        year, month, day = parts
        try:
            date(int(year or 2000), month, day)
        except ValueError:
            return False
        return parts == cell_date(target)
    if not target or not any(c.isalpha() for c in source) or re.fullmatch(r"[A-Za-z](?:[A-Za-z]{0,2}[-.][0-9]+)?", source):
        return False
    numbers = r"[+−-]?[0-9]+(?:[.:,][0-9]+)*"
    return re.findall(numbers, source) == re.findall(numbers, target)


def inconsistent_columns(rows):
    """A split numeric column can land in a neighbour after OCR.

    Do not try to move ambiguous values. Defer the entire grid to its original
    image when a column of numbers contains a pair of unseparated values.
    """
    number = r"[+−-]?[0-9]+(?:[.,][0-9]+)?%?"
    for column in zip(*rows[1:]):
        # A separate A/B/C identifier column can be collapsed into an
        # adjacent measurement. A repeated unit such as "12 m" is different.
        labels = set()
        for cell in column:
            match = re.fullmatch(r"([A-Z])\s+" + number + "|" + number + r"\s+([A-Z])", cell)
            if match:
                labels.add(match[1] or match[2])
        if len(labels) >= 3:
            return True
        if (any(re.fullmatch(number, cell) for cell in column) and
                any(re.fullmatch(number + r"(?:\s+" + number + r")+", cell) for cell in column)):
            return True
    return False


def table(target, translated=None):
    """Only text leaves in a verified HTML grid can be replaced."""
    from docvortex.render._internal.common.html_table import HtmlTableError, parse_html_tables

    children = target.get("content") or []
    bodies = [child for child in children if child.get("type") == "table_body"]
    if len(bodies) != 1 or not isinstance(bodies[0].get("content"), str):
        return None
    try:
        grids = parse_html_tables(bodies[0]["content"])
    except HtmlTableError:
        return None
    if len(grids) != 1:
        return None
    grid = grids[0]
    if not grid.cells or grid.column_count * grid.row_count > 2500:
        return None
    rows = [[""] * grid.column_count for _ in range(grid.row_count)]
    for cell in grid.cells:
        if cell.tag.find(True):
            return None
        value = cell.tag.get_text().strip()
        if "|" in value or len(value.splitlines()) > 1 or TOKEN.search(value):
            return None
        rows[cell.row][cell.column] = value
    # Keep numeric-only grids and oversized tables in the source renderer.
    if inconsistent_columns(rows) or not any(is_prose(s) and not re.fullmatch(r"[A-Za-z]", s)
                                              for row in rows for s in row):
        return None
    rows.insert(1, ["---"] * grid.column_count)
    text = "\n".join("| " + " | ".join(row) + " |" for row in rows)
    if len(text) > 12000:
        return None
    if translated is None:
        return {"text": text, "editable": True, "grid": True}
    lines = translated.strip().splitlines()
    cells = [[s.strip() for s in line.strip().split("|")[1:-1]] for line in lines]
    if (len(cells) != len(rows) or any(not line.strip().startswith("|") or not line.strip().endswith("|")
                                      for line in lines) or cells[1] != rows[1]):
        raise ValueError("Invalid table shape")
    for before, after in zip(rows, cells):
        if len(before) != len(after):
            raise ValueError("Invalid table width")
        for old, new in zip(before, after):
            if not same_cell(old, new):
                raise ValueError("A table number or empty cell changed")
    for cell in grid.cells:
        cell.tag.string = cells[cell.row + (cell.row > 0)][cell.column]
    # If fitting a translated grid fails, prefer DocVortex's plain text
    # fallback to the original image, which would silently undo revisions.
    body = {**bodies[0], "content": str(grid.tag)}
    for field in ("image_path", "image_url", "image_base64"):
        body.pop(field, None)
    return [body if child is bodies[0] else child for child in children]


def index_entry(target, translated=None):
    """Keep the original section number, leaders and page number out of the prompt."""
    spans = target.get("content", [])
    source = visible(target)
    if len(spans) != 1 or spans[0].get("type") != "text" or TOKEN.search(source):
        return {"text": source, "editable": False} if source.strip() else None
    match = re.fullmatch(r"(\s*(?:(?:\d+\.)*\d+\.?\s+)?)(.+?)"
                         r"(\s*(?:[.·…]\s*){2,}(?:[0-9]+|[ivxlcdmIVXLCDM]+)\s*)", source)
    if not match:
        return {"text": source, "editable": False} if source.strip() else None
    if translated is not None:
        return [{**spans[0], "content": match[1] + translated + match[3]}]
    return {"text": match[2], "editable": is_prose(match[2]), "affixes": [match[1], match[3]]}


def projection_for(target, container=None, translated=None, *, protect_scripts=False):
    if container == "index":
        return index_entry(target, translated)
    if target["type"] == "table":
        return table(target, translated)
    if target["type"] == "ref_text":
        return {"text": visible(target), "editable": False} if visible(target).strip() else None
    return inline(target, translated, protect_scripts=protect_scripts)


def split_evidence(left, right, previous, following, flags=None):
    """Require a continuation of an existing key, not just an empty first column."""
    if len(left) < 2 or not len(left) == len(right) == len(previous) == len(following):
        return False
    if not left[0] or right[0] or not previous[0] or not following[0]:
        return False
    ids = (previous[0], left[0], following[0])
    numbered = all(re.fullmatch(r"[0-9]{1,12}", value) for value in ids)
    if len(set(ids)) != 3 or (numbered and not int(ids[0]) + 1 == int(ids[1]) == int(ids[2]) - 1):
        return False
    if flags is not None and (not isinstance(flags, list) or len(flags) != len(left) or
                              not all(type(v) is int and v == 1 for v in flags)):
        return False
    overlap = False
    for a, b in zip(left, right):
        if not a or not b:
            continue
        # Two measurements, identifiers or complete sentences can be separate
        # observations even when a parser detects a continued table.
        if (not is_prose(a) or not is_prose(b) or any(c.isdigit() for c in a + b) or
                sum(c.isalpha() for c in a) < 2 or sum(c.isalpha() for c in b) < 2 or
                re.search(r"[.!?;:。！？；：…]$", a) or a == b):
            return False
        if flags is None:
            # Standalone labels such as "sunny" and "cloudy" are not prose
            # fragments, even with an empty identifier in the second row.
            phrase = b[0].islower() and (re.search(r"\s", a + b) or a.endswith(("-", ",")))
            han = re.match(r"[\u3400-\u9fff]", b) and re.search(r"[\u3400-\u9fff，、]$", a)
            if not phrase and not han:
                return False
        overlap = True
    if overlap:
        return True
    # Without split prose, only transfer a strictly complementary suffix in
    # a numbered sequence. Do not fill sparse rows by guessing missing values.
    boundary = next((i for i, value in enumerate(right) if value), None)
    if not boundary or not all(left[:boundary]) or any(left[boundary:]) or not all(right[boundary:]):
        return False
    return flags is not None or (numbered and all(previous) and all(following))


def table_join(first, second):
    """Ask the pinned engine to join one verified boundary. Keep both physical grids."""
    from docvortex.content.table import build_table_state_from_html, detect_table_headers, merge_table_content
    from docvortex.render._internal.common.html_table import HtmlTableError, parse_html_tables

    def body(block):
        return next(child["content"] for child in block["content"] if child["type"] == "table_body")

    if second.get("continues_prev") is not True:
        return None
    left, right = first.get("bbox"), second.get("bbox")
    if any(not isinstance(box, (list, tuple)) or len(box) != 4 or
           not all(type(v) in (int, float) and isfinite(v) for v in box) or
           not (0 <= box[0] < box[2] <= 1 and 0 <= box[1] < box[3] <= 1)
           for box in (left, right)):
        return None
    if (left[3] < 0.75 or right[1] > 0.25 or
            any(abs(left[i] - right[i]) > 0.035 for i in (0, 2))):
        return None
    try:
        a, b = body(first), body(second)
        states = [build_table_state_from_html(html) for html in (a, b)]
        if not all(states):
            return None
        headers, match, _ = detect_table_headers(*states)
        if not match or not headers:
            return None
        grids = [parse_html_tables(html)[0] for html in (a, b)]
        width = grids[0].column_count
        if (width < 2 or width != grids[1].column_count or
                any(grid.row_count < headers + 2 for grid in grids)):
            return None

        def header(grid):
            return [(c.row, c.column, c.colspan, c.rowspan, c.tag.get_text().strip())
                    for c in grid.cells if c.row < headers]

        def row(grid, index):
            return [c.tag.get_text().strip() for c in grid.cells if c.row == index]

        if (header(grids[0]) != header(grids[1]) or
                any(c.column == 0 and c.row < headers and c.tag.get_text().strip().isdecimal()
                    for c in grids[0].cells) or any(
                (c.end_row >= headers and (c.rowspan != 1 or c.colspan != 1))
                for grid in grids for c in grid.cells)):
            return None
        n = grids[0].row_count
        head, tail = row(grids[0], n - 1), row(grids[1], headers)
        if len(head) != width or not split_evidence(
                head, tail, row(grids[0], n - 2), row(grids[1], headers + 1), second.get("cell_merge")):
            return None
        merged = merge_table_content(first, {**second, "cell_merge": [1] * width})
        if not merged:
            return None
        combined, = parse_html_tables(body(merged))
        if (combined.column_count != width or combined.row_count != n + grids[1].row_count - headers - 1):
            return None
        cells = row(combined, n - 1)
        if len(cells) != width:
            return None
        for a, b, text in zip(head, tail, cells):
            if text not in (a + b, (a + " " + b).strip()) and not (
                    a.endswith("-") and b and text == a[:-1] + b):
                return None
        spans = [[c.row, c.column, c.rowspan, c.colspan] for c in grids[0].cells
                 if c.row < headers and (c.rowspan > 1 or c.colspan > 1)]
        return {"headers": headers, "headerSpans": spans, "cells": cells}
    except (HtmlTableError, ValueError, TypeError, IndexError, KeyError, StopIteration):
        # Optional row joining must never discard an otherwise valid grid.
        return None


def table_joins(middle, items):
    links = []
    sizes = {}

    def size(key):
        text = items[key]["text"]
        # JS validates UTF-16 lengths and excludes the Markdown separator.
        columns = text.partition("\n")[0].count("|") - 1
        return len(text.encode("utf-16-le")) // 2, text.count("\n") * columns, None

    for before, after in zip(middle["pages"], middle["pages"][1:]):
        page = before["page_idx"]
        if after["page_idx"] != page + 1:
            continue
        a = [(i, b) for i, b in enumerate(before.get("blocks", [])) if b["type"] == "table"]
        b = [(i, t) for i, t in enumerate(after.get("blocks", [])) if t["type"] == "table"]
        if not a or not b or b[0][1].get("continues_prev") is not True:
            continue
        i, first = a[-1]
        j, second = b[0]
        start, end = f"{page}/{i}", f"{page + 1}/{j}"
        if not (items.get(start, {}).get("grid") and items.get(end, {}).get("grid")):
            continue
        chars, slots, depth = sizes.get(start) or size(start)
        more_chars, more_slots, _ = size(end)
        if chars + more_chars > 12000 or slots + more_slots > 2500:
            continue
        if link := table_join(first, second):
            if depth is not None and depth != link["headers"]:
                continue
            links.append({"from": start, "to": end, **link})
            sizes[end] = chars + more_chars, slots + more_slots, link["headers"]
    return links


def grid_layout(target):
    """Keep cell anchors from the validated grid, including spans in body rows."""
    from docvortex.render._internal.common.html_table import parse_html_tables

    html = next(child["content"] for child in target["content"] if child["type"] == "table_body")
    grid, = parse_html_tables(html)
    rows = set(grid.header_rows)
    headers = 1
    while headers in rows:
        headers += 1
    spans = [[c.row, c.column, c.rowspan, c.colspan] for c in grid.cells if c.rowspan > 1 or c.colspan > 1]
    if headers == 1 and any(not r and w > 1 for r, _, _, w in spans) and grid.row_count >= 3:
        children = [c for c in grid.cells if c.row == 1]
        if children and all(any(ch.isalpha() for ch in c.tag.get_text()) for c in children):
            headers = 2
    # HTML row groups cannot split a rowspan. Include every row it covers.
    for r, _, h, _ in sorted(spans):
        if r < headers:
            headers = max(headers, r + h)
    return {"headers": headers, "spans": spans}


def text_joins(middle, items):
    """One adjacent prose pair, with no intervening heading, illustration or footer."""
    result, used = [], set()
    for page, following in zip(middle["pages"], middle["pages"][1:]):
        def body(p):
            return [(f"{p['page_idx']}/{n}", block) for n, block in enumerate(p.get("blocks", []))
                    if block["type"] not in {"page_number", "header", "footer", "page_footnote"}]
        left, right = body(page), body(following)
        if not left or not right:
            continue
        (a, last), (b, first) = left[-1], right[0]
        if (a in used or last["type"] != "text" or first["type"] != "text" or
                not last.get("bbox") or not first.get("bbox") or
                last["bbox"][3] < 0.78 or first["bbox"][1] > 0.18 or
                any(block.get("anchor") for block in (first, last)) or
                any(not items.get(k, {}).get("editable") or items[k].get("markers") for k in (a, b))):
            continue
        before, after = (items[k]["text"].strip() for k in (a, b))
        if (min(len(before), len(after)) < 24 or len(before) + len(after) > 4000 or
                not re.search(r"[a-zA-Z,]$", before) or not re.match(r"[a-z]", after) or
                not (first.get("continues_prev") or re.search(
                    r"\b(?:a|an|the|and|or|to|that|of|with|in|which|for|from|by|as|when|if|while)$", before))):
            continue
        result.append({"from": a, "to": b})
        used.update((a, b))
    return result


def project(middle, *, layout=False):
    items = {}

    def add_children(parent, key, container, depth=0):
        if depth >= 32:
            raise ValueError("MinerU nested structure is too deep")
        for i, child in enumerate(parent["content"]):
            child_key = f"{key}/{i}"
            if child["type"] == container:
                add_children(child, child_key, container, depth + 1)
            elif entry := projection_for(child, container, protect_scripts=layout):
                items[child_key] = entry

    for page in middle["pages"]:
        for pos, block in enumerate(page.get("blocks", [])):
            key = f"{page['page_idx']}/{pos}"
            kind = block["type"]
            if kind in {"list", "index"}:
                add_children(block, key, kind)
            if kind in PROSE:
                entry = inline(block, protect_scripts=layout)
                if entry:
                    items[key] = entry
            if kind == "table":
                entry = table(block)
                if entry:
                    if layout:
                        entry["layout"] = grid_layout(block)
                    items[key] = entry
            if kind in {"image", "chart", "table", "code"}:
                for order, child in enumerate(block.get("content", [])):
                    if child["type"] in {kind + "_caption", kind + "_footnote"}:
                        entry = inline(child, protect_scripts=layout)
                        if entry:
                            items[f"{key}/{order}"] = entry
    links = table_joins(middle, items)
    if layout:
        return {"version": 5, "items": items, "tableJoins": links, "textJoins": text_joins(middle, items)}
    if links:
        return {"version": 4, "items": items, "tableJoins": links}
    return {"version": 3, "items": items}


def replace_content(target, row, container=None, *, protect_scripts=False):
    entry = projection_for(target, container, protect_scripts=protect_scripts)
    if (not entry or not entry.get("editable") or entry["text"] != row["sourceText"] or
            entry.get("markers", []) != row.get("markers", []) or
            entry.get("affixes") != row.get("affixes") or
            entry.get("grid", False) != row.get("grid", False)):
        raise ValueError("Frozen content disagrees with MinerU")
    target["content"] = projection_for(target, container, row["text"], protect_scripts=protect_scripts)
