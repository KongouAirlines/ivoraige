# SPDX-License-Identifier: MIT
"""MinerU 4.0.10 parse/replay NDJSON JSON-RPC 2.0 sidecar."""
import contextlib
import hashlib
import json
import os
import socket
import sys
import traceback
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

# Embedded Python's ._pth can omit the script directory. Keep sibling bridge
# modules importable without modifying the installed interpreter or its path file.
_runner_dir = str(Path(__file__).resolve().parent)
if _runner_dir not in sys.path:
    sys.path.insert(0, _runner_dir)

PIN = "4.0.10"
PDF_ENGINE_PIN = "0.6.21"
PROTOCOL = 1
CONFIGURED = False
HANDSHAKEN = False


class SidecarError(Exception):
    def __init__(self, code: int, message: str, data: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


def offline(*_args, **_kwargs):
    raise RuntimeError("Python socket connection blocked; prepare local models")


def configure(params):
    global CONFIGURED
    if not HANDSHAKEN:
        raise SidecarError(-32002, "MinerU sidecar handshake is required")
    try:
        installed = version("mineru")
    except PackageNotFoundError as exc:
        raise SidecarError(-32002, "MinerU 4.0.10 is not installed",
                           {"component": "mineru", "reason": "missing"}) from exc
    if installed != PIN:
        raise SidecarError(-32002, "MinerU 4.0.10 is required",
                           {"component": "mineru", "reason": "incompatible"})
    try:
        docvortex_version = version("docvortex")
    except PackageNotFoundError as exc:
        raise SidecarError(-32002, "DocVortex 0.6.21 is not installed",
                           {"component": "docvortex", "reason": "missing"}) from exc
    if docvortex_version != PDF_ENGINE_PIN:
        raise SidecarError(-32002, "DocVortex 0.6.21 is required",
                           {"component": "docvortex", "reason": "incompatible"})
    model_dirs = params.get("modelDirs") or {}
    if not isinstance(model_dirs, dict):
        raise SidecarError(-32002, "MinerU model directories are invalid")
    if "mineru" in model_dirs:
        home = model_dirs["mineru"]
        work = (params.get("options") or {}).get("workDir")
        if (not isinstance(home, str) or not Path(home).is_absolute() or not Path(home).is_dir() or
                not isinstance(work, str) or not Path(work).is_absolute() or not Path(work).is_dir()):
            raise SidecarError(-32002, "MinerU local models or private work directory are missing",
                               {"component": "mineru", "reason": "missing"})
        # Check presence, not hashes or model inference, during a cold probe.
        # The transfer already verified each digest before publication.
        model_root = Path(home) / "models" / "MinerU-4_models_onnx"
        lock = json.loads(Path(__file__).with_name("windows-x64.lock.json").read_text(encoding="utf-8"))
        if any(not (model_root / file["path"]).is_file() for file in lock["models"]
               if file["path"].endswith((".onnx", ".yml"))):
            raise SidecarError(-32002, "MinerU model files are missing",
                               {"component": "mineru", "reason": "missing"})
        os.environ["MINERU_HOME"] = home
        os.environ["MINERU_MODEL_SOURCE"] = "local"
        os.environ["MINERU_MODEL_SMALL_BACKEND"] = "onnx"
        os.environ["HF_HOME"] = str(Path(work) / "hf")
        os.environ["HF_HUB_CACHE"] = str(Path(work) / "hf" / "hub")
        os.environ["TRANSFORMERS_CACHE"] = str(Path(work) / "transformers")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    socket.socket.connect = offline
    socket.socket.connect_ex = offline
    socket.create_connection = offline
    CONFIGURED = True
    return {}


def parse(params):
    if not CONFIGURED:
        raise SidecarError(-32002, "MinerU sidecar is not configured")
    options = params.get("options") or {}
    path, output = params.get("path"), options.get("outputDir")
    tier, ocr_mode = options.get("tier"), options.get("ocrMode")
    if not isinstance(path, str) or not isinstance(output, str) or not Path(path).is_file():
        raise SidecarError(-32001, "MinerU input or output path is invalid")
    ocr_tier = options.get("ocrTier")
    if (tier not in {"flash", "standard"} or ocr_mode not in {"auto", "txt", "ocr"} or
            ocr_tier not in {None, "basic"}):
        raise SidecarError(-32001, "MinerU parse options are invalid")
    from pdf_pages import PdfInputError, parse_pages
    from mineru.parser.writer import FileBasedDataWriter

    with contextlib.redirect_stdout(sys.stderr):
        try:
            result, report = parse_pages(Path(path), Path(output), tier, ocr_mode, ocr_tier)
        except PdfInputError as exc:
            raise SidecarError(-32001, "Cannot read PDF", {"code": "PRECONDITION_FAILED",
                                                          "reason": str(exc)}) from exc
        from pdf_recovery import recover_layout
        labels = recover_layout(result, report, ocr_mode != "txt")
        result.save(FileBasedDataWriter(output))
    middle = json.loads((Path(output) / "middle_json.json").read_text(encoding="utf-8"))
    metadata = middle.get("metadata") if isinstance(middle, dict) else None
    producer = metadata.get("producer") if isinstance(metadata, dict) else None
    if (not isinstance(middle, dict) or middle.get("schema") != "docvortex.middle" or middle.get("schema_version") != "2.0"
            or not isinstance(producer, dict) or producer.get("version") != PIN):
        raise SidecarError(-32001, "MinerU MiddleJson version is incompatible")
    from pdf_content import project
    projection = {**project(middle, layout=True), "pagePlan": report, "figureLabels": labels}
    (Path(output) / "projection.json").write_text(json.dumps(projection, ensure_ascii=False), encoding="utf-8")
    return {"doc": {"engineVersion": PIN, "schema": middle["schema"],
                    "projectionVersion": projection["version"],
                    "schemaVersion": middle["schema_version"], "pagePlan": report}}


def rebuild(params):
    if not CONFIGURED:
        raise SidecarError(-32002, "MinerU sidecar is not configured")
    try:
        renderer_version = version("docvortex")
    except PackageNotFoundError as exc:
        raise SidecarError(-32002, "DocVortex 0.6.21 is required for PDF replay",
                           {"component": "docvortex", "reason": "missing"}) from exc
    if renderer_version != PDF_ENGINE_PIN:
        raise SidecarError(-32002, "DocVortex 0.6.21 is required for PDF replay",
                           {"component": "docvortex", "reason": "incompatible"})
    bundle, output = params.get("bundlePath"), params.get("outputPath")
    files, replacements = params.get("files"), params.get("replacements")
    if not isinstance(bundle, str) or not isinstance(output, str) or not isinstance(files, list) or not isinstance(replacements, list) or params.get("layout") != "original":
        raise SidecarError(-32001, "MinerU replay request is invalid")
    root = Path(bundle)
    if not root.is_dir() or root.resolve() != root or not Path(output).parent.is_dir() or Path(output).parent.resolve() != Path(output).parent:
        raise SidecarError(-32001, "MinerU replay paths are invalid")
    recorded = set()
    verified_images = {}
    saved_middle = saved_projection = None
    saved_source = repaired_source = None
    for row in files:
        if not isinstance(row, dict) or not isinstance(row.get("path"), str) or not isinstance(row.get("sha256"), str) or not isinstance(row.get("size"), int):
            raise SidecarError(-32001, "MinerU replay inventory is invalid")
        relative = Path(row["path"])
        if relative.is_absolute() or ".." in relative.parts or row["path"] in recorded:
            raise SidecarError(-32001, "MinerU replay inventory is invalid")
        recorded.add(row["path"])
        target = root / relative
        if not target.is_file() or target.resolve() != target:
            raise SidecarError(-32001, "MinerU saved resource is unavailable")
        data = target.read_bytes()
        if len(data) != row["size"] or hashlib.sha256(data).hexdigest() != row["sha256"]:
            raise SidecarError(-32001, "MinerU saved resource changed")
        if row["path"] == "middle_json.json":
            saved_middle = data
        if row["path"] == "source.pdf":
            saved_source = data
        if row["path"] == "projection.json":
            saved_projection = json.loads(data)
        if row["path"] == "repaired.pdf":
            repaired_source = data
        if row["path"].startswith("images/"):
            verified_images[row["path"]] = data
    if "middle_json.json" not in recorded or "source.pdf" not in recorded:
        raise SidecarError(-32001, "MinerU saved result is incomplete")
    middle = json.loads(saved_middle.decode("utf-8"))
    if middle.get("schema") != "docvortex.middle" or middle.get("schema_version") != "2.0" or middle.get("metadata", {}).get("producer", {}).get("version") != PIN:
        raise SidecarError(-32001, "MinerU MiddleJson version is incompatible")
    projection = params.get("projectionVersion", 1)
    if type(projection) is not int or projection not in (1, 2, 3, 4, 5) or (projection >= 3) != ("projection.json" in recorded):
        raise SidecarError(-32001, "MinerU replay projection is incompatible")
    if projection >= 3:
        plan = saved_projection.get("pagePlan", {})
        if (saved_projection.get("version") != projection or plan.get("rotations") != params.get("rotations") or
                (projection != 5 and "nativeFormulas" in plan) or
                plan.get("repaired") is not (repaired_source is not None)):
            raise SidecarError(-32001, "MinerU replay page plan changed")
    if projection == 5:
        from pdf_content import project
        frozen_view = project(middle, layout=True)
        if any(saved_projection.get(k) != v for k, v in frozen_view.items()):
            raise SidecarError(-32001, "MinerU layout projection changed")
        covered = {f"{r.get('pageIndex')}/{r.get('blockIndex')}" for r in replacements
                   if isinstance(r, dict) and not r.get("part")}
        if any((pair["from"] in covered) != (pair["to"] in covered) for pair in frozen_view["textJoins"]):
            raise SidecarError(-32001, "MinerU prose continuation is incomplete")
    if projection == 4 or (projection == 5 and saved_projection.get("tableJoins")):
        # A joined revision replaces every physical piece or none at all.
        joined = saved_projection.get("tableJoins")
        selected = {f"{row.get('pageIndex')}/{row.get('blockIndex')}" for row in replacements
                    if isinstance(row, dict) and row.get("grid") is True and row.get("part") is None}
        if (not isinstance(joined, list) or not joined or any(
                not isinstance(link, dict) or not isinstance(link.get("from"), str) or
                not isinstance(link.get("to"), str) or (link["from"] in selected) != (link["to"] in selected)
                for link in joined)):
            raise SidecarError(-32001, "MinerU table continuation is incomplete")
    seen = set()
    translated_grids = {}
    translated_labels = {}
    drawn_labels = {}
    for row in replacements:
        if (not isinstance(row, dict) or type(row.get("pageIndex")) is not int or row["pageIndex"] < 0 or
                type(row.get("blockIndex")) is not int or row["blockIndex"] < 0 or
                ("grid" in row and row["grid"] is not True) or
                not isinstance(row.get("text"), str) or not row["text"].strip()):
            raise SidecarError(-32001, "MinerU frozen text is invalid")
        page_index, block_index = row["pageIndex"], row["blockIndex"]
        part = row.get("part")
        if (part is not None and part not in {"caption", "footnote"} and
                not (projection >= 3 and part == "item") and not (projection == 5 and part == "label")):
            raise SidecarError(-32001, "MinerU frozen text part is invalid")
        item_path = row.get("itemPath", [])
        if (not isinstance(item_path, list) or len(item_path) > 32 or (part == "item") != bool(item_path) or
                any(type(index) is not int or index < 0 for index in item_path)):
            raise SidecarError(-32001, "MinerU frozen nested position is invalid")
        key = (page_index, block_index, part, tuple(item_path) if part == "item" else
               row.get("itemIndex") if part else None)
        if key in seen:
            raise SidecarError(-32001, "MinerU frozen text is duplicated")
        seen.add(key)
        try:
            page = next(page for page in middle["pages"] if page["page_idx"] == page_index)
            block = page["blocks"][block_index]
        except (KeyError, IndexError, StopIteration, TypeError) as exc:
            raise SidecarError(-32001, "MinerU frozen text position is invalid") from exc
        if block.get("index") != row.get("index") or block.get("bbox") != row.get("bbox"):
            raise SidecarError(-32001, "MinerU frozen block identity is incompatible")
        if part == "label":
            from pdf_recovery import bound_label
            try:
                label = bound_label(saved_projection, block, row)
            except (KeyError, ValueError, IndexError, TypeError) as exc:
                raise SidecarError(-32001, "MinerU frozen figure label is incompatible") from exc
            translated_labels.setdefault((page_index, block_index, row["childOrder"]), []).append(label)
            continue
        target = block
        if part is None:
            supported = {"text", "doc_title", "paragraph_title", "title", "paragraph", "caption", "list_item", "list-item", "footnote"}
            if projection >= 3:
                supported.update({"table", "page_footnote"})
            if block.get("type") not in supported:
                raise SidecarError(-32001, "MinerU frozen block type is incompatible")
        elif part == "item":
            container = block.get("type")
            if container not in {"list", "index"}:
                raise SidecarError(-32001, "MinerU frozen container is incompatible")
            for index in item_path:
                if (target.get("type") != container or not isinstance(target.get("content"), list) or
                        index >= len(target["content"])):
                    raise SidecarError(-32001, "MinerU frozen nested position is incompatible")
                target = target["content"][index]
            allowed = {"text"} if container == "list" else {"text", "doc_title", "paragraph_title"}
            if (target.get("type") not in allowed or target["type"] != row.get("childType") or
                    target.get("index") != row.get("childIndex") or target.get("bbox") != row.get("childBbox")):
                raise SidecarError(-32001, "MinerU frozen nested content is incompatible")
        else:
            child_order = row.get("childOrder")
            if (block.get("type") not in {"image", "table", "chart", "code"} or
                    type(child_order) is not int or child_order < 0 or
                    type(row.get("itemIndex")) is not int or row["itemIndex"] < 0):
                raise SidecarError(-32001, "MinerU frozen annotation position is invalid")
            try:
                target = block["content"][child_order]
            except (KeyError, IndexError, TypeError) as exc:
                raise SidecarError(-32001, "MinerU frozen annotation position is invalid") from exc
            if (not isinstance(target, dict) or target.get("type") != row.get("childType") or
                    not isinstance(target.get("type"), str) or
                    target["type"] != f"{block['type']}_{part}" or
                    target.get("index") != row.get("childIndex") or target.get("bbox") != row.get("childBbox")):
                raise SidecarError(-32001, "MinerU frozen annotation identity is incompatible")
            matching = [(position, child) for position, child in enumerate(block["content"])
                        if isinstance(child, dict) and isinstance(child.get("type"), str) and
                        child["type"] == f"{block['type']}_{part}"]
            matching.sort(key=lambda item: (item[1].get("index") is None,
                                            item[1].get("index") or 0, item[0]))
            if row["itemIndex"] >= len(matching) or matching[row["itemIndex"]][1] is not target:
                raise SidecarError(-32001, "MinerU frozen annotation order is incompatible")
        if projection >= 3:
            from pdf_content import replace_content
            try:
                if row.get("grid") is True and target["type"] == "table":
                    # A translated body drops its image to prevent stale text
                    # fallback. Keep verified bytes only for measuring rules.
                    path = next((c.get("image_path") for c in target["content"]
                                 if c.get("type") == "table_body"), None)
                    layout = saved_projection["items"][f"{page_index}/{block_index}"].get("layout", {})
                    translated_grids[page_index, block_index] = (verified_images.get(path), layout.get("spans"))
                replace_content(target, row, block["type"] if part == "item" else None,
                                protect_scripts=projection == 5)
            except (ValueError, KeyError, TypeError, IndexError) as exc:
                raise SidecarError(-32001, "MinerU frozen rich text is incompatible") from exc
            continue
        spans = target.get("content")
        if not isinstance(spans, list) or len(spans) != 1 or not isinstance(spans[0], dict) or spans[0].get("type") != "text" or spans[0].get("content") != row.get("sourceText"):
            raise SidecarError(-32001, "MinerU complex inline text needs manual review")
        spans[0]["content"] = row["text"]
    if projection >= 3:
        # A rejected grid must not leak unstable OCR cell positions into the
        # output. Ask DocVortex for its source-image fallback, retaining edits
        # to independently bound captions and footnotes.
        for page in middle["pages"]:
            for pos, block in enumerate(page.get("blocks", [])):
                if block["type"] == "table" and f"{page['page_idx']}/{pos}" not in saved_projection["items"]:
                    for child in block["content"]:
                        if child["type"] == "table_body" and child.get("image_path"):
                            child["content"] = ""
    from mineru.parser.base import ParseResult
    from mineru.render import PdfLayout, render_pdf
    # DocVortex 0.6.21 catches PdfAssetError and may emit a placeholder PDF.
    # Collect its structured diagnostics rather than treating bytes alone as success.
    from docvortex.render._internal.pdf.diagnostics import collect_pdf_diagnostics

    with contextlib.redirect_stdout(sys.stderr):
        document = ParseResult.from_dict(middle).middle_json
        missing_assets = []
        def asset_resolver(relative):
            if relative not in verified_images:
                missing_assets.append(True)
                raise ValueError("MinerU PDF asset is unavailable")
            return verified_images[relative]
        warnings = set()
        warning_pages = {}
        with collect_pdf_diagnostics() as diagnostics:
            if projection >= 3:
                from pdf_pages import preserve_saved_equations
                from pdf_render import render_original
                rotations = params.get("rotations", [])
                if (not isinstance(rotations, list) or any(not isinstance(pair, list) or len(pair) != 2 or
                        type(pair[0]) is not int or not 0 <= pair[0] < len(document.pages) or type(pair[1]) is not int or
                        pair[1] not in (0, 90, 180, 270) for pair in rotations) or len(dict(rotations)) != len(rotations)):
                    raise SidecarError(-32001, "MinerU page rotations are invalid")
                try:
                    preserve_saved_equations(document, repaired_source or saved_source, plan,
                                             {(p, b) for p, b, _, _ in seen}, warning_pages)
                except ValueError as exc:
                    raise SidecarError(-32001, "MinerU native equation could not be replayed") from exc
                rendered = render_original(document, asset_resolver, warnings, translated_grids,
                                           translated_labels, drawn_labels, warning_pages)
            else:
                rendered = render_pdf(document, asset_resolver=asset_resolver, layout=PdfLayout.ORIGINAL)
    if missing_assets or any(item.code == "pdf_image_unavailable" for item in diagnostics):
        raise SidecarError(-32001, "MinerU PDF image could not be replayed")
    if projection >= 3:
        from pdf_render import restore_line_art
        with contextlib.redirect_stdout(sys.stderr):
            rendered = restore_line_art(rendered, repaired_source or saved_source, document, dict(rotations),
                                        warning_pages, set(plan.get("ocr", [])))
        for item in diagnostics:
            if item.code in {"pdf_title_layout_expanded", "pdf_table_layout", "pdf_formula_layout", "pdf_table_source"}:
                continue
            warnings.add(item.code)
            if item.page_index is not None:
                warning_pages.setdefault(item.code, set()).add(item.page_index)
        try:
            from pdf_render import layout_warnings
            layout_warnings(rendered, warning_pages, drawn_labels)
        except Exception:
            # An optional audit cannot invalidate successfully rendered bytes.
            warnings.add("pdf_inspection_partial")
        warnings.update(warning_pages)
    with open(output, "xb") as stream:
        stream.write(rendered)
    return {"sha256": hashlib.sha256(rendered).hexdigest(), "size": len(rendered),
            **({"warnings": sorted(warnings)} if warnings else {}),
            **({"warningPages": {code: sorted(pages) for code, pages in warning_pages.items()}}
               if warning_pages else {})}


def inspect_page(params):
    """Read one immutable page. Never return filenames or act on extracted text."""
    if not CONFIGURED:
        raise SidecarError(-32002, "MinerU sidecar is not configured")
    from base64 import b64encode
    from contextlib import closing
    from io import BytesIO
    from math import isfinite
    import pypdfium2 as pdfium
    from docvortex.document.pdf.pdfium import pdfium_guard

    path = Path(params["path"])
    number, rotation, box = params.get("page"), params.get("rotation"), params.get("region")
    if (path.name not in {"source.pdf", "repaired.pdf"} or not path.is_file() or path.resolve() != path or
            type(number) is not int or number < 1 or rotation is not None and
            (type(rotation) is not int or rotation not in (0, 90, 180, 270))):
        raise SidecarError(-32001, "Invalid page request")
    if box is not None and (not isinstance(box, list) or len(box) != 4 or
                            not all(type(v) in (int, float) and isfinite(v) and 0 <= v <= 1 for v in box)
                            or box[2] - box[0] < 0.005 or box[3] - box[1] < 0.005):
        raise SidecarError(-32001, "Invalid page crop")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != params.get("sha256"):
        raise SidecarError(-32001, "Source page changed", {"code": "PRECONDITION_FAILED"})
    with contextlib.redirect_stdout(sys.stderr), pdfium_guard(), closing(pdfium.PdfDocument(data)) as doc:
        if number > len(doc):
            raise SidecarError(-32001, "Page out of range", {"code": "PRECONDITION_FAILED"})
        with closing(doc[number - 1]) as page:
            if rotation is not None:
                page.set_rotation(rotation)
            width, height = page.get_size()
            if not 0 < min(width, height) <= max(width, height) < 100000:
                raise SidecarError(-32001, "Invalid page size")
            # Cap total pixels even on engineering drawings and pathological media boxes.
            scale = (2400 if box else 1350) / max(width, height)
            with closing(page.render(scale=scale, draw_annots=False)) as bitmap:
                image = bitmap.to_pil().convert("RGB")
        result = {}
        if box:
            from pdf_pages import read_region
            result["text"] = read_region(image, box)
        image.thumbnail((1350, 1350))
        buf = BytesIO()
        image.save(buf, format="PNG")
        result.update(png=b64encode(buf.getvalue()).decode("ascii"), width=image.width, height=image.height)
        return result


def dispatch(request):
    global HANDSHAKEN
    if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
        raise SidecarError(-32600, "Invalid JSON-RPC request")
    params = request.get("params") or {}
    if not isinstance(params, dict):
        raise SidecarError(-32602, "Invalid JSON-RPC params")
    method = request["method"]
    if method == "handshake":
        if params.get("protocolVersion") != PROTOCOL:
            raise SidecarError(-32002, "MinerU sidecar protocol version is incompatible")
        HANDSHAKEN = True
        return {"protocolVersion": PROTOCOL, "capabilities": {"parse": ["pdf"], "rebuild": ["pdf"]}}
    if method == "configure":
        return configure(params)
    if method == "parse":
        return parse(params)
    if method == "inspectPage":
        return inspect_page(params)
    if method == "rebuild":
        return rebuild(params)
    if method == "shutdown":
        return None
    raise SidecarError(-32601, "Unknown MinerU sidecar method")


def send(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            result = dispatch(request)
            if "id" in request:
                send({"jsonrpc": "2.0", "id": request["id"], "result": result})
            if request["method"] == "shutdown":
                return
        except Exception as exc:
            diagnostic = traceback.format_exc()[-4096:]
            sys.stderr.write(diagnostic)
            error = {"code": exc.code if isinstance(exc, SidecarError) else -32001,
                     "message": exc.message if isinstance(exc, SidecarError) else "MinerU parse failed",
                     "diagnostic": diagnostic}
            if isinstance(exc, SidecarError) and exc.data is not None:
                error["data"] = exc.data
            send({"jsonrpc": "2.0", "id": request.get("id") if isinstance(request, dict) else None,
                  "error": error})


if __name__ == "__main__":
    main()
