# SPDX-License-Identifier: MIT
"""Projection/replay contracts. No external packages, pages or models."""
import copy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace as Struct
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "mineru"))
from pdf_content import (inconsistent_columns, index_entry, inline, is_prose, project,
                         replace_content, same_cell)
from pdf_pages import (hidden_prose, merge_ranges, prefer_ocr, recover_insets, rotation_from_lines,
                       scripted_body, stable_skew, upright_rotation)


def text(value, **fields):
    return {"type": "text", "content": value, **fields}


class PageTest(unittest.TestCase):
    def test_native_orientation(self):
        self.assertIsNone(upright_rotation([90] * 31))
        self.assertIsNone(upright_rotation([90] * 60 + [180] * 40))
        self.assertIsNone(upright_rotation([float("nan")] * 41))
        self.assertIsNone(upright_rotation([82] * 100))
        for angle in (0, 90, 180, 270):
            self.assertEqual(upright_rotation([angle + 0.8] * 36 + [36] * 4), -angle % 360)

    def test_skew_consensus(self):
        for weak in ([4.5] * 7, [0.9] * 40, [12] * 9, [4.5] * 5 + [0] * 3, [6.5] * 7 + [float("nan")]):
            self.assertEqual(stable_skew(weak), 0)
        self.assertEqual(stable_skew([-4.8] * 6 + [0, 8]), -4.8)
        self.assertEqual(stable_skew([6.2, 6.4] * 4), 6.3)

    def test_confidence_and_axis(self):
        ok = [("Reference gauge", .95)] * 3
        weak = [("A duplicate", .82)] * 6
        self.assertIsNone(rotation_from_lines(ok[:2], weak, 0))
        self.assertIsNone(rotation_from_lines(ok, ok, 90))
        self.assertEqual(rotation_from_lines(ok, weak, 90), 90)
        self.assertEqual(rotation_from_lines(weak, ok, 90), 270)
        self.assertEqual(rotation_from_lines(weak, ok, 0), 180)
        self.assertIsNone(rotation_from_lines([("1234567890", 1)] * 6, weak, 0))

    def test_native_text_beside_scanned_prose(self):
        def paragraph(value, box):
            return Struct(type="text", bbox=box, content=[Struct(type="text", content=value, styles=[])])

        left, right = [0, .1, .45, .9], [.55, .1, 1, .9]
        native = paragraph("Original text, with punctuation! " * 6, left)
        scan = Struct(type="image", bbox=right, content=[Struct(type="image_body", content="", image_base64=None)])
        page = Struct(blocks=[native, scan])
        column = paragraph("A scanned column has several lines. " * 5, right)
        plain = paragraph("Original text with punctuation " * 6, left)
        self.assertFalse(hidden_prose(page))
        with patch('pdf_pages.printed_lines', return_value=True):
            self.assertTrue(hidden_prose(page))
        self.assertFalse(prefer_ocr(page, Struct(blocks=[column])))
        self.assertFalse(prefer_ocr(page, Struct(blocks=[plain, paragraph("A short label", right)])))
        self.assertFalse(prefer_ocr(page, Struct(blocks=[plain, paragraph("Text elsewhere. " * 20, left)])))
        self.assertTrue(prefer_ocr(page, Struct(blocks=[plain, column])))
        self.assertEqual(plain.content, native.content)
        native.content[0].type = "hyperlink"
        self.assertFalse(prefer_ocr(page, Struct(blocks=[plain, column])))

    def test_two_up_and_ranges(self):
        figure = Struct(type="image", bbox=[.05, .1, .48, .92],
                        content=[Struct(type="image_body", content="Gauges disagree. " * 30)])
        first = Struct(page_idx=0, blocks=[figure])
        final = Struct(page_idx=1, blocks=[])
        body = Struct(type="text", bbox=figure.bbox, content=[Struct(content="Long passage. " * 10)])
        retry = Struct(page_idx=0, blocks=[body])
        self.assertTrue(hidden_prose(first))
        self.assertTrue(hidden_prose(Struct(blocks=[figure, body])))
        self.assertFalse(hidden_prose(final))

        def parsed(pages, layout):
            return Struct(pages=pages, middle_json=Struct(metadata={}, extensions={
                "docvortex_layout": {"version": 1, "pages": [{"page_idx": idx} for idx in layout]}}))

        with patch.dict(sys.modules, {
                "docvortex.schema": Struct(MiddleJson=Struct),
                "mineru.parser.base": Struct(ParseResult=lambda doc: doc)}):
            sources = [([1], parsed([final], [1])), ([0], parsed([first], [0]))]
            merged, recovered = merge_ranges(sources, 2, ([0], parsed([retry], [0])))
            self.assertEqual(recovered, [0])
            report = {"ocr": []}
            original = parsed([first, final], [0, 1])

            def offline(_):
                raise RuntimeError("optional OCR unavailable")

            self.assertIs(recover_insets(original, report, offline), original)
            self.assertEqual(report, {"ocr": [], "unconfirmed": [0]})
            with self.assertRaises(ValueError):
                recover_insets(original, {"ocr": []}, lambda _: parsed([retry], [1]))
            self.assertEqual(merged.pages, [retry, final])
            self.assertEqual(merge_ranges(sources, 2, sources[1])[0].pages, [first, final])
            for bad in (sources[:1], sources * 2, [([0, 1], parsed([first, final], [1, 0]))]):
                with self.assertRaises(ValueError):
                    merge_ranges(bad, 2)

    def test_displaced_scripts_require_an_exact_unique_match(self):
        evidence = ("See", "e=h_{w}-h_{r}", ".", "Seee=h-h.", "wr")
        def reconstruct(content, styles=()):
            span = Struct(styles=styles, content=content, model_copy=lambda update: Struct(**update))
            return scripted_body(span, evidence)
        with patch.dict(sys.modules, {"docvortex.schema": Struct(EquationInlineSpan=Struct)}):
            for line in ("See e=h-h. wr", "See e=hw-hr."):
                parts = reconstruct(line)
                self.assertEqual([s.content for s in parts], ["See ", "e=h_{w}-h_{r}", "."])
                self.assertIsNone(reconstruct(line * 2))
                self.assertIsNone(reconstruct(line, ["bold"]))
            self.assertIsNone(reconstruct("See e=h-h. wR"))


