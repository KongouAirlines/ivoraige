# SPDX-License-Identifier: MIT
"""Optional local P11 tools. NDJSON stdout is reserved for protocol responses."""

import hashlib
import json
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

try:
    from pypdf import PdfReader, PdfWriter
except ImportError:
    PdfReader = PdfWriter = None

MAX_PAGES = 5000
MAX_ENTRIES = 1000
MAX_TEXT = 150_000
MAX_BYTES = 128 * 1024 * 1024
MAX_MESSAGE = 4 * 1024 * 1024
LANGUAGE = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,31}")
LABEL = r"(?:[1-9][0-9]{0,5}|[ivxlcdmIVXLCDM]{1,12})"
TOC_LINE = re.compile(r"^(.+?)(?:\s*[.·…]{2,}\s*|\t+| {2,})(" + LABEL + r")\s*$")
NUMERIC_TITLE = re.compile(r"^(\d+(?:\.\d+)*)(?:\.|\s)\s*\D")
ACTIVE_PROCESS = None
WORK_DIR = None
HANDSHAKEN = False


class RpcError(Exception):
    def __init__(self, message, code=-32001, data=None):
        super().__init__(message)
        self.code = code
        self.data = data or {}


def fail(message):
    raise RpcError(message, data={"code": "PRECONDITION_FAILED"})


def missing(component):
    raise RpcError(f"Optional PDF tools component is unavailable: {component}", -32002, {"component": component})


def emit(item):
    print(json.dumps({"jsonrpc": "2.0", **item}, ensure_ascii=False), flush=True)


def stop_process():
    global ACTIVE_PROCESS
    process, ACTIVE_PROCESS = ACTIVE_PROCESS, None
    if process is None or process.poll() is not None:
        return
    if sys.platform == "win32":
        process.kill()  # The host SidecarClient also stops the Windows process tree.
    else:
        import os
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass


def on_terminate(_signum, _frame):
    stop_process()
    raise SystemExit(143)


def local_run(args, *, cwd, timeout, output):
    global ACTIVE_PROCESS
    try:
        # No shell, third-party OCR plugins, network engine, or caller-provided CLI flags.
        ACTIVE_PROCESS = subprocess.Popen(
            args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=output, stderr=output,
            start_new_session=sys.platform != "win32",
        )
        return ACTIVE_PROCESS.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        stop_process()
        return None
    finally:
        ACTIVE_PROCESS = None


def ocr_languages():
    exe = shutil.which("tesseract")
    if not exe:
        return []
    try:
        with tempfile.TemporaryFile() as output:
            status = local_run([exe, "--list-langs"], cwd=WORK_DIR, timeout=10, output=output)
            output.seek(0)
            lines = output.read(32768).decode("utf-8", "replace").splitlines()
        if status == 0:
            return sorted({name for name in lines if LANGUAGE.fullmatch(name) and name != "osd"})
    except OSError:
        pass
    return []


def probe():
    languages = ocr_languages()
    # OCRmyPDF also invokes Ghostscript for raster input. This is a conservative
    # check for the verified OCRmyPDF 16.x command family, not an installation.
    requirements = {
        "pypdf": PdfReader is not None,
        "ocrmypdf": shutil.which("ocrmypdf") is not None,
        "ghostscript": any(shutil.which(name) for name in ("gs", "gswin64c", "gswin32c")),
        "tesseract-language-data": bool(languages),
    }
    return {
        "bookmarks": requirements["pypdf"],
        "searchable": all(requirements.values()),
        "languages": languages,
        "missing": [name for name, found in requirements.items() if not found],
    }


def open_pdf(path):
    if PdfReader is None:
        missing("pypdf")
    try:
        pdf = PdfReader(path, strict=False)
        if pdf.is_encrypted:
            fail("Password-protected PDFs are unsupported by these PDF tools")
        count = len(pdf.pages)
        if not 0 < count <= MAX_PAGES:
            fail(f"PDF page count must be between 1 and {MAX_PAGES}")
        return pdf
    except RpcError:
        raise
    except Exception as exc:
        raise RpcError("PDF could not be read") from exc


