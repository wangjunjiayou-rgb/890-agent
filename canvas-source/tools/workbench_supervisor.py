"""Local, durable update transactions and the workbench's quiet process launcher.

This module never imports main.py. An update runs from a private copy so replacing
the installation cannot replace the code responsible for finishing or undoing it.
"""

from __future__ import annotations

import argparse
import ast
import codecs
import hashlib
import importlib.util
import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from pathlib import Path

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    from .maintenance import MaintenanceCoordinator, atomic_json
except ImportError:
    from maintenance import MaintenanceCoordinator, atomic_json


TERMINAL_PHASES = {"completed", "rolled_back", "failed", "recovery_failed", "cancelled"}
PRE_STOP_PHASES = {"interrupting_tasks", "downloading", "validating", "waiting_for_tasks", "waiting_for_save", "backing_up"}
ROOT_FILES = {
    "main.py", "VERSION", "README.md", "MAC-使用说明.md", "Mac-启动服务.command",
    "Windows-启动服务.bat", "Windows-安装依赖.bat", "mac-安装依赖.sh", "mac-修复权限.command",
    "get-pip.py", "requirements.txt",
}
PREFIXES = ("static/", "CLI/", "tools/", "workflows/")
STATIC_REFERENCE = re.compile(r"/static/[A-Za-z0-9_./-]+\.(?:html|css|js|json|svg|png|jpe?g|webp|gif|woff2?|ttf)")
MUTATING_PHASES = {"stopping", "applying", "starting", "verifying", "rolling_back", "starting_previous"}
MESSAGES = {
    "interrupting_tasks": "正在停止当前生成并保留已有结果",
    "downloading": "正在下载更新", "validating": "正在检查更新文件",
    "waiting_for_tasks": "等待当前任务完成后自动更新", "waiting_for_save": "正在等待工作页面保存",
    "backing_up": "正在备份当前版本", "stopping": "正在准备切换到新版本",
    "applying": "正在安装更新", "starting": "正在启动新版本", "verifying": "正在确认新版本可用",
    "completed": "更新完成，页面即将自动刷新", "rolling_back": "更新未完成，正在恢复原版本",
    "starting_previous": "正在重新打开原版本", "rolled_back": "已恢复原版本，工作台可以继续使用",
    "failed": "更新未完成，当前版本保持可用", "recovery_failed": "自动恢复未完成，请查看错误详情",
    "cancelled": "已取消更新，当前版本保持可用",
}


class UpdateError(RuntimeError):
    pass


class UpdateBusy(UpdateError):
    pass


class UpdateCancelled(UpdateError):
    pass


class UpdateNotReady(UpdateError):
    pass


def read_json(path: Path, default=None):
    for attempt in range(4):
        try:
            return json.loads(path.read_text(encoding="utf-8-sig"))
        except FileNotFoundError:
            break
        except (OSError, ValueError):
            if attempt < 3:
                time.sleep(0.02 * (attempt + 1))
    return {} if default is None else default


def process_alive(pid: int) -> bool:
    if not pid:
        return False
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        kernel.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
        kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
        handle = kernel.OpenProcess(0x1000, False, int(pid))
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(int(pid), 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def windows_creation_identity(handle: int) -> str:
    import ctypes
    from ctypes import wintypes
    created, exited, kernel_time, user_time = (wintypes.FILETIME() for _ in range(4))
    get_times = ctypes.windll.kernel32.GetProcessTimes
    get_times.argtypes = (wintypes.HANDLE,) + (ctypes.POINTER(wintypes.FILETIME),) * 4
    if not get_times(int(handle), *(ctypes.byref(t) for t in (created, exited, kernel_time, user_time))):
        raise ctypes.WinError()
    ticks = (created.dwHighDateTime << 32) | created.dwLowDateTime
    # Existing console owners and upgrade records store the CIM JSON UTC millisecond date.
    return f"/Date({ticks // 10000 - 11644473600000})/"


def process_identity(pid: int) -> str:
    if not pid:
        return ""
    if os.name == "nt":
        import _winapi
        try:
            handle = _winapi.OpenProcess(0x1000 | _winapi.SYNCHRONIZE, False, pid)
            try:
                if _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT:
                    return windows_creation_identity(handle)
            finally:
                _winapi.CloseHandle(handle)
        except OSError:
            pass
        return ""
    if not process_alive(pid):
        return ""
    try:
        stat = Path(f"/proc/{pid}/stat")
        if stat.exists():
            return stat.read_text().rsplit(")", 1)[1].split()[19]
        return subprocess.check_output(["ps", "-p", str(pid), "-o", "lstart="], text=True, timeout=5).strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def allowed_file(relative: str) -> bool:
    if not isinstance(relative, str):
        return False
    relative = relative.replace("\\", "/")
    if not relative or any(part in {"", ".", ".."} for part in relative.split("/")) or ":" in relative:
        return False
    return relative in ROOT_FILES or relative.startswith(PREFIXES)


def safe_target(base: Path, relative: str) -> Path:
    if not allowed_file(relative):
        raise UpdateError(f"更新文件不在允许范围：{relative}")
    base = Path(base).resolve()
    target = (base / relative.replace("\\", "/")).resolve()
    if not target.is_relative_to(base):
        raise UpdateError(f"更新路径不安全：{relative}")
    return target


def digest_file(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def installed_release_id(base_dir: str) -> str:
    base = Path(base_dir)
    payload = read_json(base / "static" / "update-manifest.json")
    if payload.get("release_id"):
        return str(payload["release_id"])
    version = (base / "VERSION").read_bytes() if (base / "VERSION").is_file() else b""
    main = (base / "main.py").read_bytes() if (base / "main.py").is_file() else b""
    return hashlib.sha256(version + b"\0" + main).hexdigest()


def replace_file(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + ".update_tmp")
    try:
        if target.exists() and not os.access(target, os.W_OK):
            target.chmod(target.stat().st_mode | 0o200)
        shutil.copy2(source, temporary)
        if os.name == "nt" and target.exists() and target.stat().st_file_attributes & stat.FILE_ATTRIBUTE_HIDDEN:
            # Keep internal root files hidden when an update replaces their contents.
            import ctypes
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.SetFileAttributesW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32]
            kernel32.SetFileAttributesW.restype = ctypes.c_int
            attributes = temporary.stat().st_file_attributes | stat.FILE_ATTRIBUTE_HIDDEN
            if not kernel32.SetFileAttributesW(str(temporary), attributes):
                raise ctypes.WinError(ctypes.get_last_error())
        with temporary.open("r+b") as handle:
            os.fsync(handle.fileno())
        last_error = None
        for attempt in range(5):
            try:
                os.replace(temporary, target)
                return
            except PermissionError as error:
                last_error = error
                time.sleep(min(0.2 * (attempt + 1), 1))
        raise last_error
    finally:
        temporary.unlink(missing_ok=True)


def operation_directory(base_dir: str, operation_id: str) -> Path:
    if not re.fullmatch(r"[a-f0-9]{32}", operation_id or ""):
        raise UpdateError("无效的更新编号")
    return Path(base_dir).resolve() / "data" / "update_operations" / operation_id


def latest_status(base_dir: str, operation_id: str = "") -> dict:
    root = Path(base_dir).resolve() / "data" / "update_operations"
    if not operation_id:
        operation_id = str(read_json(root / "latest.json").get("operation_id") or "")
    if not operation_id:
        return {"phase": "idle", "operation_id": "", "message": "", "pending_tasks": [], "pending_task_count": 0}
    state = read_json(operation_directory(base_dir, operation_id) / "state.json")
    if not state:
        raise UpdateError("没有找到这次更新记录")
    return state


def acknowledge_ready(base_dir: str, operation_id: str, client_id: str, ready: bool, error: str = "", save_round: str = "") -> dict:
    directory = operation_directory(base_dir, operation_id)
    state = latest_status(base_dir, operation_id)
    if state.get("phase") != "waiting_for_save":
        raise UpdateError("当前更新尚未等待页面保存")
    if not client_id or client_id not in state.get("required_clients", []):
        raise UpdateError("当前页面不在本次保存列表中")
    if not save_round or save_round != state.get("save_round"):
        raise UpdateError("保存确认已过期，请重新保存当前页面")
    name = hashlib.sha256(client_id.encode("utf-8")).hexdigest()
    atomic_json(directory / "ready" / (name + ".json"), {
        "client_id": client_id, "ready": bool(ready), "error": str(error)[:500],
        "save_round": state.get("save_round"), "updated_at": time.time(),
    })
    ready_clients = read_ready_clients(directory, state)
    return {**state, "ready_clients": ready_clients}


def read_ready_clients(directory: Path, state: dict) -> list:
    ready = []
    for path in (directory / "ready").glob("*.json"):
        item = read_json(path)
        if item.get("ready") and item.get("save_round") == state.get("save_round"):
            ready.append(item.get("client_id"))
    return sorted(set(ready) & set(state.get("required_clients", [])))


def cancel_operation(base_dir: str, operation_id: str) -> dict:
    state = latest_status(base_dir, operation_id)
    if state.get("phase") not in PRE_STOP_PHASES:
        raise UpdateError("更新正在切换版本，请等待完成或自动恢复")
    atomic_json(operation_directory(base_dir, operation_id) / "cancel.json", {"cancel": True, "at": time.time()})
    return {**state, "cancel_requested": True}


def quiet_process_options() -> dict:
    if os.name == "nt":
        return {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
    return {"start_new_session": True}


def windows_process_snapshot(pid: int) -> dict:
    if os.name != "nt" or not pid:
        return {}
    command = (
        "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); "
        f"Get-CimInstance Win32_Process -Filter 'ProcessId = {int(pid)}' | "
        "Select-Object ProcessId,ParentProcessId,Name,CommandLine,CreationDate,ExecutablePath | ConvertTo-Json -Compress"
    )
    try:
        result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command],
                                capture_output=True, text=True, encoding="utf-8", timeout=5,
                                creationflags=subprocess.CREATE_NO_WINDOW, check=False)
        return json.loads(result.stdout) if result.returncode == 0 and result.stdout.strip() else {}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {}