class ContentTest(unittest.TestCase):
    def test_rich_text_keeps_source_styles_math_and_url(self):
        link = {"type": "hyperlink", "url": "https://example.org/",
                "content": [text("field log", styles=["underline"])]}
        formula = {"type": "equation_inline", "content": "h_{w}"}
        block = text([text("Check "), text("both", styles=["bold", "italic"]),
                      text(" with "), formula, text(" in "), link])
        entry = inline(block)
        self.assertEqual(entry["text"], "Check <b1>both</b1> with <f3> in <l5>field log</l5>")
        row = {"markers": entry["markers"], "sourceText": entry["text"],
               "text": "核对<b1>两处</b1>的 <f3>，参见<l5>现场记录</l5>。"}
        target = copy.deepcopy(block)
        replace_content(target, row)
        result = target["content"]
        self.assertEqual(result[1], text("两处", styles=["bold", "italic"]))
        self.assertEqual(result[3], formula)
        self.assertEqual(result[5], {**link, "content": [text("现场记录", styles=["underline"])]})
        for invalid in ({"sourceText": "other"}, {"markers": []}, {"grid": True},
                        *({"text": row["text"].replace(s, "")} for s in ("两处", "现场记录", "<f3>", "</b1>"))):
            with self.assertRaises(ValueError):
                replace_content(copy.deepcopy(block), {**row, **invalid})

    def test_labels_and_literal_tokens_stay_in_the_source(self):
        for value in ("A-1", "e = h - h", "station_id", "007", "def show(x):",
                      "return str(x)", "https://example.org/"):
            self.assertFalse(is_prose(value), value)
        self.assertTrue(is_prose("Read station_id as text."))
        literal = text([text("Tag <f2> is a literal.")])
        self.assertFalse(inline(literal)["editable"])
        with self.assertRaises(ValueError):
            replace_content(literal, {"sourceText": inline(literal)["text"], "text": "删除"})

    def test_index_affixes_and_nested_items(self):
        title = text([text("2.4  North Cut . . .  iv")])
        index = {"type": "index", "content": [{"type": "index", "content": [title]}]}
        group = {"type": "list", "content": [text([text("Observe the gauge.")]),
                                             {"type": "ref_text", "content": [text("Vale 2025")]}]}
        slots = project({"pages": [{"page_idx": 0}, {"page_idx": 1, "blocks": [index, group]}]})["items"]
        self.assertEqual(set(slots), {"1/0/0/0", "1/1/0", "1/1/1"})
        self.assertFalse(slots["1/1/1"]["editable"])
        self.assertTrue(slots["1/1/0"]["editable"])
        entry = slots["1/0/0/0"]
        self.assertEqual(entry["text"], "North Cut")
        self.assertFalse(index_entry(text([text("Not a dotted entry")]))["editable"])
        replace_content(title, {"sourceText": entry["text"], "affixes": entry["affixes"], "text": "北汊"}, "index")
        self.assertEqual(title["content"][0]["content"], "2.4  北汊 . . .  iv")

    def test_table_checks(self):
        self.assertTrue(same_cell("29 Oct", "10月29日"))
        self.assertTrue(same_cell("7 January 2025", "2025 年 1 月 7 日"))
        self.assertTrue(same_cell("Level −0.30", "水位 −0.30"))
        for before, after in (("29 Oct", "11月29日"), ("29 Oct 2024", "10月29日"), ("007", "7"),
                              ("−0.30 m", "0.30 米"), ("A-1", "站-1"), ("A", "乙"), ("", "0"), ("", "插入"),
                              ("Header", ""), ("---", "--"), ("1:06", "01:06")):
            self.assertFalse(same_cell(before, after))
        rows = [["Station", "Readings"], ["North Cut", "42"], ["Reed Bank", "42 38"]]
        self.assertTrue(inconsistent_columns(rows))
        rows[-1][1] = "38"
        self.assertFalse(inconsistent_columns(rows))
        self.assertTrue(inconsistent_columns([["Plot Water"], ["12 A"], ["18 B"], ["C 25"]]))
        self.assertFalse(inconsistent_columns([["Volume"], ["12 L"], ["18 L"], ["25 L"]]))


if __name__ == "__main__":
    unittest.main()
