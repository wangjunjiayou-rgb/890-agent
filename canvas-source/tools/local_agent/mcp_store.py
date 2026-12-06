"""Maintainer-owned MCP configuration, encrypted with current-user Windows DPAPI."""
from __future__ import annotations

from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time
import uuid
from urllib.parse import parse_qsl, unquote, urlsplit


MAX_CONFIG_BYTES = 128 * 1024
_MAGIC = b"890MCP\x01"


class McpStoreError(ValueError):
    """Fixed diagnostics only: never include configuration or OS exception text."""


class McpRevisionConflict(McpStoreError):
    pass


def _dpapi(data, entropy, *, decrypt=False):
    if os.name != "nt":
        raise McpStoreError("MCP 私密配置仅支持 Windows 当前登录用户。")

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]

    def blob(value):
        buffer = ctypes.create_string_buffer(value)
        return Blob(len(value), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte))), buffer

    incoming, incoming_buffer = blob(data)
    extra, extra_buffer = blob(entropy)
    outgoing = Blob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    function = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    function.argtypes = [ctypes.POINTER(Blob),
                         ctypes.POINTER(wintypes.LPWSTR) if decrypt else wintypes.LPCWSTR,
                         ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                         wintypes.DWORD, ctypes.POINTER(Blob)]
    function.restype = wintypes.BOOL
    # CRYPTPROTECT_UI_FORBIDDEN; deliberately do not use LOCAL_MACHINE scope.
    if not function(ctypes.byref(incoming), None, ctypes.byref(extra), None, None, 1,
                    ctypes.byref(outgoing)):
        raise McpStoreError("无法加密或解密 MCP 配置，请使用原 Windows 登录用户维护。")
    try:
        return ctypes.string_at(outgoing.data, outgoing.size)
    finally:
        kernel.LocalFree(ctypes.cast(outgoing.data, ctypes.c_void_p))


