"""An installed version string alone cannot identify a local engine build."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from scripts import pdf_build_sources as sources


class SourceReceiptTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.root = self.directory / "source"
        self.patch = self.root / "sidecars/babeldoc/patches/0.7.1/source-bridge-layout-fit-v1.patch"
        self.patch.parent.mkdir(parents=True)
        self.patch.write_bytes(b"patch")
        self.wheel = self.directory / "babeldoc-1-cp310-abi3-win_amd64.whl"
        self.native = self.directory / "_rust_il.pyd"
        self.native.write_bytes(b"native")
        with ZipFile(self.wheel, "w") as wheel:
            wheel.writestr("babeldoc/_rust_il.pyd", self.native.read_bytes())
        self.archive = self.directory / "babeldoc-source.zip"
        with ZipFile(self.archive, "w") as source:
            source.writestr("LICENSE", "upstream license")
            source.writestr("rust/LICENSE-UNICODE.txt", "Unicode")
            source.writestr("rust/vendor/lopdf/LICENSE", "lopdf")
            for kind in ("AFM", "CMAPS", "GLYPHLIST"):
                source.writestr(f"rust/parser_core/assets/font_runtime/LICENSE-ADOBE-{kind}.txt", kind)
            source.writestr("rust/rtree_compat/src/lib.rs", "// Copyright A\nuse std::cmp;")
            source.writestr("rust/parser_core/src/object_numbers.rs", "/* Copyright B */\nconst PRINT_POWERS")
        self.receipt = self.directory / "build-provenance.json"
        self.receipt.write_text(json.dumps({
            "version": "1", "wheel": self.wheel.name, "wheelSha256": sources.sha256(self.wheel),
            "sourceArchive": self.archive.name, "sourceSha256": sources.sha256(self.archive),
            "patchSha256": sources.sha256(self.patch),
        }), encoding="utf-8")

    def stage(self):
        with patch.object(sources.metadata, "version", return_value="1"), \
                patch.object(sources.metadata, "distribution") as distribution:
            header = self.directory / "builder.py"
            header.write_text("# Copyright Example\n\nimport sys\n", encoding="utf-8")
            distribution.return_value.locate_file.return_value = header
            distribution.return_value.version = "25.12.19"
            sources.stage_build_sources(self.directory, self.root, self.native)

    def test_archives_and_attribution_follow_the_build(self):
        self.stage()
        for path in self.receipt, self.archive:
            self.assertEqual((self.root / path.name).read_bytes(), path.read_bytes())
        notices = (self.root / "BABELDOC-NOTICES.txt").read_text(encoding="utf-8")
        for expected in ("Copyright A", "Copyright B", "GLYPHLIST", "Unicode", "lopdf"):
            self.assertIn(expected, notices)
        self.assertNotIn("const PRINT_POWERS", notices)
        flatbuffers = (self.root / "FLATBUFFERS-NOTICES.txt").read_text(encoding="utf-8")
        self.assertIn("Copyright Example", flatbuffers)
        self.assertIn("Apache License", flatbuffers)
        self.assertNotIn("import sys", flatbuffers)

    def test_mixed_build_artifacts_cannot_be_staged(self):
        for item in self.archive, self.patch, self.wheel, self.native:
            with self.subTest(item=item.name):
                data = item.read_bytes()
                item.write_bytes(data + b"changed")
                with self.assertRaisesRegex(RuntimeError, "differs"):
                    self.stage()
                self.assertFalse((self.root / self.archive.name).exists())
                item.write_bytes(data)