def is_dedicated_launcher(snapshot: dict, base_dir: str) -> bool:
    if str(snapshot.get("Name") or "").lower() != "cmd.exe":
        return False
    parts = re.split(r"\s/[ck]\s+", str(snapshot.get("CommandLine") or ""), maxsplit=1, flags=re.I)
    if len(parts) != 2:
        return False
    command = re.sub(r"^call\s+", "", parts[1].strip(), flags=re.I).strip(' "')
    expected = Path(base_dir).resolve() / "Windows-启动服务.bat"
    if command.replace("/", "\\").casefold() == str(expected).replace("/", "\\").casefold():
        return True
    if os.name != "nt" or "~" not in command or any(char in command for char in '"&|<>^%!\r\n'):
        return False
    candidate = Path(command)
    if (not candidate.is_absolute() or not re.fullmatch("[A-Za-z]:", candidate.drive) or
            ".." in candidate.parts or candidate.name.casefold() != expected.name.casefold()):
        return False
    import ctypes
    expanded = ctypes.create_unicode_buffer(32768)
    count = ctypes.windll.kernel32.GetLongPathNameW(str(candidate.parent), expanded, len(expanded))
    return 0 < count < len(expanded) and Path(expanded.value) == expected.parent


def managed_legacy_launcher(base_dir: str) -> dict:
    if os.name != "nt":
        return {}
    parent = windows_process_snapshot(os.getppid())
    if os.environ.get("WORKBENCH_LAUNCHER_PID") == str(os.getppid()):
        parent = windows_process_snapshot(int(parent.get("ParentProcessId") or 0))
    if not is_dedicated_launcher(parent, base_dir):
        return {}
    return {"pid": int(parent["ProcessId"]), "created_at": str(parent.get("CreationDate") or "")}


def close_managed_launcher(plan: dict) -> None:
    expected = plan.get("legacy_launcher") or {}
    if os.name != "nt" or not expected.get("pid"):
        return
    owner = console_owner(plan["base_dir"], int(plan.get("port") or 890))
    if owner.get("shell_pid") == expected["pid"]:
        return
    current = windows_process_snapshot(int(expected["pid"]))
    if str(current.get("CreationDate") or "") != expected.get("created_at") or not is_dedicated_launcher(current, plan["base_dir"]):
        return
    subprocess.run(["taskkill", "/F", "/PID", str(expected["pid"])], stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   creationflags=subprocess.CREATE_NO_WINDOW, check=False, timeout=5)


def fetch_bytes(url: str, timeout: float = 60, *, local: bool = False, payload=None) -> bytes:
    if not url.startswith(("http://", "https://")):
        raise UpdateError("更新源地址不完整")
    headers = {"User-Agent": "890-Agent-Workbench-Updater", "Cache-Control": "no-cache"}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if local else urllib.request.build_opener()
    with opener.open(urllib.request.Request(url, data=data, headers=headers), timeout=timeout) as response:
        return response.read()


def normalize_manifest(payload: dict, required: list) -> tuple[list, bool]:
    entries = (payload.get("Data") or {}).get("Files") or payload.get("tree") or []
    strict = int(payload.get("schema_version") or 1) >= 2
    files = {}
    for item in entries:
        if not isinstance(item, dict) or (item.get("Type") or item.get("type")) != "blob":
            continue
        relative = str(item.get("Path") or item.get("path") or "").replace("\\", "/")
        if not allowed_file(relative):
            if strict:
                raise UpdateError(f"更新清单包含不允许的路径：{relative}")
            continue
        checksum = str(item.get("Sha256") or item.get("sha256") or "").lower()
        size = item.get("Size", item.get("size"))
        if strict and relative != "static/update-manifest.json":
            if not re.fullmatch(r"[a-f0-9]{64}", checksum) or not isinstance(size, int) or size < 0:
                raise UpdateError(f"更新清单缺少文件校验信息：{relative}")
        if relative in files:
            raise UpdateError(f"更新清单包含重复文件：{relative}")
        files[relative] = {"path": relative, "sha256": checksum, "size": size}
    missing = set(required) - files.keys()
    if missing:
        raise UpdateError("更新源缺少关键文件：" + "、".join(sorted(missing)))
    return sorted(files.values(), key=lambda item: item["path"]), strict


def registered_vendor_sources(staging: Path, entries: list) -> set:
    """A vendored distribution's pinned inventory defines its optional backends."""
    checksums = {item["path"]: item.get("sha256") for item in entries}
    sources = set()
    for path, checksum in checksums.items():
        if not checksum or not re.fullmatch(
            r"tools/local_agent/vendor/(?:plugin-python/[^/]+/runtime-registry|review-metadata/pyyaml/[^/]+/integrity)\.json", path
        ):
            continue
        registry = json.loads(safe_target(staging, path).read_bytes())
        base = path.rsplit("/", 1)[0]
        for name, record in registry["files"].items():
            member = base + "/" + name
            expected = record.get("sha256")
            if not expected or checksums.get(member) != expected:
                raise UpdateError(f"更新缺少组件声明文件或校验不符：{member}")
            if name.endswith(".py"):
                sources.add(member)
    return sources


def validate_package(staging: Path, entries: list, required: list) -> None:
    included = {item["path"] for item in entries}
    missing = set(required) - included
    if missing:
        raise UpdateError("更新源缺少关键文件：" + "、".join(sorted(missing)))
    vendor_sources = registered_vendor_sources(staging, entries)
    # Manifests can contain extension modules for a different Python or OS.
    extension_suffix = re.compile(r"\.(?:(?:cp\d+[\w-]*|cpython-\d+[\w-]*|abi3)\.)?(?:pyd|so)$")
    native_modules = {extension_suffix.sub("", name) for name in included if name.endswith((".pyd", ".so"))}
    for item in entries:
        path = safe_target(staging, item["path"])
        if not path.is_file():
            raise UpdateError(f"更新文件缺失：{item['path']}")
        if item.get("sha256") and digest_file(path) != item["sha256"]:
            raise UpdateError(f"更新文件校验失败：{item['path']}")
        if item.get("size") is not None and path.stat().st_size != item["size"]:
            raise UpdateError(f"更新文件大小不一致：{item['path']}")
        if path.suffix == ".py":
            source = path.read_text(encoding="utf-8-sig")
            tree = ast.parse(source, filename=item["path"])
            compile(tree, item["path"], "exec")
            for node in ast.walk(tree):
                modules = [alias.name for alias in node.names] if isinstance(node, ast.Import) else [node.module] if isinstance(node, ast.ImportFrom) and node.module and not node.level else []
                if isinstance(node, ast.ImportFrom) and node.module == "tools":
                    modules.extend("tools." + alias.name for alias in node.names)
                for module in modules:
                    if module.startswith("tools."):
                        dependency = module.replace(".", "/") + ".py"
                        package = module.replace(".", "/") + "/__init__.py"
                        if dependency not in included and package not in included:
                            raise UpdateError(f"更新缺少本地依赖：{item['path']} → {module}")
                if isinstance(node, ast.ImportFrom) and node.level and node.module:
                    parent = Path(item["path"]).parent
                    for _ in range(node.level - 1):
                        parent = parent.parent
                    dependency = parent.joinpath(*node.module.split(".")).as_posix()
                    if (dependency + ".py" not in included and dependency + "/__init__.py" not in included
                            and dependency not in native_modules and item["path"] not in vendor_sources):
                        raise UpdateError(f"更新缺少本地依赖：{item['path']} → {dependency}")
        if item["path"].startswith("static/") and path.suffix in {".html", ".css", ".js"}:
            text = path.read_text(encoding="utf-8-sig")
            missing_refs = {match.group(0).lstrip("/") for match in STATIC_REFERENCE.finditer(text)} - included
            if missing_refs:
                raise UpdateError(f"更新缺少页面资源：{item['path']} → {', '.join(sorted(missing_refs))}")


