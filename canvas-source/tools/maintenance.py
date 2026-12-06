"""One maintenance owner per installation, including detached update workers."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path


def atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + f".{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        with temporary.open("w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        for attempt in range(6):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
    finally:
        temporary.unlink(missing_ok=True)


class MaintenanceCoordinator:
    def __init__(self, base_dir: str):
        self.directory = Path(base_dir).resolve() / "data"
        self._guard = threading.RLock()
        self._handle = None
        self._kind = ""

    def _open_lock(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        handle = (self.directory / "maintenance.lock").open("a+b")
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        return handle

    @staticmethod
    def _lock(handle) -> None:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    @staticmethod
    def _unlock(handle) -> None:
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    def try_begin(self, kind: str, operation_id: str = "") -> bool:
        with self._guard:
            if self._handle is not None:
                return False
            handle = self._open_lock()
            try:
                self._lock(handle)
            except OSError:
                handle.close()
                return False
            try:
                atomic_json(self.directory / "maintenance.json", {
                    "busy": True, "kind": kind, "operation_id": operation_id,
                    "pid": os.getpid(), "started_at": time.time(),
                })
            except Exception:
                self._unlock(handle)
                handle.close()
                raise
            self._handle, self._kind = handle, kind
            return True

    def end(self, kind: str) -> None:
        with self._guard:
            if self._handle is None or self._kind != kind:
                return
            handle = self._handle
            try:
                atomic_json(self.directory / "maintenance.json", {"busy": False, "kind": "", "operation_id": "", "pid": 0})
            finally:
                self._handle, self._kind = None, ""
                self._unlock(handle)
                handle.close()

    def status(self) -> dict:
        with self._guard:
            try:
                data = json.loads((self.directory / "maintenance.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                data = {}
            if self._handle is not None:
                return {**data, "busy": True}
            if not (self.directory / "maintenance.lock").exists():
                return {"busy": False, "kind": "", "operation_id": "", "pid": 0}
            handle = self._open_lock()
            try:
                try:
                    self._lock(handle)
                except OSError:
                    return {**data, "busy": True}
                self._unlock(handle)
                return {"busy": False, "kind": "", "operation_id": "", "pid": 0}
            finally:
                handle.close()
