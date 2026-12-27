"""Offline component input tests. No wheel, downloads or PyInstaller required."""
import base64
import csv
import hashlib
import importlib.util
import json
import os
import platform
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "component_builder", Path(__file__).parents[1] / "scripts/build-pdf-component.py"
)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class AssetTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.source = self.root / "offline inputs"
        self.files = {}
        for group, name in (("fonts", "font.ttf"), ("cmap", "map.json"),
                            ("models", "layout.onnx"), ("tiktoken", "encoding")):
            folder = self.source / group
            folder.mkdir(parents=True)
            data = group.encode()
            (folder / name).write_bytes(data)
            self.files[group] = [{"name": name, "sha3_256": hashlib.sha3_256(data).hexdigest()}]

    def stage(self, target="staged"):
        return builder.stage_assets(self.source, self.root / target, self.files)

    def test_only_wheel_selected_entries_with_verified_contents_and_reference_urls(self):
        (self.source / "fonts/unused.ttf").write_bytes(b"removed during upstream initialization")
        (self.source / "cmap/extra.json").write_bytes(b"unrelated")
        (self.source / "cache.db").write_bytes(b"local state")
        inventory = self.stage()
        expected = ["cmap/map.json", "fonts/font.ttf", "models/layout.onnx", "tiktoken/encoding"]
        self.assertEqual([entry["path"] for entry in inventory], expected)
        target = self.root / "staged"
        self.assertEqual(sorted(p.relative_to(target).as_posix() for p in target.rglob("*") if p.is_file()), expected)
        for item in inventory:
            path = item["path"]
            data = (target / path).read_bytes()
            self.assertEqual(data, (self.source / path).read_bytes())
            self.assertEqual(item["size"], len(data))
            self.assertEqual(item["sha3_256"], hashlib.sha3_256(data).hexdigest())
            self.assertTrue(item["referenceUrl"].startswith("https://"))
        self.assertIn("1eeeec2a63b05fe6fe7a1f45f0955a8fa98793c4/fonts/", inventory[1]["referenceUrl"])
        self.assertIn("ee7c3d744e5c47c58e267044ac825f95abe69653/", inventory[2]["referenceUrl"])
        self.assertTrue(inventory[3]["referenceUrl"].endswith("/o200k_base.tiktoken"))

    def test_every_group_rejects_wrong_bytes_even_if_size_matches(self):
        for group, rows in self.files.items():
            with self.subTest(group=group):
                path = self.source / group / rows[0]["name"]
                data = path.read_bytes()
                path.write_bytes(b"!" * len(data))
                with self.assertRaisesRegex(RuntimeError, "SHA3-256 mismatch: " + group):
                    self.stage("bad-" + group)
                path.write_bytes(data)

    def test_missing_asset_does_not_fall_back_to_user_cache(self):
        (self.source / "models/layout.onnx").unlink()
        with patch.object(Path, "home", side_effect=AssertionError("implicit cache")):
            with self.assertRaises(FileNotFoundError):
                self.stage()

    def test_missing_group_and_path_like_names_are_not_valid_metadata(self):
        rows = self.files.pop("cmap")
        with self.assertRaisesRegex(RuntimeError, "Incomplete"):
            self.stage()
        self.files["cmap"] = rows
        for i, name in enumerate(("../file", r"..\file", "C:file", ".", "..")):
            with self.subTest(name=name):
                rows[0]["name"] = name
                with self.assertRaisesRegex(RuntimeError, "Invalid BabelDOC asset name"):
                    self.stage(f"unsafe-{i}")

    def test_junction_or_link_at_any_input_level_is_refused(self):
        original = Path.lstat
        for i, linked in enumerate((self.source, self.source / "fonts", self.source / "fonts/font.ttf")):
            def linked_stat(path):
                if path == linked:
                    return SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)
                return original(path)
            with self.subTest(linked=linked), patch.object(Path, "lstat", linked_stat):
                with self.assertRaisesRegex(RuntimeError, "Refusing linked"):
                    self.stage(f"linked-{i}")

    def test_default_and_explicit_roots_keep_import_caches_disposable(self):
        keys = ("HOME", "USERPROFILE", "PYINSTALLER_CONFIG_DIR")
        before = {key: os.environ.get(key) for key in keys}
        for extra, expected in (([], Path("evaluation/runs/babeldoc-assets-0.7.1")),
                                (["--assets-dir", str(self.source)], self.source)):
            def observe(args, python, runs, staged):
                self.assertEqual(args.assets_dir, expected)
                self.assertTrue(staged.is_relative_to(self.root / "evaluation/runs"))
                self.assertEqual(Path.home(), staged.parent)
                for key in keys:
                    self.assertEqual(Path(os.environ[key]), staged.parent)
                raise RuntimeError("stop before packaging")

            argv = ["build-pdf-component.py", "--python", builder.sys.executable, *extra]
            with self.subTest(extra=extra), patch.object(builder, "ROOT", self.root), \
                    patch.object(builder.sys, "argv", argv), patch.object(builder.sys, "platform", "win32"), \
                    patch.object(builder.sys, "version_info", (3, 13)), patch.object(platform, "machine", return_value="AMD64"), \
                    patch.object(builder, "build_component", side_effect=observe):
                with self.assertRaisesRegex(RuntimeError, "stop before packaging"):
                    builder.main()
                self.assertEqual({key: os.environ.get(key) for key in keys}, before)
                self.assertEqual(list((self.root / "evaluation/runs").iterdir()), [])

    def test_component_output_never_overlaps_wheels_assets_or_runtime(self):
        old = self.root / f"pdf-component-build-{builder.VERSION}" / "wheels"
        old.mkdir(parents=True)
        marker = old / "babeldoc-source.zip"
        marker.write_bytes(b"retained")
        inputs = [self.source, old, self.root / "venv/Scripts/python.exe"]
        target = builder.component_output(self.root, *inputs)
        self.assertEqual(target, self.root / f"distribution-{builder.VERSION}/components")
        for index in range(len(inputs)):
            paths = inputs.copy()
            paths[index] = target / "nested"
            with self.subTest(index=index), self.assertRaisesRegex(RuntimeError, "Keep build inputs"):
                builder.component_output(self.root, *paths)
        self.assertEqual(marker.read_bytes(), b"retained")

    def test_interpreter_mismatch_still_fails_before_temporary_build_or_asset_access(self):
        args = ["build-pdf-component.py", "--python", str(self.root / "another-python"),
                "--assets-dir", str(self.source)]
        with patch.object(builder.sys, "argv", args), patch.object(builder, "build_component") as build, \
                patch.object(tempfile, "TemporaryDirectory") as temporary:
            with self.assertRaisesRegex(RuntimeError, "interpreter running this script"):
                builder.main()
            temporary.assert_not_called()
            build.assert_not_called()