def stage_paths(params, output=False):
    # Only the Node adapter creates and passes these per-request paths.
    source = Path(params["path"])
    if not source.is_absolute() or source.name != "source.pdf" or not source.is_file() or source.is_symlink():
        fail("Invalid staged PDF path")
    if not output:
        return source
    result = Path(params["out"])
    if result != source.with_name("result.pdf") or result.exists() or result.is_symlink():
        fail("Invalid staged PDF output path")
    return source, result


def text_on(page):
    try:
        return page.extract_text() or ""
    except Exception:
        return None


def useful_text(text):
    return bool(text and any(char.isalnum() for char in text))


def labels_of(pdf):
    try:
        labels = pdf.page_labels
    except Exception:
        labels = None
    return labels if labels and len(labels) == len(pdf.pages) else [str(i + 1) for i in range(len(pdf.pages))]


def inspect(pdf):
    pages = []
    for index, (page, label) in enumerate(zip(pdf.pages, labels_of(pdf)), start=1):
        text = text_on(page)
        kind = "unknown" if text is None else "text" if useful_text(text) else "no-text"
        pages.append({"page": index, "label": label, "textLayer": kind})
    return {"pageCount": len(pages), "pages": pages, "explicitPageLabels": "/PageLabels" in pdf.root_object}


def chosen_pages(value, count, *, default_all=True):
    if value is None and default_all:
        return list(range(1, count + 1))
    if not isinstance(value, list) or not value or any(type(n) is not int or n < 1 or n > count for n in value):
        fail("Choose valid one-based PDF page numbers")
    return sorted(set(value))


def suggested_rows(text, pdf, offset):
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        fail("Table of contents text is too large or invalid")
    if offset is not None and (type(offset) is not int or abs(offset) > MAX_PAGES):
        fail("Page offset must be an integer")
    labels = labels_of(pdf)
    numbers = {}
    if "/PageLabels" in pdf.root_object:
        for index, label in enumerate(labels, start=1):
            numbers.setdefault(str(label).strip().casefold(), []).append(index)

    drafts = []
    previous_level = 0
    indents = []
    for line in text.splitlines():
        expanded = line.expandtabs(4).replace("\u00a0", " ")
        candidate = TOC_LINE.fullmatch(expanded.strip())
        if not candidate:
            continue
        title, printed = candidate.groups()
        title = title.strip()
        if not title or len(title) > 500:
            continue
        numbered = NUMERIC_TITLE.match(title)
        indent = len(expanded) - len(expanded.lstrip())
        if numbered:
            level = len(numbered[1].split("."))
        elif indent and indents:
            while len(indents) > 1 and indents[-1] > indent:
                indents.pop()
            if indent > indents[-1]:
                indents.append(indent)
            level = len(indents)
        else:
            level = 1
            indents = [indent]
        if not indents:
            indents = [indent]
        level = min(level, previous_level + 1, 16)
        previous_level = level
        found = numbers.get(printed.casefold(), [])
        page = None
        if offset is not None and printed.isascii() and printed.isdecimal():
            shifted = int(printed) + offset
            page = shifted if 1 <= shifted <= len(labels) else None
        elif len(found) == 1:
            page = found[0]
        # Never guess printed numbering from physical page order.
        drafts.append({"title": title, "level": level, "printedLabel": printed, "page": page})
        if len(drafts) >= MAX_ENTRIES:
            break
    return {"entries": drafts}


def write_output(out, writer=None, copy_from=None):
    with out.open("xb") as output:
        if writer is not None:
            writer.write(output)
        else:
            with copy_from.open("rb") as incoming:
                shutil.copyfileobj(incoming, output)
    if out.stat().st_size > MAX_BYTES:
        fail("Derived PDF exceeds the output size limit")
    with out.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"size": out.stat().st_size, "sha256": digest}