def validate_dependencies(staging: Path, python_executable: str) -> None:
    requirements = staging / "tools" / "setup" / "requirements.txt"
    if not requirements.is_file():
        # Older releases keep their dependency list at the package root.
        requirements = staging / "requirements.txt"
    if not requirements.is_file():
        return
    # Inspect distributions without importing the candidate app or changing the live environment.
    script = """import importlib.metadata as metadata, json, sys
try:
    from packaging.requirements import Requirement
except ImportError:
    from pip._vendor.packaging.requirements import Requirement
errors = []
for line in open(sys.argv[1], encoding='utf-8-sig'):
    line = line.strip()
    if not line or line.startswith('#'):
        continue
    try:
        requirement = Requirement(line)
        if requirement.marker and not requirement.marker.evaluate():
            continue
        installed = metadata.version(requirement.name)
        if requirement.specifier and installed not in requirement.specifier:
            errors.append(str(requirement))
    except Exception:
        errors.append(line)
print(json.dumps(errors))
"""
    result = subprocess.run([python_executable, "-B", "-c", script, str(requirements)],
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8",
                            timeout=30, **quiet_process_options())
    if result.returncode:
        raise UpdateError("无法检查运行环境，当前版本保持不变")
    missing = json.loads(result.stdout)
    if missing:
        raise UpdateError("更新所需组件尚未准备好，当前版本保持不变：" + "、".join(missing[:8]))


class RuntimeProcess:
    def __init__(self, plan: dict, fetch=fetch_bytes, sleep=time.sleep):
        self.plan, self.fetch, self.sleep = plan, fetch, sleep
        self.url = f"http://127.0.0.1:{int(plan['port'])}"
        self.child = None
        self.old_stopped = False

    def runtime_state(self) -> dict:
        return json.loads(self.fetch(self.url + "/api/update/runtime-state", timeout=5, local=True))

    def app_info(self) -> dict:
        return json.loads(self.fetch(self.url + "/api/app-info", timeout=5, local=True))

    def interrupt_tasks(self, operation_id: str) -> dict:
        state = self.runtime_state()
        if state.get("instance_id") != self.plan["previous_instance_id"] or int(state.get("pid") or 0) != self.plan["pid"]:
            raise UpdateError("当前服务已经变化，未中断其它服务的任务")
        result = json.loads(self.fetch(self.url + f"/api/update/operations/{operation_id}/interrupt", timeout=30, local=True,
                                      payload={"instance_id": self.plan["previous_instance_id"], "token": self.plan["control_token"]}))
        if (result.get("ok") is not True or result.get("operation_id") != operation_id
                or result.get("instance_id") != self.plan["previous_instance_id"] or int(result.get("pid") or 0) != self.plan["pid"]):
            raise UpdateError("未能确认任务中断结果，当前版本未替换")
        return result

    def stop(self, operation_id: str) -> None:
        state = self.runtime_state()
        if state.get("instance_id") != self.plan["previous_instance_id"] or int(state.get("pid") or 0) != self.plan["pid"]:
            raise UpdateError("当前服务已经变化，已停止更新以保护正在使用的版本")
        if state.get("pending_tasks"):
            raise UpdateNotReady("仍有任务正在执行，当前版本未停止")
        interrupting = self.plan.get("task_policy") == "interrupt"
        previous_identity = process_identity(self.plan["pid"]) if interrupting else ""
        try:
            response = self.fetch(self.url + f"/api/update/operations/{operation_id}/shutdown", timeout=5, local=True,
                                  payload={"instance_id": self.plan["previous_instance_id"], "token": self.plan["control_token"]})
        except urllib.error.HTTPError as error:
            if error.code == 409:
                raise UpdateNotReady("工作页面状态已变化，重新等待保存") from error
            raise
        shutdown = json.loads(response) if interrupting else {}
        deadline = time.monotonic() + (5 if interrupting else 45)
        while process_alive(self.plan["pid"]) and time.monotonic() < deadline:
            self.sleep(0.25)
        if interrupting and process_alive(self.plan["pid"]):
            if (shutdown.get("safe_to_force") is not True
                    or shutdown.get("instance_id") != self.plan["previous_instance_id"]
                    or int(shutdown.get("pid") or 0) != self.plan["pid"]
                    or not previous_identity or process_identity(self.plan["pid"]) != previous_identity):
                raise UpdateError("无法确认原服务可安全结束，未替换任何程序文件")
            try:
                os.kill(self.plan["pid"], signal.SIGTERM if os.name == "nt" else signal.SIGKILL)
            except ProcessLookupError:
                pass
            deadline = time.monotonic() + 5
            while process_alive(self.plan["pid"]) and time.monotonic() < deadline:
                self.sleep(0.25)
        if process_alive(self.plan["pid"]):
            raise UpdateError("服务尚未安全退出，未替换任何程序文件")
        self.old_stopped = True
        if self.port_open():
            raise UpdateError("工作台端口仍被占用，未替换任何程序文件")
        close_managed_launcher(self.plan)

    def port_open(self) -> bool:
        try:
            with socket.create_connection(("127.0.0.1", int(self.plan["port"])), timeout=0.5):
                return True
        except OSError:
            return False

    def start(self, instance_id: str, release_id: str, operation_id: str, log_path: Path) -> None:
        if self.port_open():
            raise UpdateError("工作台端口被其它服务占用，无法安全启动")
        environment = os.environ.copy()
        environment.update({
            "PORT": str(self.plan["port"]), "WORKBENCH_INSTANCE_ID": instance_id,
            "WORKBENCH_RELEASE_ID": release_id, "WORKBENCH_UPDATE_OPERATION_ID": operation_id,
            "WORKBENCH_NO_BROWSER": "1", "PYTHONIOENCODING": "utf-8",
        })
        if self.plan.get("operation_kind") == "release_source_sync":
            # An existing console owner follows this operation; a quiet publisher
            # must remain quiet when main.py restores its upgrade console.
            environment["WORKBENCH_NO_CONSOLE"] = "1"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        command = [self.plan["python_executable"], "main.py"]
        if self.plan.get("rollback_source") and "WORKBENCH_INSTANCE_ID" not in (Path(self.plan["base_dir"]) / "main.py").read_text(encoding="utf-8-sig"):
            command = [self.plan["python_executable"], str(Path(__file__).resolve()), "--legacy-service", "--base-dir", self.plan["base_dir"]]
        with log_path.open("ab") as log:
            self.child = subprocess.Popen(command, cwd=self.plan["base_dir"],
                                          env=environment, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                          close_fds=True, **quiet_process_options())

    def verify(self, instance_id: str, version: str, release_id: str, operation_id: str) -> dict:
        deadline = time.monotonic() + float(self.plan.get("health_timeout") or 360)
        while time.monotonic() < deadline:
            if self.child is not None and self.child.poll() is not None:
                raise UpdateError("新版本启动时退出，正在恢复原版本")
            try:
                info = self.app_info()
                if info.get("instance_id") == instance_id and info.get("runtime_version") == version and info.get("operation_id") == operation_id and info.get("release_id") == release_id:
                    return info
            except (OSError, ValueError):
                pass
            self.sleep(0.75)
        raise UpdateError("新版本没有按时准备好，正在恢复原版本")

    def terminate_started(self) -> None:
        if self.child is not None and self.child.poll() is None:
            self.child.terminate()
            try:
                self.child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait(timeout=10)

    def terminate_recorded(self, state: dict) -> None:
        pid = int(state.get("child_pid") or 0)
        identity = str(state.get("child_identity") or "")
        if not pid or not process_alive(pid):
            return
        if not identity or process_identity(pid) != identity:
            raise UpdateError("无法确认上次启动的服务身份，已停止自动恢复")
        os.kill(pid, signal.SIGTERM)
        deadline = time.monotonic() + 15
        while process_alive(pid) and time.monotonic() < deadline:
            self.sleep(0.25)
        if process_alive(pid):
            raise UpdateError("上次启动的服务尚未退出，已保留备份")


