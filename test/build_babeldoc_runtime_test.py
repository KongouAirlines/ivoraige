"""Build source isolation, without Rust, downloads, models or a real upstream clone."""
import importlib.util
import os
import sys
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("babeldoc_build", Path(__file__).parents[1] / "scripts/build-babeldoc-runtime.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
component_spec = importlib.util.spec_from_file_location("pdf_component_build", Path(__file__).parents[1] / "scripts/build-pdf-component.py")
component_builder = importlib.util.module_from_spec(component_spec)
component_spec.loader.exec_module(component_builder)


class FrozenDependencyTests(unittest.TestCase):
    def test_source_runtime_and_component_agree_on_locked_dependencies_and_policies(self):
        root = Path(__file__).parents[1]
        spec = importlib.util.spec_from_file_location("pdf_source_runtime", root / "sidecars/babeldoc/server.py")
        runtime = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(runtime)
        lock = dict(line.split("==", 1) for line in
                    (root / "sidecars/babeldoc/requirements.lock").read_text(encoding="utf-8").splitlines()
                    if line and not line.startswith("#"))
        for name, source, packaged in (
            ("babeldoc", runtime.ENGINE_VERSION, component_builder.COMPONENT_VERSION),
            ("pymupdf", runtime.PYMUPDF_VERSION, component_builder.PYMUPDF_VERSION),
            ("pillow", runtime.PILLOW_VERSION, component_builder.PILLOW_VERSION),
        ):
            with self.subTest(dependency=name):
                self.assertEqual(source, packaged)
                self.assertEqual(source, lock[name])
        self.assertEqual(runtime.ENGINE_VERSION, builder.VERSION)
        self.assertEqual(runtime.LAYOUT_FIT_POLICY, component_builder.LAYOUT_FIT_POLICY)
        self.assertEqual(runtime.UNDERSCORE_LINE_POLICY, component_builder.UNDERSCORE_LINE_POLICY)

    def test_frozen_probe_rejects_old_distribution_even_with_current_policy_claims(self):
        import json
        versions = {"python": "3.13.5", "pymupdf": component_builder.PYMUPDF_VERSION,
                    "pillow": component_builder.PILLOW_VERSION, "sourceBridge": 1,
                    "layoutFitPolicy": component_builder.LAYOUT_FIT_POLICY,
                    "underscoreLinePolicy": component_builder.UNDERSCORE_LINE_POLICY}
        for version in ("0.6.4", "0.7.1", "0.7.1+ivoraige.1", "0.7.1+ivoraige.2"):
            with self.subTest(version=version), patch.object(component_builder.subprocess, "run",
                    return_value=subprocess.CompletedProcess([], 0, json.dumps({**versions, "babeldoc": version}), "")):
                with self.assertRaisesRegex(RuntimeError, "Unexpected frozen runtime"):
                    component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path("."))

    def test_frozen_probe_cannot_inherit_python_paths_or_user_cache(self):
        import json
        versions = {"python": "3.13.5", "babeldoc": component_builder.COMPONENT_VERSION,
                    "pymupdf": component_builder.PYMUPDF_VERSION, "pillow": component_builder.PILLOW_VERSION,
                    "sourceBridge": 1, "layoutFitPolicy": component_builder.LAYOUT_FIT_POLICY,
                    "underscoreLinePolicy": component_builder.UNDERSCORE_LINE_POLICY}
        homes = []
        def probe(command, **options):
            env = options["env"]
            self.assertNotIn("PYTHONHOME", env)
            self.assertNotIn("PYTHONPATH", env)
            self.assertEqual(env["PYTHONNOUSERSITE"], "1")
            self.assertEqual(env["HOME"], env["USERPROFILE"])
            home = Path(env["HOME"])
            self.assertTrue(home.is_dir())
            self.assertEqual(list(home.iterdir()), [])
            homes.append(home)
            self.assertTrue(options["check"])
            self.assertEqual(options["timeout"], 120)
            return subprocess.CompletedProcess(command, 0, json.dumps(versions), "")
        with tempfile.TemporaryDirectory() as directory, patch.dict(component_builder.os.environ,
                {"PYTHONHOME": "foreign-python", "PYTHONPATH": "foreign-packages", "HOME": "foreign-home",
                 "USERPROFILE": "foreign-profile", "PYTHONNOUSERSITE": "0"}), \
                patch.object(component_builder.subprocess, "run", side_effect=probe):
            self.assertEqual(component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path(directory)), versions)
            self.assertEqual(component_builder.os.environ["PYTHONHOME"], "foreign-python")
            self.assertEqual(component_builder.os.environ["PYTHONPATH"], "foreign-packages")
            self.assertEqual(component_builder.os.environ["HOME"], "foreign-home")
            self.assertTrue(all(not home.exists() for home in homes))

    def test_frozen_probe_checks_pillow_instead_of_trusting_host(self):
        import json
        versions = {"python": "3.13.5", "babeldoc": component_builder.COMPONENT_VERSION,
                    "pymupdf": component_builder.PYMUPDF_VERSION, "pillow": "13.0.0",
                    "sourceBridge": 1, "layoutFitPolicy": component_builder.LAYOUT_FIT_POLICY,
                    "underscoreLinePolicy": component_builder.UNDERSCORE_LINE_POLICY}
        for pillow in ("12.3.0", "13.0.0"):
            with self.subTest(pillow=pillow):
                reported = {**versions, "pillow": pillow}
                result = subprocess.CompletedProcess([], 0, json.dumps(reported), "")
                with patch.object(component_builder.subprocess, "run", return_value=result) as run:
                    if pillow == "13.0.0":
                        self.assertEqual(component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path(".")), reported)
                    else:
                        with self.assertRaisesRegex(RuntimeError, "rebuild without --reuse-pyinstaller-build"):
                            component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path("."))
                    self.assertEqual(run.call_args.args[0], ["sidecar.exe", "--runtime-versions"])
                    self.assertEqual(run.call_args.kwargs["input"], "")

    def test_frozen_probe_rejects_missing_or_stale_native_policies(self):
        import json
        versions = {"python": "3.13.5", "babeldoc": component_builder.COMPONENT_VERSION,
                    "pymupdf": component_builder.PYMUPDF_VERSION, "pillow": "13.0.0",
                    "sourceBridge": 1, "layoutFitPolicy": "fit-box-v1",
                    "underscoreLinePolicy": "ascii-alnum-base-v1"}
        for key, stale in (("sourceBridge", 0), ("layoutFitPolicy", "fit-box-v0"),
                           ("underscoreLinePolicy", "ascii-base-v2")):
            for value in (None, stale):
                with self.subTest(key=key, value=value), patch.object(component_builder.subprocess, "run",
                        return_value=subprocess.CompletedProcess([], 0, json.dumps({**versions, key: value}), "")):
                    with self.assertRaisesRegex(RuntimeError, "Unexpected frozen runtime"):
                        component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path("."))

    def test_native_runtime_version_matches_the_full_lock(self):
        root = Path(__file__).parents[1]
        lock = (root / "sidecars/babeldoc/requirements.lock").read_text(encoding="utf-8").splitlines()
        self.assertEqual(component_builder.COMPONENT_VERSION, builder.VERSION)
        self.assertIn(f"babeldoc=={builder.VERSION}", lock)
        self.assertIn('version = "' + builder.VERSION + '"', builder.PATCH.read_text(encoding="utf-8"))

    def test_native_runtime_version_does_not_depend_on_windows_locale(self):
        # Emulate the Windows ANSI default even on UTF-8 development hosts.
        with patch("io.text_encoding",
                   side_effect=lambda encoding, *args: "cp1252" if encoding is None else encoding):
            self.test_native_runtime_version_matches_the_full_lock()

    def test_legacy_frozen_output_cannot_masquerade_as_upgraded_runtime(self):
        for stdout in ("", "[]", "{}", '{"pillow":"13.0.0"}'):
            with self.subTest(stdout=stdout), patch.object(component_builder.subprocess, "run",
                    return_value=subprocess.CompletedProcess([], 0, stdout, "")):
                with self.assertRaisesRegex(RuntimeError, "rebuild without --reuse-pyinstaller-build"):
                    component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path("."))

    def test_active_lock_pins_fixed_pillow(self):
        root = Path(__file__).parents[1]
        self.assertIn("pillow==13.0.0", (root / "sidecars/babeldoc/requirements.lock").read_text(encoding="utf-8").splitlines())
        self.assertEqual(component_builder.PILLOW_VERSION, "13.0.0")

    def test_frozen_probe_requires_the_python_313_baseline(self):
        import json
        versions = {"babeldoc": component_builder.COMPONENT_VERSION,
                    "pymupdf": component_builder.PYMUPDF_VERSION, "pillow": "13.0.0",
                    "sourceBridge": 1, "layoutFitPolicy": component_builder.LAYOUT_FIT_POLICY,
                    "underscoreLinePolicy": component_builder.UNDERSCORE_LINE_POLICY}
        for python in (None, "3.12.14", "3.14.0", "3.13.5"):
            with self.subTest(python=python), patch.object(component_builder.subprocess, "run",
                    return_value=subprocess.CompletedProcess([], 0, json.dumps({**versions, "python": python}), "")):
                if python == "3.13.5":
                    self.assertEqual(component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path("."))["python"], python)
                else:
                    with self.assertRaisesRegex(RuntimeError, "Unexpected frozen runtime"):
                        component_builder.frozen_runtime_versions(Path("sidecar.exe"), Path("."))

    def test_component_build_rejects_another_python_before_packaging(self):
        with patch.object(component_builder.sys, "argv", ["build", "--python", component_builder.sys.executable]), \
                patch.object(component_builder.sys, "version_info", (3, 12, 14)):
            with self.assertRaisesRegex(RuntimeError, "Python 3.13 required"):
                component_builder.main()


