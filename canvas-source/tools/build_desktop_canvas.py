"""Freeze the canvas service for the current OS, using only source-controlled resource files."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

ENGINE_VERSION = "0.157.1"
ARCHIVES = {
    ("Windows", "amd64"): ("x86_64-pc-windows-msvc", "7ca926f4fc443c0ead83109314e9a97bf43d2da276be147f1919a4b5e62dfa8b"),
    ("Darwin", "arm64"): ("aarch64-apple-darwin", "9a6033c9fe30260e71d784d003ad1e2de2a55c93e24a24856e8433029a3f811a"),
    ("Darwin", "x86_64"): ("x86_64-apple-darwin", "28132b854061a4e42464891e18c6e5c99d29eb1a5dacbaef876b97ad3bb6e65c"),
}

def sha(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()

def prepare_engine(root, stage, dest):
    system = platform.system()
    target, expected = ARCHIVES[system, platform.machine().lower()]
    if system == "Windows":
        existing = root / "tools/local_agent/vendor/codex" / ENGINE_VERSION / "windows-x64"
        if (existing / "integrity.json").is_file():
            manifest = json.loads((existing / "integrity.json").read_bytes())
            if manifest["archive_sha256"] != expected:
                raise ValueError("Unexpected local canvas engine archive")
            dest.mkdir()
            for name, record in manifest["files"].items():
                src = existing / name
                if not src.resolve().is_relative_to(existing.resolve()) or sha(src) != record["sha256"]:
                    raise ValueError("Canvas engine integrity check failed")
                (dest / name).parent.mkdir(exist_ok=True, parents=True)
                shutil.copy2(src, dest / name)
            shutil.copy2(existing / "integrity.json", dest)
            return
    filename = f"codex-app-server-package-{target}.tar.gz"
    archive = stage / filename
    urllib.request.urlretrieve(f"https://github.com/openai/codex/releases/download/rust-v{ENGINE_VERSION}/{filename}", archive)
    if sha(archive) != expected:
        raise ValueError("Canvas engine archive checksum mismatch")
    unpacked = stage / "engine"
    with tarfile.open(archive) as bundle:
        bundle.extractall(unpacked, filter="data")
    binary = "codex-app-server" + (".exe" if system == "Windows" else "")
    found = list(unpacked.glob("**/bin/" + binary))
    if len(found) != 1:
        raise ValueError("Canvas engine executable missing")
    shutil.copytree(found[0].parents[1], dest)
    entries = {p.relative_to(dest).as_posix(): {"size": p.stat().st_size, "sha256": sha(p)}
               for p in dest.rglob("*") if p.is_file() and p.name != "integrity.json"}
    (dest / "integrity.json").write_text(json.dumps({"version": ENGINE_VERSION, "files": entries}), encoding="utf8")

def build(output):
    root = Path(__file__).resolve().parents[1]
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="890-canvas-build-") as scratch:
        stage = Path(scratch)
        cmd = [sys.executable, "-m", "PyInstaller", "--clean", "--noconfirm", "--noupx", "--onedir",
               "--log-level", "WARN", "--name", "890-canvas", "--distpath", str(output),
               "--workpath", str(stage / "work"), "--specpath", str(stage), "--paths", str(root),
               "--collect-submodules", "uvicorn", "--collect-submodules", "websockets",
               "--add-data", str(root / "static") + os.pathsep + "static",
               "--add-data", str(root / "tools/local_agent/model_catalog_0_157_1.json") + os.pathsep + "tools/local_agent"]
        for name in ("remote_host_files/remote_file_helper.py", "remote_host_files/wsl_selection_worker.py",
                     "remote_host_files/wsl_chat_worker.py", "remote_host_files/wsl_terminal_worker.py", "browser_region.js"):
            resource = Path("tools/local_agent") / name
            cmd.extend(["--add-data", str(root / resource) + os.pathsep + resource.parent.as_posix()])
        subprocess.run([*cmd, str(root / "tools/desktop_canvas.py")], cwd=root, check=True)
        prepare_engine(root, stage, output / "890-canvas/canvas-engine")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output.resolve())

