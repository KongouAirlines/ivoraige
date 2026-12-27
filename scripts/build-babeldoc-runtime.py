# SPDX-License-Identifier: AGPL-3.0-only
"""Build the versioned BabelDOC source bridge, never a replacement PDF pipeline."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
import tempfile
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = "https://github.com/funstory-ai/BabelDOC.git"
REVISION = "d922e2b0c5a353bde8731921eb442c07ae75849d"
VERSION = "0.7.1+ivoraige.3"
PATCH = ROOT / "sidecars/babeldoc/patches/0.7.1/source-bridge-layout-fit-v1.patch"


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def output(args, **kwargs):
    return subprocess.check_output(args, encoding="utf-8", **kwargs).strip()


def isolated_source(cache: Path, destination: Path) -> Path:
    """Use Git objects only; never build cache worktree extras or its config/hooks."""
    if output(["git", "rev-parse", "HEAD"], cwd=cache) != REVISION:
        raise RuntimeError("Source checkout differs from pinned official BabelDOC revision")
    run(["git", "clone", "--no-hardlinks", "--no-checkout", "--config", "core.autocrlf=false",
         str(cache), str(destination)])
    run(["git", "checkout", "--detach", REVISION], cwd=destination)
    run(["git", "apply", "--index", "--check", str(PATCH)], cwd=destination)
    run(["git", "apply", "--index", str(PATCH)], cwd=destination)
    if subprocess.check_output(["git", "diff", "--binary", "HEAD"], cwd=destination) != PATCH.read_bytes():
        raise RuntimeError("Isolated source differs from the exact bridge patch")
    return destination


def archive_source(source: Path, archive: Path) -> None:
    """Capture the applied patch from the index, before any build generators run."""
    tree = output(["git", "write-tree"], cwd=source)
    run(["git", "archive", "--format=zip", "--output", str(archive), tree, "--",
         "LICENSE", "README.md", "pyproject.toml", "babeldoc", "rust", "scripts"], cwd=source)


def windows_build_env(source: Path, work: Path, env: dict[str, str]) -> None:
    """Supply the upstream generator and libpng with the active Python and locked zlib."""
    import venv

    # All three upstream build.rs generators invoke python3 by name. Windows
    # often only provides python.exe and a Store alias for python3.exe.
    launcher = work / "generator"
    venv.create(launcher, with_pip=False)
    scripts = launcher / "Scripts"
    (scripts / "python.exe").replace(scripts / "python3.exe")
    env["PATH"] = str(scripts) + os.pathsep + env["PATH"]

    # freetype-sys 0.23 looks for a sibling zlib.h absent from the published
    # crate. Use the very libz-sys resolved by this Cargo.lock, not a system SDK.
    packages = json.loads(output([
        "cargo", "metadata", "--locked", "--format-version", "1",
        "--manifest-path", "rust/p2_bridge/Cargo.toml",
    ], cwd=source, env=env))["packages"]
    zlib, = [Path(p["manifest_path"]).parent / "src/zlib"
             for p in packages if p["name"] == "libz-sys"]
    if not (zlib / "zlib.h").is_file():
        raise RuntimeError("Missing zlib.h in the locked libz-sys crate")
    env["INCLUDE"] = os.pathsep.join(filter(None, (str(zlib), env.get("INCLUDE"))))

    # Keep registry and generated-code paths out of Rust panic locations.
    # Cargo's encoded form keeps spaces in checkout names intact.
    flags = env.get("CARGO_ENCODED_RUSTFLAGS", "\x1f".join(env.get("RUSTFLAGS", "").split()))
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(filter(None, (
        flags, f"--remap-path-prefix={work.parent}=/babeldoc-build",
        f"--remap-path-prefix={zlib.parents[2]}=/cargo-registry",
    )))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, default=ROOT / "evaluation/runs/babeldoc-runtime-0.7.1")
    args = parser.parse_args()
    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    if importlib.metadata.version("maturin") != "1.15.0":
        raise RuntimeError("Install maturin==1.15.0 in the build environment")
    rust = output(["rustc", "--version"])
    if not rust.startswith("rustc 1.99.1 "):
        raise RuntimeError(f"Rust 1.99.1 required for this build recipe; found {rust}")
    source = work / "source"
    if not source.exists():
        run(["git", "clone", "--depth", "1", "--branch", "v0.7.1", UPSTREAM, str(source)])
    patch = PATCH.read_bytes()
    wheels = work / "wheels"
    wheels.mkdir(exist_ok=True)
    # Preserve the caller's source cache. Only the pinned Git tree enters the build.
    # Cargo products are kept separately and are never copied into the source tree.
    env = {**os.environ, "CARGO_TARGET_DIR": str(work / "target")}
    with tempfile.TemporaryDirectory(prefix="build-0.7.1-", dir=work) as directory:
        clean = isolated_source(source, Path(directory) / "source")
        stage = Path(directory) / "out"
        stage.mkdir()
        archive = stage / "babeldoc-source.zip"
        archive_source(clean, archive)
        if sys.platform == "win32":
            windows_build_env(clean, Path(directory), env)
        run([sys.executable, "-m", "maturin", "build", "--locked", "--release",
             "--manifest-path", str(clean / "rust/p2_bridge/Cargo.toml"),
             "--interpreter", sys.executable, "--out", str(stage)], cwd=clean, env=env)
        matches = list(stage.glob(f"babeldoc-{VERSION}-*.whl"))
        if len(matches) != 1:
            raise RuntimeError(f"Expected exactly one {VERSION} wheel in {stage}")
        wheel = matches[0]
        evidence = {"version": VERSION, "upstreamVersion": "0.7.1", "upstream": UPSTREAM,
            "revision": REVISION, "sourceBridgeVersion": 1, "rust": rust, "maturin": "1.15.0",
            "layoutFitPolicy": "fit-box-v1", "underscoreLinePolicy": "ascii-alnum-base-v1",
            "patchSha256": hashlib.sha256(patch).hexdigest(), "wheel": wheel.name,
            "wheelSha256": hashlib.sha256(wheel.read_bytes()).hexdigest(),
            "sourceArchive": archive.name, "sourceSha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
            "parserResourceLimits": "upstream defaults unchanged", "binaryReleaseValidated": False,
            "sourceIsolation": "fresh clone of pinned Git objects; cache worktree excluded"}
        provenance = stage / "build-provenance.json"
        provenance.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")
        # Only publish completed builds, with the matching provenance last.
        for artifact in (wheel, archive, provenance):
            artifact.replace(wheels / artifact.name)
    print(wheels / wheel.name)


if __name__ == "__main__":
    main()
