# SPDX-License-Identifier: AGPL-3.0-only
"""Bind the Windows engine to its build receipt, patched sources and notices."""
from __future__ import annotations

import hashlib
import importlib.metadata as metadata
import json
from pathlib import Path
import shutil
import zipfile


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def native_notices(archive: Path) -> str:
    """Retain the actual project and embedded notices, including in-source headers."""
    parts = []
    with zipfile.ZipFile(archive) as src:
        for name in (
            "LICENSE", "rust/LICENSE-UNICODE.txt", "rust/vendor/lopdf/LICENSE",
            "rust/parser_core/assets/font_runtime/LICENSE-ADOBE-AFM.txt",
            "rust/parser_core/assets/font_runtime/LICENSE-ADOBE-CMAPS.txt",
            "rust/parser_core/assets/font_runtime/LICENSE-ADOBE-GLYPHLIST.txt",
        ):
            parts.append(name + "\n" + src.read(name).decode("utf-8"))
        for name, end in (("rust/rtree_compat/src/lib.rs", "\nuse std::"),
                          ("rust/parser_core/src/object_numbers.rs", "\nconst PRINT_POWERS")):
            header, separator, _ = src.read(name).decode("utf-8").partition(end)
            if not separator or "Copyright" not in header:
                raise RuntimeError(f"Check embedded notice in {name}")
            parts.append(name + "\n" + header)
    return "\n\n".join(parts) + "\n"


def stage_build_sources(wheel_dir: Path, source_root: Path, native: Path) -> None:
    receipt = wheel_dir / "build-provenance.json"
    build = json.loads(receipt.read_text(encoding="utf-8"))
    archive = wheel_dir / "babeldoc-source.zip"
    wheel, = wheel_dir.glob("babeldoc-*-win_amd64.whl")
    patch = source_root / "sidecars/babeldoc/patches/0.7.1/source-bridge-layout-fit-v1.patch"
    if (build["version"] != metadata.version("BabelDOC")
            or build["wheel"] != wheel.name or build["wheelSha256"] != sha256(wheel)
            or build["sourceArchive"] != archive.name or build["sourceSha256"] != sha256(archive)
            or build["patchSha256"] != sha256(patch)):
        raise RuntimeError("Wheel, source archive or patch differs from build-provenance.json")
    # A local rebuild can keep the same version while changing the native module.
    with zipfile.ZipFile(wheel) as package, package.open("babeldoc/" + native.name) as module:
        if hashlib.file_digest(module, "sha256").hexdigest() != sha256(native):
            raise RuntimeError("Installed BabelDOC extension differs from the selected wheel")

    notices = native_notices(archive)
    shutil.copyfile(archive, source_root / archive.name)
    shutil.copyfile(receipt, source_root / receipt.name)
    (source_root / "BABELDOC-NOTICES.txt").write_text(notices, encoding="utf-8")
    # The locked FlatBuffers wheel declares Apache 2.0 but ships only a header.
    flatbuffers = metadata.distribution("flatbuffers")
    header = flatbuffers.locate_file("flatbuffers/builder.py").read_text(encoding="utf-8").split("\n\n", 1)[0]
    apache = Path(__file__).resolve().parents[1] / "sidecars/babeldoc/asset-licenses/Apache-2.0.txt"
    (source_root / "FLATBUFFERS-NOTICES.txt").write_text(
        f"FlatBuffers Python {flatbuffers.version}\n{header}\n\n" + apache.read_text(encoding="utf-8"),
        encoding="utf-8",
    )
