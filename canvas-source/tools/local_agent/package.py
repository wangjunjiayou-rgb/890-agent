"""Versioned, hash-verified runtime payload; user sessions live outside this tree."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import platform
import threading

from .runtime import RUNTIME_VERSION

RUNTIME_DIRECTORY = f"tools/local_agent/vendor/codex/{RUNTIME_VERSION}/windows-x64"
RUNTIME_FILES = (
    "bin/codex-app-server.exe", "bin/codex-code-mode-host.exe", "codex-path/rg.exe",
    "codex-resources/codex-command-runner.exe", "codex-resources/codex-windows-sandbox-setup.exe",
    "codex-package.json", "LICENSE", "NOTICE", "integrity.json",
)
RELEASE_FILES = frozenset(f"{RUNTIME_DIRECTORY}/{name}" for name in RUNTIME_FILES)
_verified = {}
_lock = threading.Lock()


def runtime_executable(root, *, check_platform=True):
    filenames = RUNTIME_FILES
    executable = "bin/codex-app-server.exe"
    directory = Path(root).resolve() / RUNTIME_DIRECTORY
    if os.environ.get("AGENT890_CANVAS_WORKSPACE") and os.environ.get("AGENT890_CANVAS_ENGINE"):
        binary = Path(os.environ["AGENT890_CANVAS_ENGINE"])
        if not binary.is_absolute() or not binary.is_file():
            raise RuntimeError("画布执行组件缺失，请重新安装对应芯片的版本。")
        directory = binary.parents[1].resolve()
        executable = "bin/" + ("codex-app-server.exe" if os.name == "nt" else "codex-app-server")
        filenames = tuple(path.relative_to(directory).as_posix() for path in directory.rglob("*") if path.is_file())
    elif check_platform and (os.name != "nt" or platform.machine().lower() not in {"amd64", "x86_64"}):
        raise RuntimeError("本地执行组件目前支持 Windows 64 位；当前系统可继续使用原有对话。")
    try:
        manifest = json.loads((directory / "integrity.json").read_text(encoding="utf-8"))
        if manifest.get("version") != RUNTIME_VERSION:
            raise ValueError("version")
        expected = set(filenames) - {"integrity.json"}
        if set(manifest.get("files", {})) != expected:
            raise ValueError("files")
        signature = tuple((name, (directory / name).stat().st_size,
                           (directory / name).stat().st_mtime_ns) for name in sorted(filenames))
        with _lock:
            if _verified.get(str(directory)) != signature:
                for name, record in manifest["files"].items():
                    path = directory / name
                    if path.is_symlink() or not path.resolve().is_relative_to(directory.resolve()):
                        raise ValueError("path")
                    digest = hashlib.sha256()
                    with path.open("rb") as stream:
                        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                            digest.update(chunk)
                    if path.stat().st_size != record["size"] or digest.hexdigest() != record["sha256"]:
                        raise ValueError("hash")
                _verified[str(directory)] = signature
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise RuntimeError("本地执行组件缺失或校验失败，请重新安装完整工作台。") from exc
    return directory / executable