def validate_servers(servers, previous=()):
    """Preserve the existing save/merge rules without connecting to a server."""
    from .mcp import McpClient
    if not isinstance(servers, list) or len(servers) > 8:
        raise McpStoreError("最多配置 8 个 MCP 连接。")
    previous = {item["id"]: item for item in previous}
    result, ids = [], set()
    try:
        for item in servers:
            if not isinstance(item, dict):
                raise ValueError()
            sid = item.get("id") or uuid.uuid4().hex
            if not isinstance(sid, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", sid) or sid in ids:
                raise ValueError()
            ids.add(sid)
            saved = {key: item[key] for key in ("name", "transport", "command", "args", "cwd", "url", "enabled", "timeout_seconds") if key in item}
            saved["id"] = sid
            if (saved.get("transport") not in {"stdio", "http"}
                    or ("name" in saved and (not isinstance(saved["name"], str) or len(saved["name"]) > 120))
                    or ("enabled" in saved and not isinstance(saved["enabled"], bool))):
                raise ValueError()
            args = saved.get("args", [])
            if not isinstance(args, list) or len(args) > 80 or any(not isinstance(arg, str) for arg in args):
                raise ValueError()
            if saved["transport"] == "http":
                parsed = urlsplit(str(saved.get("url") or ""))
                if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                        or parsed.username or parsed.password
                        or (parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"})):
                    raise ValueError()
            for key in ("env", "headers"):
                value = item[key] if key in item else previous.get(sid, {}).get(key, {})
                if not isinstance(value, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in value.items()):
                    raise ValueError()
                saved[key] = {**previous.get(sid, {}).get(key, {}), **value}
            # The constructor validates only; no process/HTTP session is opened.
            client = McpClient(saved)
            client.close()
            result.append(saved)
        if len(json.dumps(result, ensure_ascii=False).encode("utf-8")) > MAX_CONFIG_BYTES:
            raise ValueError()
    except Exception:
        raise McpStoreError("MCP 配置无效；请检查标识、连接地址、程序参数与认证字段。") from None
    return result


def connection_secrets(server):
    values = [*server.get("env", {}).values(), *server.get("headers", {}).values(), *server.get("args", [])]
    address = server.get("url", "")
    parsed = urlsplit(address)
    values += [address, *parsed.path.split("/")]
    values += [unquote(value) for value in parsed.path.split("/")]
    values += [value for _, value in parse_qsl(parsed.query)]
    values += [part.split("=", 1)[1] for part in parsed.query.split("&") if "=" in part]
    values += [value.split("=", 1)[1] for value in server.get("args", []) if "=" in value]
    values += [value.split(" ", 1)[1] for key, value in server.get("headers", {}).items()
               if key.lower() in {"authorization", "proxy-authorization"} and " " in value]
    return sorted({value for value in values if value}, key=len, reverse=True)


def public_mcp_text(value, server):
    from .manager import redact_diagnostic
    # Also mask short exact configured values; the shared diagnostic helper handles patterns.
    secrets = connection_secrets(server)
    for secret in secrets:
        value = value.replace(secret, "[已隐藏]")
    return redact_diagnostic(value, secrets)


def summaries(servers):
    return [{"id": item["id"], "name": item.get("name") or item["id"],
             "enabled": item.get("enabled", True), "status": "configured"}
            for item in servers]


def _plain_path(path):
    for part in (path, *path.parents):
        if part.is_symlink() or (part.exists() and getattr(part.stat(), "st_file_attributes", 0) & 0x400):
            raise McpStoreError("MCP 配置路径不能使用链接或重解析目录。")
    return path


class McpStore:
    def __init__(self, state_directory, user):
        if not isinstance(user, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", user) or user in {".", ".."}:
            raise McpStoreError("无效的工作台用户。")
        local = os.environ.get("LOCALAPPDATA")
        if not local or not Path(local).is_absolute():
            raise McpStoreError("无法找到本机私密应用数据目录。")
        self.state = _plain_path(Path(state_directory).absolute())
        scope = hashlib.sha256(os.path.normcase(str(self.state.resolve())).encode("utf-8")).hexdigest()[:20]
        owner = hashlib.sha256(user.encode("utf-8")).hexdigest()
        self.directory = _plain_path(Path(local) / "890-workbench" / "local-agent" / "mcp" / scope)
        if self.directory.resolve().is_relative_to(self.state.resolve()):
            raise McpStoreError("MCP 私密目录不能位于工作台项目数据中。")
        self.path = self.directory / (owner + ".dpapi")
        self.legacy = self.state / user / "mcp.json"
        self.entropy = ("890-mcp-v1:" + scope + ":" + owner).encode("ascii")

    @contextmanager
    def _locked(self):
        if os.name != "nt":
            raise McpStoreError("MCP 私密配置仅支持 Windows 当前登录用户。")
        import msvcrt
        _plain_path(self.directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        lock_path = _plain_path(self.path.with_suffix(".lock"))
        with lock_path.open("a+b") as stream:
            if stream.tell() == 0:
                stream.write(b"0")
                stream.flush()
            deadline = time.monotonic() + 5
            while True:
                stream.seek(0)
                try:
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise McpStoreError("MCP 配置正在维护，请稍后重试。") from None
                    time.sleep(0.05)
            try:
                yield
            finally:
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)

    def _read(self, path, limit):
        _plain_path(path)
        with path.open("rb") as stream:
            data = stream.read(limit + 1)
        if len(data) > limit:
            raise McpStoreError("MCP 配置超出大小限制。")
        return data

    def _records(self, data):
        if not data.startswith(_MAGIC):
            raise McpStoreError("MCP 私密配置格式不受支持。")
        value = _dpapi(data[len(_MAGIC):], self.entropy, decrypt=True)
        if len(value) > MAX_CONFIG_BYTES + 1024:
            raise McpStoreError("MCP 配置超出大小限制。")
        return json.loads(value)

    def _decode(self, data):
        return validate_servers(self._records(data))

    def _target_records(self):
        if not self.path.exists():
            return {}
        data = self._read(self.path, MAX_CONFIG_BYTES + 16384)
        # Older encrypted files had no per-target ID. Derive an opaque ID from
        # their randomized ciphertext so merely reading does not change the revision.
        return {
            item["id"]: (item, item.get("_viewer_target") or
                         hashlib.sha256(data + item["id"].encode()).hexdigest())
            for item in self._records(data)
        }

    @contextmanager
    def viewer_targets(self):
        """Keep the configured targets stable until the caller commits its consent."""
        with self._locked():
            self._load()  # Includes migration of the old configuration file.
            yield self._revision(), {sid: (token, item.get("enabled", True))
                                     for sid, (item, token) in self._target_records().items()}

    def _write(self, servers):
        previous = self._target_records()
        records = []
        for server in servers:
            old, token = previous.get(server["id"], ({}, None))
            fields = ("transport", "url", "headers") if server["transport"] == "http" else ("transport", "command", "args", "cwd", "env")
            defaults = {"args": [], "headers": {}, "env": {}}
            if token is None or any(old.get(k, defaults.get(k)) != server.get(k, defaults.get(k)) for k in fields):
                token = uuid.uuid4().hex
            records.append({**server, "_viewer_target": token})
        plain = json.dumps(records, ensure_ascii=False).encode("utf-8")
        data = _MAGIC + _dpapi(plain, self.entropy)
        if self._decode(data) != servers:
            raise McpStoreError("MCP 加密配置验证失败；原配置未删除。")
        _plain_path(self.path)
        pending = tempfile.NamedTemporaryFile(dir=self.directory, suffix=".tmp", delete=False)
        temporary = Path(pending.name)
        try:
            with pending as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            if self._decode(self._read(temporary, MAX_CONFIG_BYTES + 16384)) != servers:
                raise McpStoreError("MCP 加密配置验证失败；原配置未删除。")
            os.replace(temporary, self.path)
            if self._decode(self._read(self.path, MAX_CONFIG_BYTES + 16384)) != servers:
                raise McpStoreError("MCP 加密配置验证失败；原配置未删除。")
        finally:
            temporary.unlink(missing_ok=True)

    def _load(self):
        current = self._decode(self._read(self.path, MAX_CONFIG_BYTES + 16384)) if self.path.exists() else None
        _plain_path(self.legacy)
        if self.legacy.exists():
            raw = self._read(self.legacy, MAX_CONFIG_BYTES)
            old = validate_servers(json.loads(raw))
            if current is not None and old != current:
                raise McpStoreError("旧 MCP 配置与私密配置不同；请维护者核对，两个副本均已保留。")
            if current is None:
                self._write(old)
                current = old
            # Recheck after encrypted read-back; never remove a concurrently replaced file.
            if self._read(self.legacy, MAX_CONFIG_BYTES) != raw:
                raise McpStoreError("旧 MCP 配置在迁移时发生变化，已保留原文件。")
            self.legacy.unlink()
        return current or []

    def load(self):
        try:
            with self._locked():
                return self._load()
        except McpStoreError:
            raise
        except Exception:
            raise McpStoreError("无法读取或迁移 MCP 私密配置；原副本不会被当作损坏配置清除。") from None

    def save(self, servers):
        try:
            with self._locked():
                result = validate_servers(servers, self._load())
                self._write(result)
                return summaries(result)
        except McpStoreError:
            raise
        except Exception:
            raise McpStoreError("无法保存 MCP 私密配置，请检查本机目录和 Windows 登录用户。") from None

    def _revision(self):
        # Hash randomized ciphertext rather than exposing a digest of credentials.
        return hashlib.sha256(self._read(self.path, MAX_CONFIG_BYTES + 16384)).hexdigest() if self.path.exists() else "0" * 64

    def read_versioned(self):
        try:
            with self._locked():
                servers = self._load()
                return self._revision(), servers
        except McpStoreError:
            raise
        except Exception:
            raise McpStoreError("无法读取 MCP 私密配置。") from None

    def edit(self, revision, transform):
        """Compare and replace under the same OS lock used by existing CLI saves."""
        try:
            with self._locked():
                previous = self._load()
                if not isinstance(revision, str) or revision != self._revision():
                    raise McpRevisionConflict("MCP 配置已变化，请刷新后重新操作。")
                # The settings layer explicitly merges credentials only for an unchanged target.
                updated = validate_servers(transform(previous))
                self._write(updated)
                return self._revision(), updated
        except McpStoreError:
            raise
        except Exception:
            raise McpStoreError("无法保存 MCP 私密配置。") from None
