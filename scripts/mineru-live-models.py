# SPDX-License-Identifier: MIT
"""Explicitly fetch and verify the pinned official ONNX files for a local test."""
import hashlib
import json
import sys
from pathlib import Path


def main():
    if len(sys.argv) != 3 or sys.argv[2] not in {"--download", "--verify"}:
        raise SystemExit("usage: mineru-live-models.py RUN_DIR --download|--verify")

    run = Path(sys.argv[1]).resolve()
    home = run / "mineru-home"
    inventory = Path(__file__).resolve().parents[1] / "plugins/mineru/windows-x64.lock.json"
    lock = json.loads(inventory.read_text(encoding="utf-8"))
    rows = lock["models"]
    model_dir = lock["engine"]["modelDirectory"]
    root = home / "models" / model_dir
    if sys.argv[2] == "--download":
        from huggingface_hub import snapshot_download

        snapshot_download(
            repo_id=f"opendatalab/{model_dir}",
            revision=lock["engine"]["modelRevision"],
            allow_patterns=[row["path"] for row in rows],
            local_dir=str(root),
            cache_dir=str(run / "cache"),
        )
    for row in rows:
        path = root / row["path"]
        if not path.is_file() or path.resolve() != path:
            raise ValueError("Pinned model file is missing or outside the local model directory")
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        if path.stat().st_size != row["size"] or digest.hexdigest() != row["sha256"]:
            raise ValueError("Pinned model file size or digest differs")
    print(f"Verified {len(rows)} pinned models from {model_dir}")


if __name__ == "__main__":
    main()
