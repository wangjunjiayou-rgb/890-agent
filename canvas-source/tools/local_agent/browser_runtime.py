"""Locked browser component. Profiles and sessions never live in the package."""
from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
import threading

VERSION = "0.0.83"
NODE_VERSION = "24.15.0"
PLAYWRIGHT_VERSION = "1.64.0-alpha-1790635538000"
DIRECTORY = f"tools/local_agent/vendor/browser/{VERSION}/windows-x64"
_verified = {}
_lock = threading.Lock()


def page_boundary(offset, before, error):
    if type(offset) is not int or not 0 <= offset <= 2147483647:
        raise ValueError(error)
    if before is None:
        return None
    if offset or not isinstance(before, str) or not re.fullmatch(r"[0-9]{1,19}:[1-9][0-9]{0,18}", before):
        raise ValueError(error)
    key = tuple(map(int, before.split(":")))
    if max(key) > 2**63-1:
        raise ValueError(error)
    return key


def plain_path(path):
    path = Path(path).absolute()
    for item in (path, *path.parents):
        if item.is_symlink() or (item.exists() and getattr(item.stat(), "st_file_attributes", 0) & 0x400):
            raise ValueError("浏览器组件和会话目录不能使用链接或重解析目录。")
    return path


def runtime(root):
    directory = plain_path(Path(root) / DIRECTORY)
    try:
        manifest = json.loads((directory / "integrity.json").read_text(encoding="utf-8"))
        if manifest.get("version") != VERSION or manifest.get("node_version") != NODE_VERSION:
            raise ValueError()
        files = manifest["files"]
        if not {"node.exe", "node_modules/@playwright/mcp/cli.js", "node_modules/playwright/package.json",
                "node_modules/playwright-core/package.json"}.issubset(files):
            raise ValueError()
        actual = {p.relative_to(directory).as_posix() for p in directory.rglob("*") if p.is_file()}
        if actual != set(files) | {"integrity.json"}:
            raise ValueError()
        signature = tuple((name, (directory / name).stat().st_size, (directory / name).stat().st_mtime_ns)
                          for name in sorted(files))
        with _lock:
            if _verified.get(str(directory)) != signature:
                for name, info in files.items():
                    path = plain_path(directory / name)
                    if not path.resolve().is_relative_to(directory.resolve()):
                        raise ValueError()
                    digest = hashlib.sha256(path.read_bytes()).hexdigest()
                    if digest != info["sha256"] or path.stat().st_size != info["size"]:
                        raise ValueError()
                _verified[str(directory)] = signature
        return directory / "node.exe", directory / "node_modules/@playwright/mcp/cli.js"
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise ValueError("浏览器组件缺失或校验失败，请安装包含浏览器组件的完整工作台。") from exc


def browser_executable():
    candidates = []
    for env in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        base = os.environ.get(env)
        if base:
            candidates.extend((Path(base) / "Microsoft/Edge/Application/msedge.exe",
                               Path(base) / "Google/Chrome/Application/chrome.exe"))
    for path in candidates:
        if path.is_file():
            return plain_path(path)
    raise ValueError("未找到本机 Microsoft Edge 或 Google Chrome，请先安装其中一种浏览器。")


def availability(root):
    try:
        runtime(root)
        browser = browser_executable()
        return {"available": True, "browser": "Edge" if browser.name == "msedge.exe" else "Chrome",
                "runtime_version": VERSION, "isolated_profile": True}
    except ValueError as exc:
        return {"available": False, "reason": str(exc), "runtime_version": VERSION, "isolated_profile": True}
