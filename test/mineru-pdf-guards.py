# SPDX-License-Identifier: MIT
"""Projection/replay contracts. No external packages, pages or models."""
import copy
import sys
import unittest
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace as Struct
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "mineru"))
from pdf_content import (inconsistent_columns, index_entry, inline, is_prose, project,
                         replace_content, same_cell, split_evidence, table_joins)
from pdf_recovery import bound_label, check_columns, reading_order
from pdf_render import fit_table_rows, header_spans, rule_fractions, space_columns, wrap_prose
from pdf_tagged import conflicts, isolated, recover_columns, split_columns
from pdf_pages import (assignment_text, checked_power, hidden_prose, merge_ranges, native_equation,
                       native_power, prefer_ocr, preserve_saved_equations, recover_insets,
                       rotation_from_lines, scripted_body, stable_skew, upright_rotation)


def text(value, **fields):
    return {"type": "text", "content": value, **fields}


class FigureLabelFallbackTest(unittest.TestCase):
    def test_unfit_label_retains_pixels_and_does_not_hide_eligible_overlay(self):
        from unittest.mock import Mock
        from pdf_render import FIGURE_LABEL_SOURCE, draw_figure_labels

        modules = {
            "docvortex.schema": Struct(TextSpan=lambda **kw: Struct(**kw)),
            "reportlab.lib.enums": Struct(TA_CENTER=1),
        }
        candidate = Struct(angle=0)
        item = Struct(fit=Struct(measurements=[(candidate, 100, 80, 0)], scale=1),
                      page_idx=2, page_height=130, draw_rect=(0, 0, 100, 80), block=None)
        labels = [
            {"box": (0.1, 0.1, 0.3, 0.2), "text": "unfit", "fill": (255, 255, 255)},
            {"box": (0.6, 0.6, 0.8, 0.7), "text": "OK", "fill": (255, 255, 255)},
        ]
        renderer, canvas = Mock(), Mock()
        renderer._fit_block.side_effect = [Struct(scale=1, height=30), Struct(scale=1, height=5)]
        drawn, warnings = {}, {}
        with patch.dict(sys.modules, modules):
            draw_figure_labels(renderer, canvas, item, labels, drawn, warnings)
            candidate.angle = 90
            item.page_idx = 3
            draw_figure_labels(renderer, canvas, item, labels, drawn, warnings)
        self.assertEqual(warnings, {FIGURE_LABEL_SOURCE: {2, 3}})
        self.assertEqual(canvas.rect.call_count, 1)
        self.assertEqual(renderer._paragraph.return_value.drawOn.call_count, 1)
        self.assertEqual(len(drawn[2]), 1)
        self.assertNotIn(3, drawn)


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
        scan = Struct(type="image", bbox=right, content=[Struct(type="image_body", bbox=right,
                                                                content="", image_base64=None)])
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

    def test_tagged_column_split_requires_all_printed_text_in_two_unique_boxes(self):
        class Node(Struct):
            def model_copy(self, *, update):
                return Node(**{**vars(self), **update})

        start = "All twenty stations checked the printed inter\u00adval. "
        end = "The paper record starts in the right column at 07:30."
        def block(text, bbox):
            return Node(type="text", index=3, content=[Node(type="text", content=text, styles=[])],
                        anchor=None, bbox=bbox)

        tagged = block(start + end[:-6], (.05, .1, .95, .96))
        tagged.content.append(Node(type="text", content=end[-6:], styles=["bold"]))
        left = block(start.replace("\u00ad", ""), (.05, .85, .46, .96))
        right = block(end, (.53, .1, .95, .25))
        self.assertTrue(conflicts(tagged, [tagged, left, right]))
        self.assertFalse(conflicts(left, [left, right]))
        recovered = split_columns(tagged, [left, right], 4)
        self.assertEqual([b.index for b in recovered], [3, 4])
        self.assertEqual([b.bbox for b in recovered], [left.bbox, right.bbox])
        self.assertEqual("".join(s.content for b in recovered for s in b.content), start + end)
        self.assertEqual(recovered[1].content[-1].styles, ["bold"])
        for bad in ([left], [left, left, right], [left, block(end[:-1], right.bbox)],
                    [left, block(end.replace("07", "17"), right.bbox)],
                    [left, block(end, (.3, .1, .95, .25))]):
            self.assertIsNone(split_columns(tagged, bad, 4))
        tagged.anchor = "named"
        self.assertIsNone(split_columns(tagged, [left, right], 4))
        tagged.anchor = None
        tagged.content[0].type = "hyperlink"
        self.assertIsNone(split_columns(tagged, [left, right], 4))

    def test_tagged_subset_matches_geometry_and_preserves_image_rotations(self):
        class Block(Struct):
            def model_copy(self, *, update):
                return Block(**{**vars(self), **update})

        text = Block(type="text", bbox=(.05, .1, .95, .95), index=5)
        image = Block(type="image", bbox=(.1, .25, .36, .54), index=8,
                      content=[Block(type="image_body", bbox=(.1, .25, .36, .54))])
        page = Struct(page_idx=1, blocks=[text, image])
        layout = dict(page_idx=1, image_rotations={"8": 90, "9": 270})
        middle = Struct(extensions={"docvortex_layout": {"pages": [layout, {"page_idx": 0}]}},
                        frames={1: (612, 792)})
        primary = Struct(pages=[None, page], middle_json=middle)
        alternate = Struct(pages=[Struct(page_idx=0, blocks=[])], middle_json=Struct(frames={0: (792, 612)}))
        fixed, unresolved = set(), set()
        pair = [text, text.model_copy(update={"index": 6})]
        geometry = Struct(read_layout_geometry=lambda doc: doc.frames)
        with patch.dict(sys.modules, {"docvortex.document.pdf.layout": geometry}), \
                patch("pdf_tagged.split_columns", return_value=pair) as split:
            recover_columns(primary, alternate, [1], fixed, unresolved)
            self.assertEqual(unresolved, {1})
            self.assertFalse(fixed)
            split.assert_not_called()
            alternate.middle_json.frames[0] = (612.02, 792)
            unresolved.clear()
            recover_columns(primary, alternate, [1], fixed, unresolved)
            self.assertEqual(fixed, {1})
            self.assertFalse(unresolved)
            self.assertEqual([b.index for b in page.blocks], [5, 6, 9])
            self.assertEqual(layout["image_rotations"], {"9": 90})
            alternate.pages[0].page_idx = 1
            with self.assertRaises(ValueError):
                recover_columns(primary, alternate, [1], fixed, unresolved)

    def test_tagged_bitmap_must_not_copy_a_neighbour_or_a_caption(self):
        child = Struct(type="image_body", image_base64="...", bbox=(.1, .3, .35, .4))
        caption = Struct(bbox=(.1, .4, .3, .5))
        parent = Struct(content=[child, caption], bbox=(.1, .3, .4, .5))
        other = Struct(bbox=(.35, .3, .5, .4))
        blocks = [parent, other]
        self.assertTrue(isolated(child, parent, blocks))
        for item in (caption, other):
            bbox = item.bbox
            for invalid in (None, (.3, .39, .5, .6)):
                item.bbox = invalid
                self.assertFalse(isolated(child, parent, blocks))
            item.bbox = bbox
        child.bbox = (-.1, .3, .3, .4)
        self.assertFalse(isolated(child, parent, blocks))

    def test_two_up_and_ranges(self):
        figure = Struct(type="image", bbox=[.05, .1, .48, .92],
                        content=[Struct(type="image_body", bbox=[.05, .1, .48, .92],
                                        image_base64=None, content="Gauges disagree. " * 30)])
        first = Struct(page_idx=0, blocks=[figure])
        final = Struct(page_idx=1, blocks=[])
        body = Struct(type="text", bbox=figure.bbox, content=[Struct(content="Long passage. " * 10)])
        retry = Struct(page_idx=0, blocks=[body])
        self.assertTrue(hidden_prose(first))
        self.assertTrue(hidden_prose(Struct(blocks=[figure, body])))
        self.assertFalse(hidden_prose(final))
        # A 2.1 visual group's caption can enlarge its parent without making
        # its actual image a scan-sized region.
        figure.content[0].bbox = [.05, .1, .2, .2]
        self.assertFalse(hidden_prose(first))
        figure.content[0].bbox = [.05, .1, .48, .92]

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