class SourceIsolationTests(unittest.TestCase):
    def test_archive_uses_only_patched_index_and_survives_a_failed_rebuild(self):
        import hashlib
        import json
        import zipfile

        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary)
            source = work / "source"
            source.mkdir()
            subprocess.run(["git", "init", "-q"], cwd=source, check=True)
            subprocess.run(["git", "config", "core.autocrlf", "false"], cwd=source, check=True)
            names = {"LICENSE", "README.md", "pyproject.toml", "babeldoc/main.py",
                     "rust/Cargo.lock", "scripts/generate.py"}
            for name in names | {"examples/demo.pdf", ".github/check.yml", "extra.txt"}:
                path = source / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(b"original\n")
            subprocess.run(["git", "add", "-f", "."], cwd=source, check=True)
            patch_file = work / "bridge.patch"
            patch_file.write_bytes(b"--- a/babeldoc/main.py\n+++ b/babeldoc/main.py\n@@ -1 +1 @@\n-original\n+patched\n")
            subprocess.run(["git", "apply", "--index", str(patch_file)], cwd=source, check=True)
            (source / "babeldoc/main.py").write_bytes(b"unstaged")
            (source / "babeldoc/cache.pyc").write_bytes(b"untracked")

            output, run = builder.output, builder.run
            def command_output(args, **kwargs):
                return "rustc 1.99.1 (fixture)" if args[0] == "rustc" else output(args, **kwargs)

            def build(args, **kwargs):
                if args[0] == "git":
                    return run(args, **kwargs)
                self.assertEqual(args[1:4], ["-m", "maturin", "build"])
                wheel = Path(args[args.index("--out") + 1]) / f"babeldoc-{builder.VERSION}-fixture.whl"
                wheel.write_bytes(payload)
                if payload == b"partial":
                    raise RuntimeError("simulated build failure")

            with patch.object(sys, "argv", ["build", "--work", str(work)]), \
                    patch.object(builder.importlib.metadata, "version", return_value="1.15.0"), \
                    patch.object(builder, "PATCH", patch_file), patch.object(builder, "windows_build_env"), \
                    patch.object(builder, "isolated_source", return_value=source), \
                    patch.object(builder, "output", command_output), patch.object(builder, "run", build):
                payload = b"wheel"
                builder.main()
                wheels = work / "wheels"
                saved = {file.name: file.read_bytes() for file in wheels.iterdir()}
                evidence = json.loads(saved["build-provenance.json"])
                self.assertEqual(evidence["sourceArchive"], "babeldoc-source.zip")
                self.assertEqual(evidence["sourceSha256"], hashlib.sha256(saved["babeldoc-source.zip"]).hexdigest())
                self.assertEqual(evidence["wheelSha256"], hashlib.sha256(payload).hexdigest())
                self.assertEqual(evidence["patchSha256"], hashlib.sha256(patch_file.read_bytes()).hexdigest())
                with zipfile.ZipFile(wheels / "babeldoc-source.zip") as archive:
                    self.assertEqual({name for name in archive.namelist() if not name.endswith("/")}, names)
                    self.assertEqual(archive.read("babeldoc/main.py"), b"patched\n")
                subprocess.run(["git", "add", "babeldoc/main.py"], cwd=source, check=True)
                payload = b"partial"
                with self.assertRaisesRegex(RuntimeError, "simulated build failure"):
                    builder.main()
                self.assertEqual(saved, {file.name: file.read_bytes() for file in wheels.iterdir()})

    @unittest.skipUnless(sys.platform == "win32", "Windows Python launcher")
    def test_windows_generators_use_temporary_python_and_locked_zlib(self):
        import json
        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary)
            source = work / "source"
            source.mkdir()
            package = work / "crates/libz-sys"
            header = package / "src/zlib/zlib.h"
            header.parent.mkdir(parents=True)
            header.touch()
            packages = [{"name": "libz-sys", "manifest_path": str(package / "Cargo.toml")}]
            env = dict(os.environ, INCLUDE="sdk", CARGO_ENCODED_RUSTFLAGS="--cfg=fixture")
            with patch.object(builder, "output", return_value=json.dumps({"packages": packages})) as metadata:
                builder.windows_build_env(source, work, env)
            self.assertIn("--locked", metadata.call_args.args[0])
            self.assertEqual(metadata.call_args.kwargs["cwd"], source)
            self.assertEqual(env["INCLUDE"].split(os.pathsep), [str(header.parent), "sdk"])
            self.assertEqual(env["CARGO_ENCODED_RUSTFLAGS"].split("\x1f"), [
                "--cfg=fixture", f"--remap-path-prefix={work.parent}=/babeldoc-build",
                f"--remap-path-prefix={package.parent}=/cargo-registry",
            ])
            launcher = Path(env["PATH"].split(os.pathsep)[0]) / "python3.exe"
            self.assertTrue(launcher.is_relative_to(work))
            version = subprocess.check_output([str(launcher), "-c", "import sys; print(sys.version)"],
                                              env=env, text=True)
            self.assertEqual(version.strip(), sys.version.strip())

    def test_cache_untracked_ignored_and_dirty_files_do_not_enter_build(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cache = root / "cache"
            cache.mkdir()
            def git(*args):
                return subprocess.check_output(["git", *args], cwd=cache, text=True).strip()
            git("init")
            git("config", "user.name", "Fixture")
            git("config", "user.email", "fixture@example.invalid")
            git("config", "core.autocrlf", "false")
            (cache / "source.py").write_text("original\n", encoding="utf-8", newline="\n")
            (cache / ".gitignore").write_text("ignored.py\n", encoding="utf-8")
            git("add", ".")
            git("-c", "commit.gpgsign=false", "commit", "-m", "original fixture")
            revision = git("rev-parse", "HEAD")
            (cache / "source.py").write_text("patched\n", encoding="utf-8", newline="\n")
            (cache / "added_test.py").write_text("new regression from recorded patch\n", encoding="utf-8", newline="\n")
            git("add", "-N", "added_test.py")
            patch_file = root / "bridge.patch"
            patch_file.write_bytes(subprocess.check_output(["git", "diff", "--binary", "HEAD"], cwd=cache))
            (cache / "source.py").write_text("unexpected worktree edit\n", encoding="utf-8")
            (cache / "added_test.py").write_text("dirty cache copy must not enter build\n", encoding="utf-8")
            (cache / ".cargo").mkdir()
            (cache / ".cargo/config.toml").write_text("# untracked build configuration\n", encoding="utf-8")
            (cache / "babeldoc").mkdir()
            (cache / "babeldoc/extra.py").write_text("untracked package input\n", encoding="utf-8")
            (cache / "ignored.py").write_text("ignored package input\n", encoding="utf-8")
            clean = root / "isolated"
            config = root / "gitconfig"
            config.write_text("[core]\n    autocrlf = true\n", encoding="utf-8")
            with patch.object(builder, "REVISION", revision), patch.object(builder, "PATCH", patch_file), \
                    patch.dict(os.environ, GIT_CONFIG_GLOBAL=str(config)):
                builder.isolated_source(cache, clean)
            self.assertEqual((clean / "source.py").read_bytes(), b"patched\n")
            self.assertEqual((clean / "source.py").read_text(), "patched\n")
            self.assertEqual((clean / "added_test.py").read_text(), "new regression from recorded patch\n")
            for name in (".cargo/config.toml", "babeldoc/extra.py", "ignored.py"):
                self.assertFalse((clean / name).exists(), name)
                self.assertTrue((cache / name).exists(), name)
            self.assertEqual((cache / "source.py").read_text(), "unexpected worktree edit\n")

    def test_other_head_is_rejected_without_creating_destination(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with patch.object(builder, "output", return_value="wrong"):
                with self.assertRaisesRegex(RuntimeError, "pinned official"):
                    builder.isolated_source(root, root / "build")
            self.assertFalse((root / "build").exists())


if __name__ == "__main__":
    unittest.main()