class UpdateCoordinator:
    def __init__(self, plan: dict, *, fetch=fetch_bytes, process=None, sleep=time.sleep):
        self.plan = plan
        self.base = Path(plan["base_dir"]).resolve()
        self.directory = operation_directory(str(self.base), plan["operation_id"])
        self.staging = self.directory / "staging"
        self.backup = self.base / "data" / "update_backups" / plan["operation_id"]
        self.fetch, self.sleep = fetch, sleep
        self.process = process or RuntimeProcess(plan, fetch, sleep)
        self.state = read_json(self.directory / "state.json")
        self.state["task_policy"] = "interrupt" if plan.get("task_policy") == "interrupt" else "wait"
        self.entries = []
        self.stopped = False
        self.applied = False

    def transition(self, phase: str, **fields) -> None:
        self.state.update({"phase": phase, "message": MESSAGES[phase], "updated_at": time.time(), "coordinator_pid": os.getpid(), **fields})
        if self.plan.get("operation_kind") == "release_source_sync":
            self.state.update(operation_kind="release_source_sync", online_published=True,
                              published_release_id=self.plan["published_release_id"], local_synced=phase == "completed")
        atomic_json(self.directory / "state.json", self.state)

    def check_cancelled(self) -> None:
        if read_json(self.directory / "cancel.json").get("cancel"):
            raise UpdateCancelled("更新已取消")

    def stage(self) -> None:
        if self.plan.get("operation_kind") == "release_source_sync":
            self.stage_source_sync()
            return
        if self.plan.get("rollback_source"):
            self.stage_rollback()
            return
        source = self.plan["source_info"]
        before = self.fetch(source["version_url"], timeout=20).decode("utf-8-sig").strip().splitlines()[0]
        expected = str(self.plan.get("expected_version") or "")
        if expected and before != expected:
            raise UpdateError("更新源版本已变化，请重新检查更新")
        raw_manifest = self.fetch(source["tree_url"], timeout=30)
        manifest = json.loads(raw_manifest.decode("utf-8-sig"))
        self.entries, strict = normalize_manifest(manifest, self.plan["required_files"])
        manifest_version = str(manifest.get("version") or "")
        if strict and (manifest_version != before or not manifest.get("release_id")):
            raise UpdateError("更新版本与发布清单不一致")
        self.transition("downloading", target_version=before, release_id=str(manifest.get("release_id") or ""),
                        legacy_manifest=not strict, total_files=len(self.entries), downloaded_files=0)
        root = source.get("file_api_root") or (source.get("raw_root", "").rstrip("/") + "/")
        deadline = time.monotonic() + 30 * 60
        for index, entry in enumerate(self.entries):
            self.check_cancelled()
            if time.monotonic() > deadline:
                raise UpdateError("下载时间过长，当前版本保持不变，请稍后重试")
            relative = entry["path"]
            target = safe_target(self.staging, relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            content = raw_manifest if strict and relative == "static/update-manifest.json" else self.fetch(root + urllib.parse.quote(relative, safe="/"), timeout=60)
            target.write_bytes(content)
            actual_hash = hashlib.sha256(content).hexdigest()
            if entry.get("sha256") and entry["sha256"] != actual_hash:
                raise UpdateError(f"更新文件校验失败：{relative}")
            if entry.get("size") is not None and entry["size"] != len(content):
                raise UpdateError(f"更新文件大小不一致：{relative}")
            entry.update(sha256=actual_hash, size=len(content))
            self.transition("downloading", downloaded_files=index + 1, progress=round((index + 1) / len(self.entries) * 55))
        after = self.fetch(source["version_url"], timeout=20).decode("utf-8-sig").strip().splitlines()[0]
        staged_version = (self.staging / "VERSION").read_text(encoding="utf-8-sig").strip()
        if before != after or staged_version != before:
            raise UpdateError("下载期间发布版本发生变化，当前版本保持不变")
        release_id = self.state["release_id"] or hashlib.sha256(json.dumps(self.entries, sort_keys=True).encode()).hexdigest()
        atomic_json(self.directory / "package.json", {"entries": self.entries, "version": before, "release_id": release_id})
        self.transition("validating", release_id=release_id, progress=58)
        validate_package(self.staging, self.entries, self.plan["required_files"])
        validate_dependencies(self.staging, self.plan["python_executable"])

    def check_source_unchanged(self) -> None:
        if self.plan.get("operation_kind") != "release_source_sync":
            return
        for entry in self.plan["source_snapshot"]:
            path = safe_target(self.base, entry["path"])
            if digest_file(path) != entry["sha256"] or path.stat().st_mtime_ns != entry["mtime_ns"]:
                raise UpdateError(f"准备期间本机文件已变化，请重新执行发布收尾：{entry['path']}")
        if digest_file(self.base / "data/update_sources.json") != self.plan["source_config_hash"]:
            raise UpdateError("准备期间更新配置已变化，请重新执行发布收尾")

    def stage_source_sync(self) -> None:
        self.transition("validating", message="正在核验本机发布版本", progress=58)
        self.check_source_unchanged()
        package = read_json(self.directory / "package.json")
        manifest = read_json(self.staging / "static/update-manifest.json")
        entries, strict = normalize_manifest(manifest, self.plan["required_files"])
        if (not strict or manifest.get("version") != self.plan["expected_version"]
                or manifest.get("release_id") != self.plan["local_release_id"]
                or digest_file(self.staging / "static/update-manifest.json") != self.plan["local_manifest_hash"]):
            raise UpdateError("本机发布同步包校验失败")
        validate_package(self.staging, entries, self.plan["required_files"])
        validate_dependencies(self.staging, self.plan["python_executable"])
        self.entries = package["entries"]
        for entry in self.entries:
            relative = entry["path"]
            metadata = relative in {"VERSION", "static/update-notes.json", "static/update-manifest.json"}
            html = Path(relative).parent.as_posix() == "static" and relative.endswith(".html")
            if not (metadata or html) or digest_file(safe_target(self.staging, relative)) != entry["sha256"]:
                raise UpdateError("发布收尾只能同步已校验的本机版本信息和页面缓存标识")
        self.transition("validating", target_version=self.plan["expected_version"],
                        release_id=self.plan["local_release_id"], progress=58)

    def verify_source_install(self, info: dict) -> None:
        if self.plan.get("operation_kind") != "release_source_sync":
            return
        manifest = read_json(self.base / "static/update-manifest.json")
        if (info.get("version") != self.plan["expected_version"]
                or (self.base / "VERSION").read_text(encoding="utf-8-sig").strip() != self.plan["expected_version"]
                or digest_file(self.base / "static/update-manifest.json") != self.plan["local_manifest_hash"]):
            raise UpdateError("本机文件版本、运行版本和发布清单不一致")
        entries, _ = normalize_manifest(manifest, self.plan["required_files"])
        for entry in entries:
            if entry.get("sha256") and digest_file(safe_target(self.base, entry["path"])) != entry["sha256"]:
                raise UpdateError(f"启动后本机文件校验失败：{entry['path']}")

    def stage_rollback(self) -> None:
        source = Path(self.plan["rollback_source"]).resolve()
        backup_root = (self.base / "data" / "update_backups").resolve()
        if not source.is_relative_to(backup_root) or source == backup_root:
            raise UpdateError("备份路径不安全")
        manifest = read_json(source / ".update-manifest.json")
        self.entries = []
        for path in sorted(source.rglob("*")):
            if not path.is_file():
                continue
            relative = path.relative_to(source).as_posix()
            if not allowed_file(relative):
                continue
            destination = safe_target(self.staging, relative)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, destination)
            self.entries.append({"path": relative, "sha256": digest_file(path), "size": path.stat().st_size})
        included = {item["path"] for item in self.entries}
        for relative in manifest.get("created_files", []):
            if allowed_file(relative) and relative not in included:
                self.entries.append({"path": relative, "delete": True})
        required = ["main.py", "VERSION", "static/index.html"]
        validate_package(self.staging, [item for item in self.entries if not item.get("delete")], required)
        validate_dependencies(self.staging, self.plan["python_executable"])
        version = (self.staging / "VERSION").read_text(encoding="utf-8-sig").strip()
        release_id = installed_release_id(str(self.staging))
        atomic_json(self.directory / "package.json", {"entries": self.entries, "version": version, "release_id": release_id})
        self.transition("validating", target_version=version, release_id=release_id, progress=58)

    def wait_for_safe_save(self) -> None:
        while True:
            self.check_cancelled()
            runtime = self.process.runtime_state()
            if runtime.get("instance_id") != self.plan["previous_instance_id"]:
                raise UpdateError("服务已重新启动，请重新发起更新")
            pending = runtime.get("pending_tasks") or []
            if pending:
                message = "正在完成文件写入或组件安装，随后继续更新" if self.plan.get("task_policy") == "interrupt" else MESSAGES["waiting_for_tasks"]
                self.transition("waiting_for_tasks", message=message, pending_tasks=pending, pending_task_count=len(pending), required_clients=[], ready_clients=[])
                self.sleep(1)
                continue
            clients = {str(item.get("client_id")) for item in runtime.get("clients", []) if item.get("client_id")}
            if self.plan.get("client_id"):
                clients.add(self.plan["client_id"])
            self.transition("waiting_for_save", pending_tasks=[], pending_task_count=0, required_clients=sorted(clients), ready_clients=[], save_round=uuid.uuid4().hex)
            while True:
                self.check_cancelled()
                runtime = self.process.runtime_state()
                if runtime.get("pending_tasks"):
                    break
                if runtime.get("instance_id") != self.plan["previous_instance_id"]:
                    raise UpdateError("服务已重新启动，请重新发起更新")
                new_clients = {str(item.get("client_id")) for item in runtime.get("clients", []) if item.get("client_id")}
                clients.update(new_clients)
                self.state["required_clients"] = sorted(clients)
                ready = read_ready_clients(self.directory, self.state)
                self.transition("waiting_for_save", required_clients=sorted(clients), ready_clients=ready)
                if set(ready) >= clients:
                    return
                self.sleep(0.5)

    def save_still_ready(self) -> bool:
        runtime = self.process.runtime_state()
        if runtime.get("instance_id") != self.plan["previous_instance_id"]:
            raise UpdateError("服务已重新启动，请重新发起更新")
        clients = {str(item["client_id"]) for item in runtime.get("clients", []) if item.get("client_id")}
        required = set(self.state.get("required_clients", [])) | clients
        return not runtime.get("pending_tasks") and set(read_ready_clients(self.directory, self.state)) >= required

    def prepare_backup(self) -> None:
        self.transition("backing_up", progress=62)
        records = []
        for entry in self.entries:
            self.check_cancelled()
            relative = entry["path"]
            target = safe_target(self.base, relative)
            existed = target.is_file()
            if target.exists() and not existed:
                raise UpdateError(f"更新目标不是普通文件：{relative}")
            record = {"path": relative, "existed": existed}
            if existed:
                backup = safe_target(self.backup, relative)
                backup.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, backup)
                record["sha256"] = digest_file(backup)
            records.append(record)
        atomic_json(self.backup / ".update-manifest.json", {
            "operation_id": self.plan["operation_id"], "from_version": self.plan["previous_version"],
            "target_version": self.state["target_version"], "source": self.plan.get("source", ""),
            "created_files": [item["path"] for item in records if not item["existed"]],
            "updated": [item["path"] for item in records], "records": records,
            "storage_version": self.plan.get("storage_version", 0), "created_at": time.time(),
        })

    def apply(self) -> None:
        self.transition("applying", progress=72)
        for index, entry in enumerate(self.entries):
            relative = entry["path"]
            # Record intent first: recovery must also undo a crash just after replacement.
            journal = read_json(self.directory / "journal.json", {"paths": []})
            journal["paths"].append(relative)
            atomic_json(self.directory / "journal.json", journal)
            if entry.get("delete"):
                safe_target(self.base, relative).unlink(missing_ok=True)
            else:
                replace_file(safe_target(self.staging, relative), safe_target(self.base, relative))
            self.transition("applying", installed_files=index + 1, progress=72 + round((index + 1) / len(self.entries) * 13))
        self.applied = True

    def restore_legacy_media(self, target_version_directory: Path = None) -> None:
        if self.plan.get("operation_kind") == "release_source_sync":
            return
        source = self.directory / "runtime" / "media_storage.py"
        if not source.is_file():
            return
        previous_supports_layout = ((target_version_directory or self.backup) / "tools" / "media_storage.py").exists()
        if previous_supports_layout:
            return
        spec = importlib.util.spec_from_file_location("workbench_restore_media", source)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        module.MediaStorage(str(self.base)).restore_legacy_paths()

    def rollback(self) -> None:
        self.transition("rolling_back", progress=85)
        self.process.terminate_started()
        self.restore_legacy_media()
        manifest = read_json(self.backup / ".update-manifest.json")
        records = {item["path"]: item for item in manifest.get("records", [])}
        journal = read_json(self.directory / "journal.json")
        failures = []
        for relative in reversed(journal.get("paths", [])):
            try:
                record = records[relative]
                target = safe_target(self.base, relative)
                if record["existed"]:
                    source = safe_target(self.backup, relative)
                    if digest_file(source) != record["sha256"]:
                        raise UpdateError("原版本备份校验失败")
                    replace_file(source, target)
                else:
                    target.unlink(missing_ok=True)
            except Exception as error:
                failures.append(f"{relative}: {error}")
        if failures:
            raise UpdateError("部分文件未能恢复：" + "；".join(failures[:8]))
        instance_id = uuid.uuid4().hex
        self.transition("starting_previous", instance_id=instance_id)
        self.process.start(instance_id, self.plan["previous_release_id"], self.plan["operation_id"], self.directory / "previous-service.log")
        self.record_child()
        self.process.verify(instance_id, self.plan["previous_version"], self.plan["previous_release_id"], self.plan["operation_id"])
        self.transition("rolled_back", progress=100, instance_id=instance_id)

    def record_child(self) -> None:
        child = getattr(self.process, "child", None)
        if child is not None:
            self.state.update(child_pid=child.pid, child_identity=process_identity(child.pid))
            atomic_json(self.directory / "state.json", self.state)

    def recover(self) -> dict:
        phase = self.state.get("phase")
        if phase in TERMINAL_PHASES - {"recovery_failed"}:
            return self.state
        if phase in PRE_STOP_PHASES:
            self.transition("failed", error="上次更新已中断，当前版本未替换，可以重新更新")
            return self.state
        try:
            # A coordinator may have exited after the new service became healthy.
            try:
                info = self.process.app_info()
            except (OSError, ValueError):
                info = {}
            if (phase in {"starting", "verifying"} and info.get("instance_id") == self.state.get("instance_id")
                    and info.get("runtime_version") == self.state.get("target_version")
                    and info.get("release_id") == self.state.get("release_id")
                    and info.get("operation_id") == self.plan["operation_id"]):
                self.verify_source_install(info)
                self.transition("completed", progress=100, error="")
                return self.state
            if info.get("instance_id") == self.plan["previous_instance_id"] and not read_json(self.directory / "journal.json").get("paths"):
                self.transition("failed", error="上次更新在切换前中断，当前版本保持可用")
                return self.state
            if (phase in {"starting_previous", "recovery_failed"} and info.get("instance_id") == self.state.get("instance_id")
                    and info.get("runtime_version") == self.plan["previous_version"]
                    and info.get("operation_id") == self.plan["operation_id"]):
                self.transition("rolled_back", progress=100)
                return self.state
            if process_alive(self.plan["pid"]):
                raise UpdateError("原服务进程尚未退出，暂未修改文件")
            self.process.terminate_recorded(self.state)
            if self.process.port_open():
                raise UpdateError("工作台端口被其它进程占用，已保留原版本备份")
            self.state["error"] = self.state.get("error") or "上次更新意外中断，已自动恢复"
            self.rollback()
        except Exception as error:
            self.transition("recovery_failed", recovery_error=str(error))
        return self.state

    def execute(self) -> dict:
        try:
            source_sync = self.plan.get("operation_kind") == "release_source_sync"
            if source_sync:
                self.stage()
            if self.plan.get("task_policy") == "interrupt":
                self.check_cancelled()
                self.transition("interrupting_tasks", progress=0)
                interrupted = self.process.interrupt_tasks(self.plan["operation_id"])
                remaining = interrupted.get("remaining_tasks") or []
                self.transition("interrupting_tasks", interrupted_tasks=interrupted.get("interrupted") or [],
                                remote_tasks_may_continue=bool(interrupted.get("remote_tasks_may_continue")),
                                pending_tasks=remaining, pending_task_count=len(remaining))
            self.check_cancelled()
            if not source_sync:
                self.stage()
            self.wait_for_safe_save()
            self.prepare_backup()
            while True:
                self.check_cancelled()
                if not self.save_still_ready():
                    self.wait_for_safe_save()
                self.check_source_unchanged()
                self.transition("stopping", progress=68)
                try:
                    self.process.stop(self.plan["operation_id"])
                    break
                except UpdateNotReady:
                    self.wait_for_safe_save()
            self.stopped = True
            self.state["old_stopped"] = True
            if self.plan.get("rollback_source"):
                self.restore_legacy_media(self.staging)
            self.apply()
            instance_id = uuid.uuid4().hex
            self.transition("starting", progress=88, instance_id=instance_id)
            self.process.start(instance_id, self.state["release_id"], self.plan["operation_id"], self.directory / "new-service.log")
            self.record_child()
            self.transition("verifying", progress=94)
            info = self.process.verify(instance_id, self.state["target_version"], self.state["release_id"], self.plan["operation_id"])
            self.verify_source_install(info)
            self.transition("completed", progress=100, instance_id=instance_id, error="")
            shutil.rmtree(self.staging, ignore_errors=True)
        except UpdateCancelled:
            self.transition("cancelled", error="")
        except Exception as error:
            if self.stopped or getattr(self.process, "old_stopped", False):
                self.state["error"] = str(error)
                try:
                    self.rollback()
                except Exception as recovery_error:
                    self.transition("recovery_failed", error=str(error), recovery_error=str(recovery_error))
            else:
                self.transition("failed", error=str(error))
        return self.state