def bookmarks(pdf, out, params):
    entries = params.get("entries")
    replace = params.get("replace", False)
    if type(replace) is not bool or not isinstance(entries, list) or not 0 < len(entries) <= MAX_ENTRIES:
        fail("Provide at least one edited bookmark and a valid replacement choice")
    prev = 0
    checked = []
    for entry in entries:
        if not isinstance(entry, dict):
            fail("Invalid bookmark")
        title, level, page = (entry.get(key) for key in ("title", "level", "page"))
        if not isinstance(title, str) or not title.strip() or len(title) > 500:
            fail("Invalid bookmark title")
        if type(level) is not int or not 1 <= level <= min(prev + 1, 16):
            fail("Invalid bookmark hierarchy: levels must not be skipped")
        if type(page) is not int or not 1 <= page <= len(pdf.pages):
            fail("Resolve every bookmark to a valid one-based PDF page before saving")
        prev = level
        checked.append((title.strip(), level, page))
    if pdf.get_fields() and any(field.get("/FT") == "/Sig" and field.get("/V") for field in pdf.get_fields().values()):
        fail("Editing bookmarks would invalidate this PDF's digital signature")
    writer = PdfWriter(clone_from=pdf)
    if replace and "/Outlines" in writer.root_object:
        # Removing old outline root creates a new outline, rather than leaving
        # old items accessible accidentally as children of the first new item.
        del writer.root_object["/Outlines"]
    parents = []
    for title, level, page in checked:
        parents = parents[:level - 1]
        parent = parents[-1] if parents else None
        parents.append(writer.add_outline_item(title, page - 1, parent=parent))
    return {**write_output(out, writer=writer), "addedBookmarks": len(checked), "replaced": replace}


def geometry(page):
    return (tuple(float(n) for n in page.mediabox), tuple(float(n) for n in page.cropbox), page.rotation)


def ocr(source, pdf, out, params):
    selected = chosen_pages(params.get("pages"), len(pdf.pages))
    before = {number: text_on(pdf.pages[number - 1]) for number in selected}
    skipped = [number for number, text in before.items() if useful_text(text)]
    failed = [number for number, text in before.items() if text is None]
    eligible = [number for number, text in before.items() if text is not None and not useful_text(text)]
    processed = []
    status = None
    if eligible:
        capabilities = probe()
        if not capabilities["searchable"]:
            missing(capabilities["missing"][0])
        languages = params.get("languages", ["eng"])
        if (not isinstance(languages, list) or not 0 < len(languages) <= 8 or
                any(not isinstance(name, str) or name not in capabilities["languages"] for name in languages)):
            fail("Select installed OCR recognition languages")
        destination = out.with_name("ocr.pdf")
        emit({"method": "progress", "params": {"stage": "ocr", "done": 0, "total": len(eligible)}})
        with tempfile.TemporaryFile() as log:
            status = local_run([
                shutil.which("ocrmypdf"), "--output-type", "pdf", "--optimize", "0", "--skip-text",
                "--jobs", "1", "--tesseract-timeout", "90", "--no-progress-bar", "--pages",
                ",".join(map(str, eligible)), "-l", "+".join(languages), str(source), str(destination),
            ], cwd=source.parent, timeout=480, output=log)
            if status != 0:
                log.seek(0)
                print(log.read(4096).decode("utf-8", "replace"), file=sys.stderr)
        if status != 0 or not destination.is_file():
            raise RpcError("Local OCR did not produce a PDF",
                           data={"failedPages": sorted(set(failed + eligible)), "ocrExitCode": status})
        result = open_pdf(destination)
        if len(result.pages) != len(pdf.pages) or any(geometry(a) != geometry(b) for a, b in zip(pdf.pages, result.pages)):
            raise RpcError("OCR changed page count or geometry; no result was published")
        for number in eligible:
            if useful_text(text_on(result.pages[number - 1])):
                processed.append(number)
            else:
                failed.append(number)
        # If no page gained text, avoid publishing a gratuitously rewritten PDF.
        written = write_output(out, copy_from=destination if processed else source)
        emit({"method": "progress", "params": {"stage": "ocr", "done": len(eligible), "total": len(eligible)}})
    else:
        written = write_output(out, copy_from=source)
    return {**written, "processedPages": processed, "skippedPages": skipped, "failedPages": sorted(failed),
            "complete": not failed}