class NativeEquationTest(unittest.TestCase):
    # Independent synthetic coordinates. The second glyph's text map says
    # punctuation. Its physical position is the only clue that it is raised.
    def setUp(self):
        self.text = "𝑃!=𝑟³"
        self.template = "P^{?}=r^{3}"
        self.block = Struct(type="paragraph_title", anchor=None, bbox=(.1, .2, .7, .4), index=9,
                            content=[Struct(type="text", content="𝑃! = 𝑟³", styles=[])])
        self.page = Struct(page_idx=3, blocks=[self.block])
        self.chars = []
        for i, ch in enumerate(self.text):
            x, y = 12 + i * 10, 30 if i == 1 else 35
            bbox = (x, 25, x + 8, y)
            self.chars.append(dict(char=ch, bbox=bbox, tight_bbox=bbox, origin=(x, y),
                                   text_render_mode=0, is_generated=False, rotation=0))

    def test_isolated_math_and_native_geometry_must_agree(self):
        self.assertEqual(assignment_text(self.block), self.text)
        self.assertEqual(native_power(self.text, reversed(self.chars)), self.template)
        self.assertIsNone(native_power(self.text, self.chars[:-1]))
        for changed in (dict(rotation=90), dict(text_render_mode=3), dict(origin=(22, 41)),
                        dict(tight_bbox=None), dict(origin=(22, float("nan")))):
            chars = copy.deepcopy(self.chars)
            chars[1].update(changed)
            self.assertIsNone(native_power(self.text, chars))
        # Never replace a real factorial, normalize vector notation or consume prose.
        self.chars[1]["origin"] = (22, 35)
        self.assertEqual(native_power(self.text, self.chars), "P!=r^{3}")
        for text in ("P! = r³", "𝐏!=𝐫³", "𝑃! = 𝑟³ extra", "𝑃!=𝑟=𝑠", "𝑃!=𝑟³."):
            self.block.content[0].content = text
            self.assertIsNone(assignment_text(self.block))
        self.block.content[0].content = self.text
        self.block.content[0].styles = ["bold"]
        self.assertIsNone(assignment_text(self.block))

    def test_recognition_can_fill_only_a_single_displaced_digit(self):
        correct = "P^{7}=r^{3}"
        with patch("pdf_pages.read_power", side_effect=[correct, correct]) as read:
            self.assertEqual(checked_power(self.template, b"small", b"large"), correct)
            self.assertEqual(read.call_count, 2)
        for answers in ([correct, "P^{8}=r^{3}"], ["P^{7}=r^{5}"], ["X^{7}=r^{3}"],
                        ["P^{9}=r^{3}\\input"], ["P^{12}=r^{3}"], [RuntimeError("unavailable")]):
            with patch("pdf_pages.read_power", side_effect=answers):
                self.assertEqual(checked_power(self.template, b"small", b"large"), "")
        with patch("pdf_pages.read_power", return_value=correct) as read:
            self.assertEqual(checked_power("P^{?}=r^{?}", b"small", b"large"), "")
            self.assertEqual(checked_power(correct, b"small", b"large"), correct)
            read.assert_not_called()
            self.assertEqual(checked_power(self.template, b"same", b"same"), "")
            read.assert_not_called()

    def test_text_only_and_frozen_replay_keep_image_without_recognition(self):
        from unittest.mock import MagicMock

        pdf = MagicMock()
        pdf.page_size.return_value = (100, 100)
        pdf.page_char_count.return_value = len(self.chars)
        pdf.get_page_chars_with_geometry.return_value = Struct(chars=self.chars)
        opened = MagicMock()
        opened.return_value.__enter__.return_value = pdf
        document = Struct(pages=[self.page])
        modules = {"docvortex.schema": Struct(EquationBlock=Struct),
                   "docvortex.document.pdf": Struct(PDFDocument=opened)}
        with patch.dict(sys.modules, modules), patch("pdf_pages.read_power") as read, \
                patch("pdf_pages.equation_crop", return_value=b"crop") as crop:
            plan, warnings = {"rotations": []}, {}
            preserve_saved_equations(document, b"pdf", plan, {(3, 0)}, warnings)
            opened.assert_not_called()
            self.assertEqual(warnings, {})
            neighbor = Struct(bbox=(.6, .3, .9, .9))
            self.page.blocks.append(neighbor)
            self.assertIsNone(native_equation(pdf, self.page, self.block,
                                             Struct(chars=self.chars), (10, 20, 70, 40), True))
            self.page.blocks.pop()
            crop.assert_not_called()
            preserve_saved_equations(document, b"pdf", plan, set(), warnings)
            read.assert_not_called()
            kept = self.page.blocks[0]
            self.assertEqual((kept.type, kept.index, kept.bbox, kept.content),
                             ("equation", 9, self.block.bbox, ""))
            self.assertTrue(kept.image_base64.startswith("data:image/png;base64,"))
            self.assertEqual(warnings, {"pdf_formula_fallback": {3}})
            crop.assert_called_once_with(pdf, 3, (10, 20, 70, 40), 8)

    def test_primary_crop_failure_is_local_and_optional_recognition_crop_keeps_image(self):
        from unittest.mock import MagicMock

        pdf = MagicMock()
        pdf.page_size.return_value = (100, 100)
        pdf.page_char_count.return_value = len(self.chars)
        geometry = Struct(chars=self.chars)
        pdf.get_page_chars_with_geometry.return_value = geometry
        opened = MagicMock()
        opened.return_value.__enter__.return_value = pdf
        modules = {"docvortex.schema": Struct(EquationBlock=Struct),
                   "docvortex.document.pdf": Struct(PDFDocument=opened)}
        bounds = (10, 20, 70, 40)
        with patch.dict(sys.modules, modules), patch("pdf_pages.read_power") as read:
            for failure in (ValueError("empty bitmap"), RuntimeError("PDFium"), OSError("PNG")):
                with self.subTest(failure=type(failure)), patch("pdf_pages.equation_crop", side_effect=failure):
                    warnings = {}
                    preserve_saved_equations(Struct(pages=[self.page]), b"pdf", {"rotations": []}, set(), warnings)
                    self.assertIs(self.page.blocks[0], self.block)
                    self.assertEqual(warnings, {"pdf_formula_fallback": {3}})
                with patch("pdf_pages.equation_crop", side_effect=[b"large", failure]) as crop:
                    kept = native_equation(pdf, self.page, self.block, geometry, bounds, True)
                    self.assertEqual(kept.content, "")
                    self.assertEqual(kept.image_base64, "data:image/png;base64,bGFyZ2U=")
                    self.assertEqual([call.args[-1] for call in crop.call_args_list], [8, 4])
            read.assert_not_called()

    def test_only_the_frozen_source_crop_takes_precedence_over_typesetting(self):
        saved = Struct(type="equation", content="P^{7}=r^{3}", image_path="images/a.png")
        regular = Struct(type="equation", content="x+y", image_path="images/b.png")
        document = Struct(pages=[Struct(page_idx=0, blocks=[regular, saved])])
        plan = {"nativeFormulas": [[0, 1]], "rotations": []}
        warnings = {}
        for pairs in (None, [0], [[0, False]], [[-1, 1]], [[0, 2]], [[0, 1], [0, 1]]):
            with self.assertRaises(ValueError):
                preserve_saved_equations(copy.deepcopy(document), b"pdf", dict(plan, nativeFormulas=pairs), set(), {})
        with self.assertRaises(ValueError):
            preserve_saved_equations(document, b"pdf", plan, {(0, 1)}, warnings)
        preserve_saved_equations(document, b"pdf", plan, set(), warnings)
        self.assertEqual(saved.content, "")
        self.assertEqual(regular.content, "x+y")
        self.assertEqual(warnings, {})