def create_operation(base_dir: str, plan: dict, *, spawn=subprocess.Popen, prepare=None) -> dict:
    base = Path(base_dir).resolve()
    operation_id = uuid.uuid4().hex
    coordinator = MaintenanceCoordinator(str(base))
    if not coordinator.try_begin("update", operation_id):
        raise UpdateBusy("正在进行更新或素材整理，请等待完成后再试")
    try:
        previous = latest_status(str(base))
        if previous.get("phase") not in TERMINAL_PHASES | {"idle"}:
            if process_alive(int(previous.get("coordinator_pid") or 0)):
                raise UpdateBusy("已有更新正在进行，请在原页面查看进度")
            raise UpdateBusy("上次更新尚未完成恢复，请先重新启动工作台")
        directory = operation_directory(str(base), operation_id)
        runtime = directory / "runtime"
        runtime.mkdir(parents=True)
        for name in ("workbench_supervisor.py", "maintenance.py", "media_storage.py"):
            source = base / "tools" / name
            if source.is_file():
                shutil.copy2(source, runtime / name)
        task_policy = "interrupt" if plan.get("task_policy") == "interrupt" else "wait"
        complete_plan = {**plan, "base_dir": str(base), "operation_id": operation_id, "control_token": uuid.uuid4().hex, "task_policy": task_policy}
        if plan.get("operation_kind") == "release_source_sync":
            if prepare is None:
                raise UpdateError("发布源同步必须从已校验的发布收尾入口启动")
            complete_plan.update(prepare(directory))
            for name in ("workbench_supervisor.py", "maintenance.py", "media_storage.py"):
                shutil.copy2(directory / "staging" / "tools" / name, runtime / name)
        atomic_json(directory / "plan.json", complete_plan)
        state = {
            "operation_id": operation_id, "phase": "interrupting_tasks" if task_policy == "interrupt" else "downloading",
            "message": MESSAGES["interrupting_tasks" if task_policy == "interrupt" else "downloading"], "task_policy": task_policy,
            "target_version": str(plan.get("expected_version") or ""), "release_id": "", "progress": 0,
            "previous_instance_id": plan["previous_instance_id"], "previous_version": plan["previous_version"],
            "previous_release_id": plan["previous_release_id"],
            "instance_id": "", "error": "", "pending_tasks": [], "pending_task_count": 0,
            "required_clients": [], "ready_clients": [], "created_at": time.time(), "updated_at": time.time(),
            "coordinator_pid": 0,
        }
        if plan.get("operation_kind") == "release_source_sync":
            state.update(operation_kind="release_source_sync", online_published=True, local_synced=False,
                         published_release_id=plan["published_release_id"],
                         release_id=complete_plan["local_release_id"])
        atomic_json(directory / "state.json", state)
        atomic_json(directory.parent / "latest.json", {"operation_id": operation_id})
        log_path = directory / "coordinator.log"
        environment = os.environ.copy()
        environment["PYTHONIOENCODING"] = "utf-8"
        with log_path.open("ab") as log:
            process = spawn([plan["python_executable"], str(runtime / "workbench_supervisor.py"), "--operation", str(directory / "plan.json")],
                            cwd=str(base), env=environment, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                            close_fds=True, **quiet_process_options())
        state["coordinator_pid"] = process.pid
        atomic_json(directory / "state.json", state)
        threading.Thread(target=process.wait, daemon=True).start()
        return state
    except Exception:
        if 'directory' in locals() and (directory / "state.json").exists():
            state.update(phase="failed", message=MESSAGES["failed"], error="无法启动更新协调程序")
            atomic_json(directory / "state.json", state)
        raise
    finally:
        coordinator.end("update")