class PackageMetadataTests(unittest.TestCase):
    def test_portable_sboms_preserve_nested_refs_and_update_wheel_records(self):
        root = "path+file:///D:/private/build/source/rust/p2_bridge#bridge@0.1.0"
        target = root + " bin-target-0"
        vendor = "path+file:///D:/private/build/source/rust/vendor/lopdf#0.45.0"
        purl = "pkg:cargo/bridge@0.1.0?download_url=file:///D:/private/build&arch=x86_64#src/lib.rs"
        original = json.dumps({
            "metadata": {"component": {"bom-ref": root, "components": [{"bom-ref": target, "purl": purl}]}},
            "components": [{"bom-ref": vendor, "purl": r"pkg:cargo/lopdf@0.45.0?download_url=file://..\vendor\lopdf"},
                           {"bom-ref": "library", "licenses": [{"license": {"id": "MIT"}}]}],
            "dependencies": [{"ref": root, "dependsOn": [target, vendor]}, {"ref": vendor, "dependsOn": ["library"]}],
        })
        with tempfile.TemporaryDirectory() as folder:
            stage = Path(folder)
            dist = stage / "_internal" / "babeldoc.dist-info"
            top = stage / "sboms" / "bridge.json"
            embedded = dist / "sboms" / "bridge.json"
            for path in (top, embedded):
                path.parent.mkdir(parents=True)
                path.write_text(original, encoding="utf-8")
            (dist / "direct_url.json").write_text('{"url":"file:///D:/private/wheel.whl"}')
            (dist / "uv_cache.json").write_text('{"directories":["D:/private/build"]}')
            (dist / "RECORD").write_text(
                "babeldoc.dist-info/sboms/bridge.json,sha256=original,100\n"
                "babeldoc.dist-info/uv_cache.json,,\nbabeldoc.dist-info/direct_url.json,,\n"
                "babeldoc.dist-info/LICENSE,sha256=unchanged,120\n")
            builder.prepare_package_metadata(stage)
            raw = embedded.read_bytes()
            self.assertEqual(raw, top.read_bytes())
            self.assertNotIn(b"file:", raw)
            self.assertNotIn(b"private", raw)
            bom = json.loads(raw)
            component = bom["metadata"]["component"]
            nested = component["components"][0]
            fork, external = bom["components"]
            self.assertEqual(component["bom-ref"], "cargo-local:rust/p2_bridge#bridge@0.1.0")
            self.assertEqual(fork["bom-ref"], "cargo-local:rust/vendor/lopdf#0.45.0")
            self.assertEqual(nested["purl"], "pkg:cargo/bridge@0.1.0?arch=x86_64#src/lib.rs")
            self.assertEqual(external["licenses"], [{"license": {"id": "MIT"}}])
            self.assertEqual(bom["dependencies"], [
                {"ref": component["bom-ref"], "dependsOn": [nested["bom-ref"], fork["bom-ref"]]},
                {"ref": fork["bom-ref"], "dependsOn": ["library"]},
            ])
            self.assertFalse((dist / "direct_url.json").exists())
            self.assertFalse((dist / "uv_cache.json").exists())
            digest = base64.urlsafe_b64encode(hashlib.sha256(raw).digest()).decode().rstrip("=")
            with (dist / "RECORD").open(encoding="utf-8", newline="") as file:
                self.assertEqual(list(csv.reader(file)), [
                    ["babeldoc.dist-info/sboms/bridge.json", "sha256=" + digest, str(len(raw))],
                    ["babeldoc.dist-info/LICENSE", "sha256=unchanged", "120"],
                ])

    def test_distinct_local_packages_must_not_collapse_to_the_same_reference(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sbom.json"
            path.write_text(json.dumps({"components": [
                {"bom-ref": f"path+file:///{root}/rust/vendor/fork#1.0.0"} for root in ("first", "second")
            ]}))
            with self.assertRaisesRegex(RuntimeError, "Ambiguous local Cargo reference"):
                builder.portable_sbom(path)


if __name__ == "__main__":
    unittest.main()