class WrappingTest(unittest.TestCase):
    def test_only_tighten_the_affected_line(self):
        widths = [118, 120]
        for text, next_text in (("第一句", "，接下句"), ("读数为−", "3毫米"), ("有（", "两张）"), ("共2", "4份")):
            original = Struct(kind=0, lines=[(4, [text]), (10, [next_text])])
            moved = Struct(kind=0, lines=[(1, [text[:-1]]), (1, [text[-1] + next_text])])

            def measure(available):
                self.assertEqual(available[1], 120)
                return original if available[0] == 118 else moved

            self.assertIs(wrap_prose(measure, widths, 11), moved)
            self.assertEqual(widths, [118, 120])

    def test_leave_layout_alone_if_reflow_changes_height_text_or_overflows(self):
        original = Struct(kind=0, lines=[(0, ["第一次"]), (2, ["，读数"])])
        for lines in ([(0, ["第一"]), (3, ["次，"]), (1, ["读数"])],
                      [(1, ["第一"]), (3, ["次，读"])],
                      [(0, ["第一"]), (-40, ["次，读数"])]):
            candidate = Struct(kind=0, lines=lines)
            calls = []

            def measure(widths):
                calls.append(widths)
                return original if len(calls) == 1 else candidate

            self.assertIs(wrap_prose(measure, [100], 10), original)
            self.assertLessEqual(len(calls), 9)

    def test_never_move_or_replace_an_inline_formula(self):
        formula = Struct(text="", cbDefn=object())

        def line(*parts):
            return Struct(extraSpace=0, words=[Struct(text=t) if isinstance(t, str) else t for t in parts])

        original = Struct(kind=1, lines=[line("结果", formula, "等"), line("，按原文")])
        for other in (Struct(text="", cbDefn=object()), formula):
            candidate = Struct(kind=1, lines=[line("结果", other), line("等，按原文")])
            measured = iter([original, candidate])
            self.assertIs(wrap_prose(lambda widths: next(measured), [120, 120], 11),
                          candidate if other is formula else original)
        moved = Struct(kind=1, lines=[line("结果"), line(formula, "等，按原文")])
        measured = iter([original, moved])
        self.assertIs(wrap_prose(lambda widths: next(measured), [120, 120], 11), original)