def run_operation(plan_path: str, recover: bool = False) -> int:
    plan = read_json(Path(plan_path))
    coordinator = MaintenanceCoordinator(plan["base_dir"])
    acquired = False
    for _ in range(100):
        if coordinator.try_begin("update", plan["operation_id"]):
            acquired = True
            break
        time.sleep(0.1)
    if not acquired:
        state = latest_status(plan["base_dir"], plan["operation_id"])
        state.update(phase="failed", message=MESSAGES["failed"], error="其它维护操作仍在进行，当前版本未改变")
        atomic_json(operation_directory(plan["base_dir"], plan["operation_id"]) / "state.json", state)
        return 1
    try:
        worker = UpdateCoordinator(plan)
        state = worker.recover() if recover else worker.execute()
        return 0 if state["phase"] in {"completed", "rolled_back", "cancelled"} else 1
    finally:
        coordinator.end("update")


def resume_interrupted_update(base_dir: str) -> dict:
    state = latest_status(base_dir)
    if state["phase"] in (TERMINAL_PHASES - {"recovery_failed"}) | {"idle"} or process_alive(int(state.get("coordinator_pid") or 0)):
        return state
    directory = operation_directory(base_dir, state["operation_id"])
    plan = read_json(directory / "plan.json")
    runtime = directory / "runtime" / "workbench_supervisor.py"
    if not plan or not runtime.is_file():
        raise UpdateError("上次更新的恢复文件缺失，请保留备份并联系支持")
    lock = MaintenanceCoordinator(base_dir)
    if not lock.try_begin("update", state["operation_id"]):
        raise UpdateBusy("正在进行素材整理，请稍后再启动")
    try:
        with (directory / "coordinator.log").open("ab") as log:
            child = subprocess.Popen([plan["python_executable"], str(runtime), "--operation", str(directory / "plan.json"), "--recover"],
                                     cwd=base_dir, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                     close_fds=True, **quiet_process_options())
        state["coordinator_pid"] = child.pid
        if state["phase"] == "recovery_failed":
            state["phase"] = "rolling_back"
            state["message"] = MESSAGES["rolling_back"]
        atomic_json(directory / "state.json", state)
        threading.Thread(target=child.wait, daemon=True).start()
        return state
    finally:
        lock.end("update")


def legacy_service(base_dir: str) -> int:
    """Supply process identity when restoring a pre-coordinator local backup."""
    import inspect
    import runpy
    sys.path.insert(0, base_dir)
    import uvicorn
    original_run = uvicorn.run
    def run(app, *args, **kwargs):
        original = next((route.endpoint for route in app.routes if getattr(route, "path", "") == "/api/app-info"), None)
        app.router.routes[:] = [route for route in app.routes if getattr(route, "path", "") != "/api/app-info"]
        @app.get("/api/app-info")
        async def info():
            result = original() if original else {}
            if inspect.isawaitable(result):
                result = await result
            return {**result, "runtime_version": (Path(base_dir) / "VERSION").read_text(encoding="utf-8-sig").strip(),
                    "application": "890-agent-workbench", "instance_id": os.environ["WORKBENCH_INSTANCE_ID"],
                    "operation_id": os.environ["WORKBENCH_UPDATE_OPERATION_ID"], "release_id": os.environ["WORKBENCH_RELEASE_ID"]}
        kwargs["port"] = int(os.environ.get("PORT", "890"))
        return original_run(app, *args, **kwargs)
    uvicorn.run = run
    runpy.run_path(str(Path(base_dir) / "main.py"), run_name="__main__")
    return 0


def console_directory(base_dir: str, port: int) -> Path:
    if not 0 < port < 65536:
        raise UpdateError("工作台端口无效")
    return Path(base_dir).resolve() / "data" / "console" / str(port)


def console_owner(base_dir: str, port: int) -> dict:
    owner = read_json(console_directory(base_dir, port) / "owner.json")
    pid = int(owner.get("pid") or 0)
    if owner.get("identity") and process_identity(pid) == owner["identity"]:
        return owner
    return {}


def console_service(base_dir: str, port: int) -> dict:
    """Do not adopt a similarly named application from another installation."""
    url = f"http://127.0.0.1:{port}"
    info = json.loads(fetch_bytes(url + "/api/app-info", timeout=2, local=True))
    expected = Path(base_dir).resolve() / "data" / "update_sources.json"
    if info.get("application") != "890-agent-workbench" or Path(info.get("update_config_path") or ".").resolve() != expected:
        raise UpdateError("端口被其它程序或另一份工作台占用，未启动或停止任何服务")
    runtime = json.loads(fetch_bytes(url + "/api/update/runtime-state", timeout=2, local=True))
    if not info.get("instance_id") or runtime.get("instance_id") != info["instance_id"]:
        raise UpdateError("工作台正在切换实例，请稍后重试")
    pid = int(runtime.get("pid") or 0)
    identity = process_identity(pid)
    if not identity:
        raise UpdateError("无法确认工作台进程身份，未接管服务")
    return {"pid":pid,"identity":identity,"instance_id":info["instance_id"],
            "version":info.get("runtime_version", ""),"file_version":info.get("version", ""),
            "operation_id":info.get("operation_id", ""),"log_path":""}