def suggest(source, pdf, params):
    text = params.get("tocText")
    used_ocr = False
    if text is None:
        pages = chosen_pages(params.get("tocPages"), len(pdf.pages), default_all=False)
        if len(pages) > 40:
            fail("Choose at most 40 directory pages")
        if params.get("ocrToc") is True and any(not useful_text(text_on(pdf.pages[n - 1])) for n in pages):
            with tempfile.TemporaryDirectory(prefix="toc-", dir=WORK_DIR) as dirname:
                staged = Path(dirname) / "source.pdf"
                shutil.copyfile(source, staged)
                recognized = staged.with_name("result.pdf")
                result = ocr(staged, pdf, recognized, {"pages": pages, "languages": params.get("languages", ["eng"])})
                view = open_pdf(recognized)
                text = "\n".join(text_on(view.pages[n - 1]) or "" for n in pages)
                used_ocr = bool(result["processedPages"])
                failed_pages = result["failedPages"]
        else:
            text = "\n".join(text_on(pdf.pages[n - 1]) or "" for n in pages)
    return {**suggested_rows(text, pdf, params.get("pageOffset")), "usedOcr": used_ocr,
            **({"failedOcrPages": failed_pages} if "failed_pages" in locals() else {})}


def dispatch(method, params):
    global HANDSHAKEN, WORK_DIR
    if method == "handshake":
        if params.get("protocolVersion") != 1:
            missing("pdf-tools protocol 1")
        HANDSHAKEN = True
        return {"protocolVersion": 1, "capabilities": {"pdfTools": ["bookmark", "searchable"]}}
    if method == "configure" and HANDSHAKEN:
        WORK_DIR = Path(params["options"]["workDir"])
        if not WORK_DIR.is_dir():
            fail("PDF tools work directory is missing")
        return {}
    if WORK_DIR is None:
        fail("PDF tools sidecar is not configured")
    if method == "tools.probe":
        return probe()
    if method in {"tools.inspect", "tools.suggestBookmarks"}:
        source = stage_paths(params)
        pdf = open_pdf(source)
        return inspect(pdf) if method == "tools.inspect" else suggest(source, pdf, params)
    if method in {"tools.writeBookmarks", "tools.makeSearchable"}:
        source, out = stage_paths(params, output=True)
        pdf = open_pdf(source)
        return bookmarks(pdf, out, params) if method == "tools.writeBookmarks" else ocr(source, pdf, out, params)
    raise RpcError("Unknown PDF tools method", -32601)


def main():
    signal.signal(signal.SIGTERM, on_terminate)
    for raw in sys.stdin:
        if len(raw) > MAX_MESSAGE:
            return
        rid = None
        try:
            request = json.loads(raw)
            rid = request["id"]
            if request["jsonrpc"] != "2.0":
                raise RpcError("Expected JSON-RPC 2.0", -32600)
            if request["method"] == "shutdown":
                emit({"id": rid, "result": {}})
                return
            result = dispatch(request["method"], request.get("params", {}))
            emit({"id": rid, "result": result})
        except RpcError as exc:
            emit({"id": rid, "error": {"code": exc.code, "message": str(exc), "data": exc.data}})
        except Exception:
            import traceback
            emit({"id": rid, "error": {"code": -32003, "message": "PDF tools could not complete the operation",
                                       "diagnostic": traceback.format_exc()[-4096:]}})


if __name__ == "__main__":
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    main()