class TableLayoutTest(unittest.TestCase):
    @dataclass
    class Fit:
        measurements: list
        height: float = 104
        scale: float = 1

    @dataclass
    class Block:
        fit: object
        flowables: list
        original_rect: tuple = (40, 200, 550, 456)
        draw_rect: tuple = (40, 200, 550, 304)
        height: float = 256

    def setUp(self):
        self.built = []
        self.validated = []
        self.base = Struct(_spanCmds=[], _nrows=8, _ncols=5)
        self.flow = Struct(tables=[self.base], scale=1, angle=0, failure=None, fallback_flow=None,
                           font_size=8.5, build=self.build, fork=lambda: Struct(validate=self.validated.append))
        self.item = self.Block(self.Fit([(self.flow, 510, 104, 0)]), [self.flow])

    def build(self, width, size):
        self.built.append(size)
        style = {}
        return [Struct(column_plan=Struct(preferred=30 * size),
                       setStyle=lambda commands: style.update({cmd[0]: cmd[-1] for cmd in commands}),
                       wrap=lambda w, h: (width, 8 * (size * 1.3 + style["TOPPADDING"] + style["BOTTOMPADDING"])))]

    def test_spacing_uses_original_box_and_a_separate_probe(self):
        peer = Struct(draw_rect=None, original_rect=(40, 456, 560, 476))
        result = fit_table_rows(self.item, [self.item, peer])
        self.assertEqual(result.draw_rect, (40, 200, 550, 455))
        self.assertAlmostEqual(result.fit.height, 255)
        self.assertEqual(self.validated, result.flowables)
        self.assertEqual(self.validated[0].font_size, 10.5)
        self.assertEqual(self.item.fit.height, 104)
        self.assertEqual(self.flow.tables, [self.base])

    def test_keep_small_font_when_larger_text_would_wrap(self):
        self.item.draw_rect = (40, 200, 310, 304)
        self.item.original_rect = (40, 200, 310, 456)
        self.item.fit.measurements = [(self.flow, 270, 104, 0)]
        result = fit_table_rows(self.item, [])
        self.assertEqual(self.built, [10.5, 8.5])
        self.assertEqual(result.flowables[0].font_size, 8.5)
        self.assertAlmostEqual(result.fit.height, 8 * (1.3 + 2) * 8.5)  # padding capped at one em

    def test_two_tier_headings_and_invalid_spans(self):
        self.base._spanCmds = [("SPAN", (0, 0), (0, 1)), ("SPAN", (1, 0), (2, 0))]
        self.assertEqual(header_spans(self.base), [((0, 0), (0, 1)), ((1, 0), (2, 0))])
        for start, end in [((2, 0), (3, 0)), ((0, 2), (0, 3)), ((4, 0), (5, 0)), ((3, 0), (3, 7))]:
            self.base._spanCmds.append(("SPAN", start, end))
            self.assertIsNone(header_spans(self.base))
            self.base._spanCmds.pop()
        self.base.repeatRows = 1
        self.assertIsNone(header_spans(self.base))

    def test_frozen_body_span_must_match_engine_and_fit_the_grid(self):
        self.base._spanCmds = [("SPAN", (0, 2), (0, 3))]
        self.assertEqual(header_spans(self.base, [[2, 0, 2, 1]]), [((0, 2), (0, 3))])
        for spans in (None, [], [[2, 0, 3, 1]], [[1, 1, 2, 1]]):
            self.assertIsNone(header_spans(self.base, spans))
        self.base._spanCmds.append(("SPAN", (0, 3), (1, 3)))
        self.assertIsNone(header_spans(self.base, [[2, 0, 2, 1], [3, 0, 1, 2]]))

    def test_recognized_rules_only_shift_columns_with_enough_space(self):
        profile = [0] * 200
        profile[39:41] = [210, 220]
        profile[99:101] = [255, 255]
        fractions = rule_fractions(profile, 3)
        self.assertEqual(fractions, [.2, .3, .5])
        self.assertIsNone(rule_fractions(profile, 4))
        profile[151] = 250
        self.assertIsNone(rule_fractions(profile, 3))
        profile[151:160] = [250] * 9
        self.assertIsNone(rule_fractions(profile, 4))
        widths = [60, 65, 75]
        table = Struct(column_plan=Struct(widths=widths), _argW=widths, setStyle=lambda _: None)
        space_columns(table, 3, 200, 30, fractions)
        self.assertEqual(widths, [60, 65, 75])  # The first label would wrap.
        space_columns(table, 3, 200, 90, fractions)
        self.assertEqual(widths, [40, 60, 100])

    def test_spanned_cells_use_a_fresh_table_and_check_the_cached_rectangle(self):
        self.base._spanCmds = [("SPAN", (0, 0), (0, 1))]
        tables = []

        def build(width, size):
            table = self.build(width, size)[0]
            table._ncols, table._nrows, table._spanCmds = 5, 8, self.base._spanCmds
            table._colWidths = [102] * 5
            wrap = table.wrap

            def measure(w, h):
                width, height = wrap(w, h)
                table._rowHeights = [height / 8] * 8
                if not hasattr(table, "_spanRects"):
                    table._spanRects = {(0, 0): (0, 0, 102, height / 4 + drift)}
                return width, height

            table.wrap = measure
            tables.append(table)
            return [table]

        self.flow.build = build
        drift = 0
        result = fit_table_rows(self.item, [])
        self.assertEqual(len(tables), 2)
        self.assertIs(result.flowables[0].tables[0], tables[-1])
        self.assertAlmostEqual(tables[-1]._spanRects[0, 0][3], 255 / 4)
        for drift in (10, float("nan")):
            self.assertIs(fit_table_rows(self.item, []), self.item)
        self.assertEqual(len(self.validated), 1)

    def test_avoid_dense_rotated_spanned_scaled_and_overlapping_content(self):
        peer = Struct(draw_rect=(60, 420, 530, 470), original_rect=(60, 480, 530, 487))
        self.assertIs(fit_table_rows(self.item, [peer]), self.item)
        for target, changes in [
            (self.flow, dict(angle=90)), (self.flow, dict(failure="fallback")),
            (self.flow, dict(scale=0.75)), (self.base, dict(_spanCmds=[("SPAN",)])),
            (self.item.fit, dict(height=230)), (self.item.fit, dict(scale=0.8)),
            (self.item, dict(draw_rect=(40, 170, 550, 274))),
        ]:
            with self.subTest(changes=changes), patch.multiple(target, **changes):
                self.assertIs(fit_table_rows(self.item, []), self.item)
        self.assertEqual(self.built, [])

    def test_invalid_measurement_or_draw_keeps_successful_original_fit(self):
        with patch.object(self.flow, "fork") as fork:
            fork.return_value.validate.side_effect = ValueError("probe failed")
            self.assertIs(fit_table_rows(self.item, []), self.item)
            fork.return_value.validate.assert_called_once()
        for w, h in ((510, float("nan")), (511, 245), (510, 257)):
            table = self.build(510, 10.5)[0]
            table.wrap = lambda *_: (w, h)
            with patch.object(self.flow, "build", return_value=[table]):
                self.assertIs(fit_table_rows(self.item, []), self.item)
        self.assertEqual(self.validated, [])