def console_update_owned(base_dir: str, port: int, service: dict, state: dict) -> bool:
    if not state.get("operation_id"):
        return False
    plan = read_json(operation_directory(base_dir, state["operation_id"]) / "plan.json")
    if Path(plan.get("base_dir") or ".").resolve() != Path(base_dir).resolve() or int(plan.get("port") or 0) != port:
        return False
    return (plan.get("previous_instance_id") == service.get("instance_id") and plan.get("pid") == service.get("pid")) or (
        bool(service.get("operation_id")) and service["operation_id"] == state["operation_id"])


def follow_console_service(base_dir: str, port: int, service: dict, state: dict) -> dict:
    if not console_update_owned(base_dir, port, service, state) or not state.get("child_pid"):
        return service
    if (state["child_pid"] == service.get("pid") and state.get("child_identity") == service.get("identity")
            and service.get("log_path")):
        return service
    try:
        current = console_service(base_dir, port)
    except (OSError, ValueError, UpdateError):
        return service
    if (current["pid"] != state["child_pid"] or current["identity"] != state.get("child_identity")
            or current["instance_id"] != state.get("instance_id")):
        return service
    name = "previous-service.log" if state.get("phase") in {"starting_previous", "rolled_back"} else "new-service.log"
    return {**current,"operation_id":state["operation_id"],"log_path":str(operation_directory(base_dir, state["operation_id"]) / name)}


def stop_console_service(base_dir: str, port: int, service: dict) -> bool:
    pid = int(service.get("pid") or 0)
    if not service.get("identity") or process_identity(pid) != service["identity"]:
        return False
    try:
        current = console_service(base_dir, port)
    except (OSError, ValueError):
        current = service  # A previously verified but unresponsive process is still owned.
    except UpdateError:
        return False
    if current.get("pid") != pid or current.get("instance_id") != service.get("instance_id"):
        return False
    # The HTTP probes may span an instance replacement.
    if os.name == "nt":
        return terminate_windows_console_process(pid, service["identity"])
    if process_identity(pid) != service["identity"]:
        return False
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return False
    return True


def terminate_windows_console_process(pid: int, expected_identity: str) -> bool:
    import _winapi
    try:
        handle = _winapi.OpenProcess(0x1000 | 0x0001, False, pid)
    except OSError:
        return False
    try:
        if windows_creation_identity(handle) != expected_identity:
            return False
        # Terminating the verified handle cannot signal a subsequently recycled PID.
        _winapi.TerminateProcess(handle, 1)
        return True
    finally:
        _winapi.CloseHandle(handle)


def windows_console_process_exited(pid: int, timeout_ms: int) -> bool:
    import _winapi
    try:
        handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
    except OSError as error:
        if pid > 0 and error.winerror == 87:  # ERROR_INVALID_PARAMETER: this PID no longer exists.
            return True
        raise
    try:
        return _winapi.WaitForSingleObject(handle, timeout_ms) == _winapi.WAIT_OBJECT_0
    finally:
        _winapi.CloseHandle(handle)


def console_stop_ready(base_dir: str, port: int, service: dict, state: dict) -> bool:
    if not console_update_owned(base_dir, port, service, state) or state.get("phase") in TERMINAL_PHASES | {"idle"}:
        return True
    if state.get("phase") in PRE_STOP_PHASES:
        try:
            cancel_operation(base_dir, state["operation_id"])
        except UpdateError:
            pass  # The coordinator may have entered the non-cancellable phase.
    return False


def watch_console(owner_path: str) -> int:
    """Survive Windows closing the console, then stop only its verified service.

    Windows gives console close handlers only a few seconds. The detached watcher
    can instead wait for an in-progress install/rollback to finish safely.
    """
    path = Path(owner_path).resolve()
    owner = read_json(path)
    base, port = owner["base_dir"], int(owner["port"])
    if path != console_directory(base, port) / "owner.json":
        raise UpdateError("控制台记录路径无效")
    closing = path.parent / (owner["session"] + ".close.json")
    stopped = path.parent / (owner["session"] + ".stopped.json")
    # Keep a process handle, so a recycled controller PID cannot keep a service alive.
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    handle = kernel.OpenProcess(0x100000, False, int(owner["pid"]))
    try:
        if handle and process_identity(owner["pid"]) != owner["identity"]:
            kernel.CloseHandle(handle)
            handle = None
        while handle and kernel.WaitForSingleObject(handle, 0) == 258 and not closing.exists():
            time.sleep(0.3)
        latest = read_json(path)
        if latest.get("session") != owner["session"]:
            return 0
        service = latest["service"]
        deadline = None
        while True:
            if read_json(path).get("session") != owner["session"]:
                return 0
            state = latest_status(base)
            service = follow_console_service(base, port, service, state)
            if console_stop_ready(base, port, service, state):
                if console_update_owned(base, port, service, state) and state.get("child_pid") and state["child_pid"] != service.get("pid") and process_alive(state["child_pid"]):
                    deadline = deadline or time.monotonic() + 30
                    if time.monotonic() > deadline:
                        raise UpdateError("未能确认升级后服务身份，未停止其它进程")
                else:
                    stopped_service = stop_console_service(base, port, service)
                    if not windows_console_process_exited(service["pid"], 15000 if stopped_service else 0):
                        raise UpdateError("无法确认工作台进程已停止，请检查服务日志")
                    atomic_json(stopped, {"stopped":True,"pid":service["pid"],"instance_id":service["instance_id"]})
                    return 0
            elif not process_alive(int(state.get("coordinator_pid") or 0)):
                resume_interrupted_update(base)
            time.sleep(0.4)
    except Exception as error:
        atomic_json(stopped, {"stopped":False,"error":str(error)})
        return 1
    finally:
        if handle:
            kernel.CloseHandle(handle)


def focus_console(owner: dict) -> None:
    import ctypes
    from ctypes import wintypes
    window = int(owner.get("window") or 0)
    if window:
        user = ctypes.windll.user32
        user.ShowWindow.argtypes = (wintypes.HWND, ctypes.c_int)
        user.SetForegroundWindow.argtypes = (wintypes.HWND,)
        user.ShowWindow(window, 9)
        user.SetForegroundWindow(window)


def restore_upgrade_console(base_dir: str, port: int, instance_id: str, operation_id: str) -> None:
    """An older updater cannot launch our new console; the verified child can."""
    if os.name != "nt" or not operation_id or os.environ.get("WORKBENCH_NO_CONSOLE"):
        return
    if console_owner(base_dir, port):
        return
    while True:
        state = latest_status(base_dir, operation_id)
        if state.get("phase") in TERMINAL_PHASES | {"idle"}:
            break
        time.sleep(0.5)
    if (state.get("phase") != "completed" or state.get("instance_id") != instance_id
            or state.get("child_pid") != os.getpid()):
        return
    service = console_service(base_dir, port)
    if (service["pid"] != os.getpid() or service["instance_id"] != instance_id
            or service["identity"] != state.get("child_identity") or console_owner(base_dir, port)):
        return
    executable = Path(sys.executable)
    if executable.name.lower() == "pythonw.exe":
        executable = executable.with_name("python.exe")
    subprocess.Popen([str(executable), str(Path(base_dir).resolve() / "tools/workbench_supervisor.py"),
                      "--serve", "--console", "--base-dir", str(Path(base_dir).resolve())],
                     cwd=base_dir, close_fds=True, creationflags=subprocess.CREATE_NEW_CONSOLE)


