# SPDX-License-Identifier: MIT
"""Model-free checks for MinerU 4.5.8 projection 5 frozen replay."""
import hashlib
import importlib.util
import json
import sys
import tempfile
import types
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch


sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("ivoraige_mineru_runner", sys.argv[1])
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
runner.CONFIGURED = True
from pdf_content import project
import pdf_content


def inventory(root):
    rows = []
    for path in sorted(root.rglob("*")):
        if path.is_file():
            data = path.read_bytes()
            rows.append({"path": path.relative_to(root).as_posix(),
                         "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})
    return rows


def expect_rejected(params, message):
    try:
        runner.rebuild(params)
    except runner.SidecarError as error:
        assert message in str(error), (message, str(error))
    else:
        raise AssertionError(f"Expected rejection: {message}")
    assert not Path(params["outputPath"]).exists()


diagnostic_stack = []


@contextmanager
def collect_pdf_diagnostics():
    diagnostics = []
    diagnostic_stack.append(diagnostics)
    try:
        yield diagnostics
    finally:
        diagnostic_stack.pop()


state = {"asset": None, "diagnostic": False, "last_middle": None}


class ParseResult:
    @staticmethod
    def from_dict(data):
        state["last_middle"] = data
        pages = [types.SimpleNamespace(page_idx=page["page_idx"], blocks=page["blocks"])
                 for page in data["pages"]]
        return types.SimpleNamespace(middle_json=types.SimpleNamespace(pages=pages))


def render_original(document, resolver, warnings, grids, labels, drawn, warning_pages):
    if state["asset"]:
        try:
            resolver(state["asset"])
        except ValueError:
            pass  # Upstream can replace an unavailable image with a placeholder.
    if state["diagnostic"]:
        diagnostic_stack[-1].append(types.SimpleNamespace(code="pdf_image_unavailable", page_index=0))
    return b"%PDF-1.4\nprojection-five\n%%EOF\n"


def module(name, **attributes):
    result = types.ModuleType(name)
    result.__dict__.update(attributes)
    return result


sys.modules.update({
    "mineru": module("mineru"),
    "mineru.parser": module("mineru.parser"),
    "mineru.parser.base": module("mineru.parser.base", ParseResult=ParseResult),
    "docvortex": module("docvortex"),
    "docvortex.render": module("docvortex.render"),
    "docvortex.render._internal": module("docvortex.render._internal"),
    "docvortex.render._internal.pdf": module("docvortex.render._internal.pdf"),
    "docvortex.render._internal.pdf.diagnostics":
        module("docvortex.render._internal.pdf.diagnostics",
               collect_pdf_diagnostics=collect_pdf_diagnostics),
    "pdf_pages": module("pdf_pages", preserve_saved_equations=lambda *args: None),
    "pdf_render": module("pdf_render", render_original=render_original,
                         restore_line_art=lambda rendered, *args: rendered,
                         layout_warnings=lambda *args: None),
})


with tempfile.TemporaryDirectory(prefix="mineru-replay-test-") as temporary:
    work = Path(temporary).resolve()
    bundle = work / "bundle"
    (bundle / "images").mkdir(parents=True)
    (bundle / "source.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    (bundle / "images" / "crop.png").write_bytes(b"image bytes")
    middle = {"schema": "docvortex.middle", "schema_version": "2.1",
              "metadata": {"producer": {"version": "4.5.8"}},
              "pages": [{"page_idx": 0, "blocks": [{"type": "text", "index": 0,
                        "bbox": [0.1, 0.1, 0.9, 0.2],
                        "content": [{"type": "text", "content": "Original"}]}]}]}
    middle_path = bundle / "middle_json.json"
    projection_path = bundle / "projection.json"
    plan = {"rotations": [], "repaired": False}

    def freeze():
        middle_path.write_text(json.dumps(middle), encoding="utf-8")
        projection = {**project(middle), "pagePlan": plan, "figureLabels": {}}
        projection_path.write_text(json.dumps(projection), encoding="utf-8")
        return projection

    projection = freeze()
    assert projection["version"] == 5 and projection["items"]["0/0"]["editable"]
    replacement = {"pageIndex": 0, "blockIndex": 0, "index": 0,
                   "bbox": [0.1, 0.1, 0.9, 0.2],
                   "sourceText": "Original", "text": "Edited"}
    params = {"bundlePath": str(bundle), "outputPath": str(work / "output.pdf"),
              "files": inventory(bundle), "replacements": [replacement],
              "layout": "original", "projectionVersion": 5, "rotations": []}
    result = runner.rebuild(params)
    assert result["sha256"] == hashlib.sha256((work / "output.pdf").read_bytes()).hexdigest()
    assert state["last_middle"]["pages"][0]["blocks"][0]["content"][0]["content"] == "Edited"
    (work / "output.pdf").unlink()

    for version in (None, 1, 2, 3, 4, 5.0, True):
        expect_rejected({**params, "projectionVersion": version}, "projection is incompatible")
    for bad in ({**replacement, "blockIndex": -1}, {**replacement, "pageIndex": -1},
                {**replacement, "grid": 1}, {**replacement, "blockIndex": True}):
        expect_rejected({**params, "replacements": [bad]}, "invalid")
    expect_rejected({**params, "replacements": [{**replacement, "bbox": [0, 0, 1, 1]}]},
                    "block identity is incompatible")
    expect_rejected({**params, "replacements": [{**replacement, "sourceText": "Forged"}]},
                    "frozen rich text is incompatible")

    damaged = dict(projection, items={"0/0": dict(projection["items"]["0/0"], text="Forged")})
    projection_path.write_text(json.dumps(damaged), encoding="utf-8")
    expect_rejected({**params, "files": inventory(bundle)}, "layout projection changed")
    projection_path.write_text(json.dumps(projection), encoding="utf-8")
    expect_rejected({**params, "files": [{**row, "sha256": "0" * 64}
                     if row["path"] == "middle_json.json" else row for row in params["files"]]},
                    "saved resource changed")

    state["asset"] = "images/crop.png"
    state["diagnostic"] = True
    expect_rejected(params, "image could not be replayed")
    state["diagnostic"] = False
    state["asset"] = "images/not-listed.png"
    expect_rejected(params, "image could not be replayed")
    state["asset"] = "images/crop.png"
    expect_rejected({**params, "files": [row for row in params["files"]
                                       if row["path"] != "images/crop.png"]},
                    "image could not be replayed")
    state["asset"] = None

    # The frozen projection is checked before accepting either half of a
    # continued grid. No parser or model is needed for this boundary check.
    joined = {**projection, "tableJoins": [{"from": "0/0", "to": "1/0"}]}
    projection_path.write_text(json.dumps(joined), encoding="utf-8")
    with patch.object(pdf_content, "project", return_value={k: joined[k]
                                                            for k in ("version", "items", "tableJoins", "textJoins")}):
        for page in (0, 1):
            half = {**replacement, "grid": True, "pageIndex": page}
            expect_rejected({**params, "files": inventory(bundle), "replacements": [half]},
                            "table continuation is incomplete")

    # A child's physical identity remains part of the frozen revision.
    middle["pages"][0]["blocks"].append({
        "type": "image", "index": 1, "bbox": [0.3, 0.3, 0.6, 0.6],
        "content": [{"type": "image_caption", "index": 2, "bbox": [0.3, 0.6, 0.6, 0.65],
                     "content": [{"type": "text", "content": "Caption"}]}]})
    freeze()
    caption = {"pageIndex": 0, "blockIndex": 1, "index": 1, "bbox": [0.3, 0.3, 0.6, 0.6],
               "part": "caption", "itemIndex": 0, "childOrder": 0,
               "childType": "image_caption", "childIndex": 2, "childBbox": [0.3, 0.6, 0.6, 0.65],
               "sourceText": "Caption", "text": "Edited caption"}
    expect_rejected({**params, "files": inventory(bundle),
                     "replacements": [{**caption, "childBbox": [0, 0, 1, 1]}]},
                    "annotation identity is incompatible")

print("MinerU projection 5 frozen replay guards passed")