class RecoveryTest(unittest.TestCase):
    def test_local_ocr_must_preserve_row_values_and_support_every_column(self):
        raw = [["Station Nights", "Records", "Peaks"], ["North Cut 42", "38", "11"],
               ["42 Reed Bank", "38", "6"], ["Either site", "42 38", "13"]]
        expected = [["Station", "Nights", "Records", "Peaks"], ["North Cut", "42", "38", "11"],
                    ["Reed Bank", "42", "38", "6"], ["Either site", "42", "38", "13"]]
        boxes = [(label, 0.98, (j*90, i*30, j*90+60, i*30+14)) for i, row in enumerate(expected)
                 for j, label in enumerate(row)]
        self.assertEqual(check_columns(raw, boxes[::-1]), expected)
        self.assertEqual(check_columns([*raw[:3], ["Either site", "4238", "13"]], boxes), expected)
        for wrong in ("42.38", "42 -38", "42 38%", "38 42", "42 39"):
            self.assertIsNone(check_columns([*raw[:3], ["Either site", wrong, "13"]], boxes))
        self.assertIsNone(check_columns(expected, boxes))
        self.assertIsNone(check_columns(raw, boxes[:-1]))
        for replacement in (("Cut North", .98, boxes[4][2]), ("North Cut", .71, boxes[4][2]),
                            ("North Cut", .98, (18, 30, 78, 44)), ("North Cut", .98, (0, 40, 60, 54))):
            self.assertIsNone(check_columns(raw, boxes[:4] + [replacement] + boxes[5:]))

    def test_prose_columns_preserve_physical_indices_and_stop_at_anchors(self):
        class Block(Struct):
            def model_copy(self, *, update):
                return Block(**{**vars(self), **update})

        def page(columns, *, stagger=.07):
            return Struct(blocks=[Block(index=row*columns+col, type="text", anchor=None, continues_prev=False,
                                 bbox=[.03+.32*col, y + stagger*col, .29+.32*col, y+.15 + stagger*col],
                                 content=[Struct(type="text", content="A lengthy observation about the old port lane.")],
                                 origin=(col, row)) for row, y in enumerate((.1, .5)) for col in range(columns)])
        for n in (2, 3):
            target = page(n)
            self.assertTrue(reading_order(target))
            self.assertEqual([b.origin for b in target.blocks], [(c, r) for c in range(n) for r in range(2)])
            self.assertEqual([b.index for b in target.blocks], list(range(2*n)))
            self.assertFalse(reading_order(target))
        paired = page(2, stagger=.012)
        for block in paired.blocks:
            col, row = block.origin
            block.content[0].content = (
                f"Question {row}: Which measurements agree with the published results?"
                if col == 0 else
                f"Answer {row}: The measurements from the second station match the report."
            )
        self.assertFalse(reading_order(paired))
        self.assertEqual([b.origin for b in paired.blocks], [(0, 0), (1, 0), (0, 1), (1, 1)])
        bilingual = page(2)
        for block in bilingual.blocks[1::2]:
            block.content[0].content = "下班之前请确认夜间收集的所有读数已经记下。" * 3
        self.assertFalse(reading_order(bilingual))
        for key, value in (("anchor", "a"), ("type", "image"), ("continues_prev", True),
                           ("bbox", [.01, .05, .95, .18]), ("bbox", [.22, .1, .6, .25])):
            target = page(2)
            setattr(target.blocks[1], key, value)
            self.assertFalse(reading_order(target))

    def test_one_cross_page_sentence_excludes_titles_markers_and_finished_paragraphs(self):
        a = text([text("Before you leave the quay, please confirm that")], bbox=[.1, .71, .9, .9])
        b = text([text("the lower mark is legible again.")], bbox=[.1, .1, .9, .2])
        def joins(left, right):
            return project({"pages": [{"page_idx": 0, "blocks": [left, {"type": "page_number"}]},
                                      {"page_idx": 1, "blocks": [right]}]})["textJoins"]
        self.assertEqual(joins(a, b), [{"from": "0/0", "to": "1/0"}])
        for update in ({"type": "paragraph_title"}, {"bbox": [.1, .3, .9, .45]},
                       {"content": [text("The crew recorded a later observation.")]},
                       {"content": [*b["content"], {"type": "equation_inline", "content": "h"}]}):
            self.assertFalse(joins(a, {**b, **update}))
        self.assertFalse(joins({**a, "content": [text("Before you leave, make a note.")]}, b))

    def test_label_replay_is_bound_to_the_frozen_image_and_numbers(self):
        label = {"text": "Gauge 2%", "box": [.25, .25, .75, .5], "fill": [245, 250, 248]}
        projection = {"figureLabels": {"0/1/0": [label]}}
        block = {"type": "image", "content": [{"type": "image_body", "image_path": "images/a.jpg",
                                                "bbox": [.1, .2, .9, .8]}]}
        row = {"pageIndex": 0, "blockIndex": 1, "itemIndex": 0, "childOrder": 0, "sourceText": label["text"],
               "text": "水尺 2%", "childBbox": [.3, .35, .7, .5]}
        self.assertEqual(bound_label(projection, block, row), {**label, "text": row["text"]})
        for change in ({"text": "水尺 2"}, {"text": "<f1> 2%"}, {"text": "水尺\n2%"}, {"sourceText": "Other 2%"},
                       {"childBbox": [.1, .2, .9, .8]}, {"itemIndex": -1}, {"childOrder": False}):
            with self.assertRaises(ValueError):
                bound_label(projection, block, {**row, **change})

    def test_typed_scripts_form_an_immutable_expression(self):
        raw = text([text("Observe x"), text("12", styles=["subscript"]), text(" = y"),
                    text("2", styles=["superscript"]), text(" + z"), text("3", styles=["subscript"]),
                    text(" before recording the level.")])
        entry = inline(raw)
        self.assertEqual(entry["markers"], [["<f1>", "x₁₂ = y² + z₃"]])
        row = {"sourceText": entry["text"], "markers": entry["markers"], "text": "记录前观察 <f1>。"}
        with self.assertRaises(ValueError):
            replace_content(copy.deepcopy(raw), {**row, "text": "记录前观察。"})
        replace_content(raw, row)
        self.assertEqual("".join(v["content"] for v in raw["content"]), "记录前观察 x12 = y2 + z3。")
        self.assertEqual([s["styles"][0] for s in raw["content"] if s.get("styles")],
                         ["subscript", "superscript", "subscript"])