def serve_console(base_dir: str, open_browser: bool) -> int:
    import ctypes
    import msvcrt
    base = Path(base_dir).resolve()
    port = int(os.environ.get("PORT", "890"))
    directory = console_directory(str(base), port)
    directory.mkdir(parents=True, exist_ok=True)
    lock = (directory / "console.lock").open("a+b")
    if lock.tell() == 0:
        lock.write(b"0")
        lock.flush()
    lock.seek(0)
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        lock.close()
        existing = console_owner(str(base), port)
        print(f"工作台日志窗口已打开：http://127.0.0.1:{port}/", flush=True)
        focus_console(existing)
        if open_browser and not os.environ.get("WORKBENCH_NO_BROWSER"):
            webbrowser.open(f"http://127.0.0.1:{port}/")
        return 0
    guardian = None
    child = None
    service = {}
    try:
        previous = read_json(directory / "owner.json")
        if previous.get("guardian_identity") and process_identity(int(previous.get("guardian_pid") or 0)) == previous["guardian_identity"]:
            print("上一个窗口正在安全停止服务，请稍后再启动。", flush=True)
            return 1
        state = resume_interrupted_update(str(base))
        while state.get("phase") not in TERMINAL_PHASES | {"idle"}:
            print(state.get("message", "正在恢复更新"), flush=True)
            time.sleep(1)
            state = resume_interrupted_update(str(base))
        if state.get("phase") == "recovery_failed":
            raise UpdateError(state.get("recovery_error") or "上次更新尚未恢复")
        try:
            service = console_service(str(base), port)
        except (OSError, ValueError):
            with socket.socket() as probe:
                if probe.connect_ex(("127.0.0.1", port)) == 0:
                    raise UpdateError("端口被其它程序占用，未启动或停止任何服务")
            service = {}
        session = uuid.uuid4().hex
        logs = base / "artifacts/qa/reports/service-logs" / (time.strftime("%Y-%m-%d-%H%M%S") + "-console-" + session[:8])
        logs.mkdir(parents=True)
        if not service:
            instance = uuid.uuid4().hex
            environment = {**os.environ,"PORT":str(port),"WORKBENCH_INSTANCE_ID":instance,
                           "WORKBENCH_LAUNCHER_PID":str(os.getpid()),"WORKBENCH_NO_BROWSER":"1",
                           "PYTHONIOENCODING":"utf-8","PYTHONUNBUFFERED":"1"}
            log_path = logs / "service.log"
            with log_path.open("ab") as log:
                child = subprocess.Popen([sys.executable,"-u",str(base / "main.py")], cwd=str(base), env=environment,
                                         stdin=subprocess.DEVNULL,stdout=log,stderr=log,close_fds=True,**quiet_process_options())
            service = {"pid":child.pid,"identity":windows_creation_identity(child._handle),"instance_id":instance,"version":"",
                       "operation_id":"","log_path":str(log_path)}
        else:
            service = follow_console_service(str(base), port, service, latest_status(str(base)))
            print("已连接本目录正在运行的工作台，不会重复启动。", flush=True)
            if not service.get("log_path"):
                print("旧启动方式的输出无法追溯；以下显示实际服务状态，重新启动后可显示实时日志。", flush=True)
        ctypes.windll.kernel32.GetConsoleWindow.restype = ctypes.c_void_p
        ctypes.windll.kernel32.SetConsoleTitleW(ctypes.c_wchar_p(f"890 工作台日志 - {port}"))
        owner = {"base_dir":str(base),"port":port,"pid":os.getpid(),"identity":process_identity(os.getpid()),
                 "shell_pid":os.getppid(),"window":ctypes.windll.kernel32.GetConsoleWindow() or 0,
                 "session":session,"service":service}
        owner_path = directory / "owner.json"
        atomic_json(owner_path, owner)
        with (logs / "watcher.log").open("ab") as log:
            guardian = subprocess.Popen([sys.executable,"-B",str(Path(__file__).resolve()),"--watch-console",str(owner_path)],
                                        cwd=str(base),stdin=subprocess.DEVNULL,stdout=log,stderr=log,close_fds=True,**quiet_process_options())
        owner["guardian_pid"] = guardian.pid
        owner["guardian_identity"] = windows_creation_identity(guardian._handle)
        atomic_json(owner_path, owner)
        print(f"890 工作台日志窗口\n地址：http://127.0.0.1:{port}/\n关闭此窗口或按 Ctrl+C 将停止工作台。", flush=True)
        offsets = {}
        decoders = {}
        announced = None
        last_phase = None
        opened = False
        unexpected_exit = False
        closing = directory / (session + ".close.json")
        while True:
            try:
                state = latest_status(str(base))
                followed = follow_console_service(str(base), port, service, state)
                if followed != service:
                    service = followed
                    owner["service"] = service
                    atomic_json(owner_path, owner)
                if console_update_owned(str(base), port, service, state):
                    progress = (state.get("operation_id"),state.get("phase"),state.get("progress"))
                    if progress != last_phase:
                        print(f"[更新 {state.get('progress', 0)}%] {state.get('message', '')}", flush=True)
                        last_phase = progress
                log_path = service.get("log_path")
                if log_path and Path(log_path).is_file():
                    with open(log_path,"rb") as log:
                        log.seek(offsets.get(log_path,0))
                        raw = log.read()
                        offsets[log_path] = log.tell()
                    if raw:
                        decoder = decoders.setdefault(log_path,codecs.getincrementaldecoder("utf-8")(errors="replace"))
                        print(decoder.decode(raw),end="",flush=True)
                if announced != service["instance_id"]:
                    try:
                        current = console_service(str(base),port)
                        if current["instance_id"] == service["instance_id"]:
                            service.update(version=current["version"],file_version=current["file_version"])
                            owner["service"] = service
                            atomic_json(owner_path,owner)
                            print(f"实际运行版本：{current['version']}  PID：{current['pid']}",flush=True)
                            if current["version"] != current["file_version"]:
                                print(f"注意：文件版本为 {current['file_version']}，当前仍在运行旧进程。请保存工作后安全重启。",flush=True)
                            announced = service["instance_id"]
                            if open_browser and not opened and not os.environ.get("WORKBENCH_NO_BROWSER"):
                                webbrowser.open(f"http://127.0.0.1:{port}/")
                                opened = True
                    except (OSError,ValueError,UpdateError):
                        pass
                if guardian.poll() is not None:
                    result = read_json(directory / (session + ".stopped.json"))
                    if result.get("stopped"):
                        print("工作台已停止。",flush=True)
                        return 1 if unexpected_exit else 0
                    raise UpdateError(result.get("error") or "日志窗口的关闭监护程序已退出")
                updating = console_update_owned(str(base),port,service,state) and state.get("phase") not in TERMINAL_PHASES | {"idle"}
                if not process_alive(service["pid"]) and not updating and not closing.exists():
                    unexpected_exit = True
                    print("工作台进程已退出，请查看上方日志。",flush=True)
                    atomic_json(closing,{"close":True})
                time.sleep(0.3)
            except KeyboardInterrupt:
                if not closing.exists():
                    print("正在停止工作台；如果正在安装更新，将先完成或回滚。",flush=True)
                    atomic_json(closing,{"close":True})
    except Exception as error:
        print(str(error),flush=True)
        if guardian is not None:
            atomic_json(directory / (session + ".close.json"),{"close":True})
            if guardian.poll() is not None and service and console_stop_ready(str(base),port,service,latest_status(str(base))):
                stop_console_service(str(base),port,service)
        elif child is not None:
            child.terminate()
            child.wait(timeout=15)
        return 1
    finally:
        lock.close()


def serve(base_dir: str, open_browser: bool = False, console: bool = False) -> int:
    if console and os.name == "nt":
        return serve_console(base_dir, open_browser)
    base = Path(base_dir).resolve()
    state = resume_interrupted_update(str(base))
    while state.get("phase") not in TERMINAL_PHASES | {"idle"}:
        if not process_alive(int(state.get("coordinator_pid") or 0)):
            print("更新恢复程序已退出，请重新运行工作台启动器。")
            return 1
        time.sleep(0.5)
        state = latest_status(str(base))
    if state.get("phase") == "recovery_failed":
        print(state.get("recovery_error") or state.get("message"))
        return 1
    port = int(os.environ.get("PORT", "890"))
    url = f"http://127.0.0.1:{port}"
    try:
        info = json.loads(fetch_bytes(url + "/api/app-info", timeout=1, local=True))
        if info.get("application") == "890-agent-workbench" or info.get("runtime_version"):
            if open_browser and not os.environ.get("WORKBENCH_NO_BROWSER"):
                webbrowser.open(url)
            return 0
    except (OSError, ValueError):
        pass
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.3):
            print(f"端口 {port} 已被其它程序占用，请先更换工作台端口。")
            return 1
    except OSError:
        pass
    environment = os.environ.copy()
    environment.update(PORT=str(port), WORKBENCH_INSTANCE_ID=uuid.uuid4().hex, WORKBENCH_LAUNCHER_PID=str(os.getpid()), PYTHONIOENCODING="utf-8")
    child = subprocess.Popen([sys.executable, "main.py"], cwd=str(base), env=environment)
    try:
        opened = False
        while child.poll() is None:
            if open_browser and not opened and not os.environ.get("WORKBENCH_NO_BROWSER"):
                try:
                    info = json.loads(fetch_bytes(url + "/api/app-info", timeout=1, local=True))
                    if info.get("instance_id") == environment["WORKBENCH_INSTANCE_ID"]:
                        webbrowser.open(url)
                        opened = True
                except (OSError, ValueError):
                    pass
            time.sleep(0.5)
        return child.returncode
    except KeyboardInterrupt:
        child.terminate()
        try:
            return child.wait(timeout=15)
        except subprocess.TimeoutExpired:
            child.kill()
            return child.wait()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--operation")
    parser.add_argument("--recover", action="store_true")
    parser.add_argument("--serve", action="store_true")
    parser.add_argument("--legacy-service", action="store_true")
    parser.add_argument("--open-browser", action="store_true")
    parser.add_argument("--console", action="store_true")
    parser.add_argument("--watch-console")
    parser.add_argument("--base-dir", default=str(Path(__file__).resolve().parents[1]))
    args = parser.parse_args()
    if args.watch_console:
        return watch_console(args.watch_console)
    if args.operation:
        return run_operation(args.operation, args.recover)
    if args.serve:
        return serve(args.base_dir, args.open_browser, args.console)
    if args.legacy_service:
        return legacy_service(args.base_dir)
    parser.error("请选择启动服务或执行更新")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