class ContentTest(unittest.TestCase):
    def test_split_observation_needs_evidence_on_both_pages(self):
        prev, after = ["008", "1.2", "Clear"], ["010", "1.3", "Ready"]
        left, right = ["009", "", "Close the"], ["", "1.25", "gate at noon."]
        self.assertTrue(split_evidence(left, right, prev, after))
        self.assertTrue(split_evidence(["009", "1.25", ""], ["", "", "Ready"], prev, after))
        self.assertTrue(split_evidence(["009", "", "潮位回落"], ["", "1.25", "后关闸。"], prev, after))
        self.assertFalse(split_evidence(left, right, prev, ["100", "1.3", "Ready"]))
        for a, b in [
            (left, ["009", "1.25", "gate at noon."]), (left, ["", "1.25", "Another note."]),
            (left, ["", "1.25", "gate at 9."]), (left, ["", "1.25"]),
            (["009", "1.3", "Close the"], right), (["009", "", "Done."], right),
            (["009", "", ""], ["", "", "Ready"]), (["011", "1.25", ""], ["", "", "Ready"]),
            (["009", "", "sunny"], ["", "1.25", "cloudy"]),
            (["009", "", "No data"], ["", "1.25", ""]), (left, ["", "", ""]),
            (["010", "", "Close the"], right),
        ]:
            self.assertFalse(split_evidence(a, b, prev, after), (a, b))
        for flags in ([], True, [True] * 3, [1, 0, 1], [1] * 4):
            self.assertFalse(split_evidence(left, right, prev, after, flags))

    def test_only_adjacent_verified_grids_within_the_projection_budget_join(self):
        def page(i):
            return {"page_idx": i, "blocks": [{"type": "table", "continues_prev": True}]}

        middle = {"pages": [page(0), page(1), page(2)]}
        items = {f"{i}/0": {"grid": True, "text": ("| a | b |\n" * 440).strip()} for i in range(3)}
        with patch("pdf_content.table_join", return_value={"headers": 1, "cells": ["1", "ab"]}):
            self.assertEqual([part["to"] for part in table_joins(middle, items)], ["1/0"])
            for item in items.values():
                item["text"] = ("|a|b|\n" * 660).strip()
            self.assertEqual(table_joins(middle, items), [])  # Over 2500 slots.
            for item in items.values():
                item["text"] = ("|a|b|\n" * 10).strip()
            self.assertEqual(len(table_joins(middle, items)), 2)
            items["1/0"]["grid"] = False
            self.assertEqual(table_joins(middle, items), [])
            items["1/0"]["grid"] = True
            middle["pages"][1]["page_idx"] = 7
            self.assertEqual(table_joins(middle, items), [])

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
        self.assertTrue(same_cell("6 February 2026", "2026-02-06"))
        self.assertTrue(same_cell("6 Feb 2026", "2026/2/6"))
        self.assertTrue(same_cell("2024-02-29", "2024年2月29日"))
        self.assertTrue(same_cell("2024年2月29日", "29 February 2024"))
        self.assertTrue(same_cell("Level −0.30", "水位 −0.30"))
        for before, after in (("29 Oct", "11月29日"), ("29 Oct 2024", "10月29日"), ("007", "7"),
                              ("6 February 2026", "02/06/2026"), ("6 Feb 2026", "2026-06-02"),
                              ("6 Feb 2026", "2026-02/06"), ("29 Feb 2025", "2025-02-29"),
                              ("6 Feb", "2026-02-06"), ("1.460", "1.46"), ("1.460 m", "1.46 m"),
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
