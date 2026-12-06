"""Bounded, identity-pinned runner for the packaged pure configuration helper.

The caller owns source authorization, capture/revalidation and result publication.
Original TOML travels only on stdin; failures expose fixed identifiers, never data.
"""
from __future__ import annotations

import asyncio
import hashlib
from concurrent.futures import Future
from contextlib import contextmanager, ExitStack
import json
import mmap
import os
import re
from pathlib import Path
import stat
import subprocess
import threading
import time

from .artifact_access import file_identity, open_registered_file, validate_local_artifact

RELEASE = {
    "path": "tools/local_agent/vendor/configuration-helper/0.157.1/protocol-3/windows-x64/workbench_config_helper.exe",
    "sha256": "774f53fec766740a0a2b3c6f8e9fa6abdcc07a58293b38336a1fe13daee73830",
    "size": 14666240,
    "protocol": 3,
    "validator": "codex-config/rust-v0.157.1",
}

MAX_INPUT = 16 * 1024 * 1024
MAX_OUTPUT = 64 * 1024
MAX_STDERR = 8 * 1024
_SLOTS = threading.BoundedSemaphore(2)
_FIELDS = {
    "approval_policy", "sandbox_mode", "sandbox_workspace_write.network_access",
    "web_search", "model_verbosity", "model_reasoning_summary", "approvals_reviewer",
}
_ENUMS = {
    "approval_policy": {"on-request", "untrusted", "never"},
    "sandbox_mode": {"read-only", "workspace-write", "danger-full-access"},
    "web_search": {"disabled", "cached", "indexed", "live"},
    "model_verbosity": {"low", "medium", "high"},
    "model_reasoning_summary": {"auto", "concise", "detailed", "none"},
    "approvals_reviewer": {"user", "auto_review"},
}
_GRANULAR = {
    "sandbox_approval", "rules", "skill_approval", "request_permissions", "mcp_elicitations",
}
_CHAT_FIELDS = {"model", "model_reasoning_effort"}
_ALLOWLISTS = {
    "allowedApprovalPolicies": "approval_policy", "allowedApprovalsReviewers": "approvals_reviewer",
    "allowedSandboxModes": "sandbox_mode", "allowedWebSearchModes": "web_search",
}
_UNSUPPORTED = {
    "allowed_login_methods", "allowed_chatgpt_workspaces", "cli_auth_credentials_store",
    "chatgpt_base_url", "sqlite_home", "log_dir", "model_catalog_json", "model_provider",
    "model_providers", "check_for_update_on_startup", "allow_login_shell", "feedback",
    "allowed_approval_policies", "allowed_approvals_reviewers", "allowed_sandbox_modes",
    "allowed_permission_profiles", "default_permissions", "remote_sandbox_config",
    "allowed_web_search_modes", "allow_managed_hooks_only", "allow_browser_and_computer_use",
    "allow_appshots", "allow_remote_control", "computer_use", "browser_use", "in_app_browser",
    "windows", "features", "feature_requirements", "hooks", "mcp_servers", "plugins",
    "marketplaces", "apps", "rules", "enforce_residency", "experimental_network", "application",
    "permissions", "auto_review", "models", "additional_developer_instructions",
    "guardian_policy_config", "guardian_extra_policy", "unknown_requirement",
}


class _ProtocolError(Exception):
    pass


class _DeadlineExpired(Exception):
    pass


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise _ProtocolError()
        result[key] = value
    return result


def _nonfinite(_value):
    raise _ProtocolError()


def _option(field, value):
    if field == "approval_policy" and type(value) is dict:
        granular = value.get("granular")
        return (set(value) == {"granular"} and type(granular) is dict and set(granular) == _GRANULAR
                and all(type(item) is bool for item in granular.values()))
    return type(value) is str and value in _ENUMS[field]


def _policy(value, runtime_response):
    if (type(value) is not dict or set(value) != {"present", "allowlists", "unsupported_fields",
            "startup_compatibility", "runtime_match"} or type(value["present"]) is not bool):
        raise _ProtocolError()
    allowlists = value["allowlists"]
    if type(allowlists) is not dict or set(allowlists) != set(_ALLOWLISTS):
        raise _ProtocolError()
    for key, field in _ALLOWLISTS.items():
        options = allowlists[key]
        if options is not None and (type(options) is not list or any(not _option(field, item) for item in options)):
            raise _ProtocolError()
    unsupported = value["unsupported_fields"]
    if (type(unsupported) is not list or any(type(item) is not str or item not in _UNSUPPORTED for item in unsupported)
            or len(set(unsupported)) != len(unsupported)):
        raise _ProtocolError()
    startup = value["startup_compatibility"]
    if (type(startup) is not dict or set(startup) != {"api_login_allowed", "credentials_store", "model_provider"}
            or type(startup["api_login_allowed"]) is not bool
            or startup["credentials_store"] not in ("unconstrained", "ephemeral", "unsupported")
            or startup["model_provider"] not in ("unconstrained", "workbench", "unsupported")):
        raise _ProtocolError()
    if runtime_response:
        if type(value["runtime_match"]) is not bool:
            raise _ProtocolError()
    elif value["runtime_match"] is not None:
        raise _ProtocolError()


def _schema(raw, layers, *, mode="configuration", runtime_response=False):
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=_object, parse_constant=_nonfinite)
    except (ValueError, UnicodeError, RecursionError):
        raise _ProtocolError() from None
    if type(value) is not dict or type(value.get("version")) is not int or value["version"] != RELEASE["protocol"]:
        raise _ProtocolError()
    state = value.get("status")
    if state in ("invalid", "unavailable"):
        if set(value) != {"version", "status", "error"}:
            raise _ProtocolError()
        error = value["error"]
        if type(error) is not dict or set(error) != {"stage", "layer"}:
            raise _ProtocolError()
        allowed = {"internal"} if state == "unavailable" else {
            "request", "syntax", "paths", "shell_filters", "requirements", "layers", "typed", "profile",
            "user_write", "feature_requirements", "credential_remap",
        }
        if type(error["stage"]) is not str or error["stage"] not in allowed:
            raise _ProtocolError()
        index = error["layer"]
        if index is not None and (type(index) is not int or not 0 <= index < len(layers)):
            raise _ProtocolError()
        if state == "unavailable" and index is not None:
            raise _ProtocolError()
        return value
    expected = {"version", "status", "validator", "projection", "present", "origins"}
    expected.update(("policy", "chat_defaults"))
    if state != "valid" or set(value) != expected:
        raise _ProtocolError()
    if value["validator"] != RELEASE["validator"]:
        raise _ProtocolError()
    _policy(value["policy"], runtime_response)
    if mode == "policy":
        if any(value[key] is not None for key in ("projection", "present", "origins", "chat_defaults")):
            raise _ProtocolError()
        return value
    chat = value["chat_defaults"]
    if (type(chat) is not dict or set(chat) != {"values", "present", "origins"}
            or any(type(chat[key]) is not dict or set(chat[key]) != _CHAT_FIELDS for key in chat)):
        raise _ProtocolError()
    for field in _CHAT_FIELDS:
        item, present, index = chat["values"][field], chat["present"][field], chat["origins"][field]
        if (item is not None and (type(item) is not str or field == "model_reasoning_effort" and not item)
                or type(present) is not bool or present != (item is not None)
                or index is not None and (type(index) is not int or not 0 <= index < len(layers)
                    or not layers[index]["enabled"] or not present)):
            raise _ProtocolError()
    for key in ("projection", "present", "origins"):
        if type(value[key]) is not dict or set(value[key]) != _FIELDS:
            raise _ProtocolError()
    for field in _FIELDS:
        projection = value["projection"][field]
        if projection is not None:
            if field == "sandbox_workspace_write.network_access":
                if type(projection) is not bool:
                    raise _ProtocolError()
            elif not _option(field, projection):
                raise _ProtocolError()
        present = value["present"][field]
        index = value["origins"][field]
        if type(present) is not bool:
            raise _ProtocolError()
        if index is not None:
            if type(index) is not int or not 0 <= index < len(layers) or not layers[index]["enabled"] or not present:
                raise _ProtocolError()
    return value


def _encoded_request(request, *, deadline=None, cancel=None):
    def check_deadline():
        if (deadline is not None and time.monotonic() >= deadline) or (cancel is not None and cancel.is_set()):
            raise _DeadlineExpired()

    check_deadline()
    if type(request) is not dict or type(request.get("layers")) is not list:
        raise _ProtocolError()
    if RELEASE["protocol"] == 3:
        required = {"version", "mode", "base_dir", "home_dir", "layers", "requirements_base_dir"}
        if (not required.issubset(request) or set(request) - required - {
                    "requirements_text", "hostname", "auth", "native_requirements_response", "user_write_original_content"}
                or type(request["version"]) is not int or request["version"] != 3
                or request["mode"] not in ("configuration", "policy", "user_write")
                or any(type(request[key]) is not str or not Path(request[key]).is_absolute()
                       or "\0" in request[key] for key in ("base_dir", "home_dir", "requirements_base_dir"))
                or request.get("requirements_text") is not None and
                    (type(request["requirements_text"]) is not str or len(request["requirements_text"]) > MAX_INPUT)
                or request.get("hostname") is not None and type(request["hostname"]) is not str):
            raise _ProtocolError()
        original = request.get("user_write_original_content")
        if (request["mode"] == "user_write" and type(original) is not str
                or request["mode"] != "user_write" and original is not None
                or type(original) is str and len(original) > MAX_INPUT):
            raise _ProtocolError()
        auth = request.get("auth", {})
        if (type(auth) is not dict or set(auth) - {"forced_login_method", "forced_workspaces"}
                or auth.get("forced_login_method") not in (None, "api", "chatgpt")
                or auth.get("forced_workspaces") is not None and
                (type(auth["forced_workspaces"]) is not list or
                 any(type(item) is not str for item in auth["forced_workspaces"]))):
            raise _ProtocolError()
        native = request.get("native_requirements_response")
        if native is not None and (type(native) is not dict or set(native) != {"requirements"}
                or native["requirements"] is not None and type(native["requirements"]) is not dict):
            raise _ProtocolError()
    layers = request["layers"]
    if any(type(layer) is not dict or type(layer.get("enabled")) is not bool for layer in layers):
        raise _ProtocolError()
    if RELEASE["protocol"] == 3:
        for layer in layers:
            check_deadline()
            if (set(layer) != {"id", "kind", "base_dir", "content", "enabled", "profile"}
                    or type(layer["id"]) is not str or not layer["id"] or len(layer["id"].encode("utf-8")) > 256
                    or layer["kind"] not in ("system", "user", "project", "session_flags")
                    or type(layer["base_dir"]) is not str or not Path(layer["base_dir"]).is_absolute()
                    or "\0" in layer["base_dir"] or type(layer["content"]) is not str or len(layer["content"]) > MAX_INPUT
                    or layer["profile"] is not None and (layer["kind"] != "user" or type(layer["profile"]) is not str
                        or re.fullmatch(r"[A-Za-z0-9_-]+", layer["profile"]) is None)):
                raise _ProtocolError()
        if request["mode"] == "user_write" and (not any(layer["kind"] == "user" for layer in layers)
                or any(layer["kind"] not in ("system", "user") for layer in layers)):
            raise _ProtocolError()
    output = bytearray()
    for part in json.JSONEncoder(ensure_ascii=False, allow_nan=False, separators=(",", ":")).iterencode(request):
        check_deadline()
        encoded = part.encode("utf-8")
        if len(output) + len(encoded) > MAX_INPUT:
            raise _ProtocolError()
        output.extend(encoded)
    check_deadline()
    return bytes(output), layers


def _digest(stream, deadline, cancel):
    digest = hashlib.sha256()
    with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as mapped, memoryview(mapped) as data:
        for offset in range(0, len(data), 1024 * 1024):
            if cancel.is_set() or time.monotonic() >= deadline:
                return None
            digest.update(data[offset:offset + 1024 * 1024])
    return digest.hexdigest()


@contextmanager
def _directory_pin(path):
    """Pin one lexical directory against rename, without following reparse points."""
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
        ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR,
        wintypes.DWORD, wintypes.DWORD]
    kernel.GetFinalPathNameByHandleW.restype = wintypes.DWORD
    # No DELETE sharing; permit unrelated directory readers/writers. Each parent
    # is already pinned before its child is opened. No directory is created here.
    handle = kernel.CreateFileW("\\\\?\\" + str(path), 0, 3, None, 3, 0x02200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise OSError("Executable directory is unavailable")
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        size = kernel.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
        details = path.lstat()
        if (not 0 < size < len(buffer)
                or os.path.normcase(buffer.value.removeprefix("\\\\?\\")) != os.path.normcase(str(path))
                or not stat.S_ISDIR(details.st_mode)
                or getattr(details, "st_file_attributes", 0) & 0x400):
            raise ValueError("Executable directory identity is invalid")
        yield
    finally:
        kernel.CloseHandle(handle)


@contextmanager
def _pinned_executable(root, deadline, cancel):
    if os.name != "nt":
        raise ValueError("Configuration helper requires Windows")
    path = Path(root) / RELEASE["path"]
    if not path.is_absolute():
        raise ValueError("Executable root must be absolute")
    # Validate all components before pinning; pin from the volume root down.
    path = validate_local_artifact(path)
    with ExitStack() as stack:
        for directory in reversed(path.parents):
            if cancel.is_set() or time.monotonic() >= deadline:
                raise TimeoutError()
            stack.enter_context(_directory_pin(directory))
        identity = file_identity(path.stat())
        if identity["st_size"] != RELEASE["size"]:
            raise ValueError("Executable size mismatch")
        stream = stack.enter_context(open_registered_file(path, identity))
        if _digest(stream, deadline, cancel) != RELEASE["sha256"]:
            raise ValueError("Executable digest mismatch")
        yield path


async def prepare_first_read(root):
    """Prepare the executable at startup; return pending cleanup if Windows stalls in process creation."""
    if os.name != "nt":
        return
    from .configuration_requirements_reader import READ_SECONDS
    base = str(root)
    request = {"version": RELEASE["protocol"], "mode": "policy", "layers": [],
               "base_dir": base, "home_dir": base, "requirements_base_dir": base}
    # No user configuration is read or cached. Normal reads still use fresh inputs.
    cancelled = threading.Event()
    deadline = time.monotonic() + READ_SECONDS

    def prepare():
        try:
            from .suggestion_metadata import parse_toml
            parse_toml('')
        except (OSError, ValueError, ImportError, KeyError, TypeError):
            # If installation data is unavailable, the actual read reports the error.
            pass
        if not cancelled.is_set() and time.monotonic() < deadline:
            run_helper(root, request, deadline=deadline, cancel_event=cancelled)

    worker = asyncio.create_task(asyncio.to_thread(prepare))
    try:
        await asyncio.wait({worker}, timeout=READ_SECONDS)
    except asyncio.CancelledError:
        cancelled.set()
        await worker
        raise
    if worker.done():
        worker.result()
        return
    cancelled.set()
    return worker


class _SummaryInput:
    def __init__(self):
        self.ready = threading.Event()
        self.request = None


@contextmanager
def prepare_summary(root, *, deadline, cancel_event):
    """Warm a one-shot reader on a free slot. Its stdin stays empty until supply()."""
    if not _SLOTS.acquire(blocking=False):
        yield None
        return
    pending = _SummaryInput()
    outcome = Future()

    def start():
        try:
            outcome.set_result(run_helper(root, pending, deadline=deadline, cancel_event=cancel_event))
        except BaseException as error:
            outcome.set_exception(error)
        finally:
            # A stalled source read must not retain this global slot after reaping.
            _SLOTS.release()

    def supply(request):
        pending.request = request
        pending.ready.set()
        return outcome.result()

    worker = threading.Thread(target=start, name='890-summary-helper', daemon=True)
    try:
        worker.start()
    except BaseException:
        _SLOTS.release()
        raise
    try:
        yield supply
    finally:
        pending.ready.set()
        worker.join()


def run_helper(root, request, *, deadline, cancel_event=None):
    """Return safe protocol data or fixed transport failure; never publish it.

    Caller waits in its existing bounded owner worker. The global slot remains
    held through synchronous kill/wait/pipe cleanup, measured as a cleanup tail.
    """
    started = time.monotonic()
    cancel = cancel_event if cancel_event is not None else threading.Event()
    if type(deadline) not in (int, float) or not float("-inf") < deadline < float("inf"):
        raise ValueError("A finite monotonic deadline is required")
    process = None
    workers = []
    slot_owned = False
    response = None
    terminal_at = None
    executable_grant = ExitStack()

    def result(state, reason=None, payload=None):
        nonlocal response, terminal_at
        terminal_at = time.monotonic()
        response = {"state": state, "elapsed_ms": round((terminal_at - started) * 1000, 3),
                    "cleanup_completed": process is None}
        if reason is not None:
            response["reason"] = reason
        if payload is not None:
            response["result"] = payload
        return response

    def expired():
        return "cancelled" if cancel.is_set() else "timeout" if time.monotonic() >= deadline else None

    def encode():
        nonlocal encoded, layers
        try:
            encoded, layers = _encoded_request(request, deadline=deadline, cancel=cancel)
            return True
        except _DeadlineExpired:
            result(expired())
        except (ValueError, TypeError, UnicodeError, RecursionError, _ProtocolError):
            result("protocol_error", "request")
        return False

    pending = request if type(request) is _SummaryInput else None
    encoded, layers = None, None
    try:
        if expired():
            return result(expired())
        if pending is None:
            if not encode():
                return response
            while not _SLOTS.acquire(timeout=min(0.01, max(0, deadline - time.monotonic()))):
                if expired():
                    return result(expired(), "slot_wait")
            slot_owned = True
        if expired():
            return result(expired())
        try:
            path = executable_grant.enter_context(_pinned_executable(root, deadline, cancel))
        except (OSError, ValueError, TypeError):
            return result(expired() or "unavailable", "executable_identity")
        if expired():
            return result(expired())
        # Explicit home_dir in protocol controls home expansion. Do not inherit
        # personal configuration, proxy, debugging or loader-override variables.
        env = {name: os.environ[name] for name in ("SystemRoot", "WINDIR", "TEMP", "TMP") if name in os.environ}
        env["PATH"] = str(path.parent)
        try:
            process = subprocess.Popen([str(path)], cwd=str(path.parent), env=env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                shell=False, close_fds=True, bufsize=0,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError:
            return result("unavailable", "spawn")

        # Process creation can itself cross the caller's deadline. Never send
        # a stale request; the existing finally still reaps this exact child.
        if expired():
            return result(expired())

        if pending is not None:
            while not pending.ready.wait(min(0.01, max(0, deadline - time.monotonic()))):
                if expired():
                    return result(expired())
            if expired() or pending.request is None:
                return result(expired() or "cancelled")
            request = pending.request
            if not encode():
                return response
            if expired():
                return result(expired())

        stdout = bytearray()
        stderr_count = [0]
        fault = threading.Event()

        def reader(stream, cap, output=None):
            count = 0
            try:
                while True:
                    part = stream.read(min(4096, cap + 1 - count))
                    if not part:
                        return
                    count += len(part)
                    if count > cap:
                        fault.set()
                        return
                    if output is not None:
                        output.extend(part)
                    else:
                        stderr_count[0] = count
            except OSError:
                fault.set()
            finally:
                stream.close()

        def writer():
            try:
                remaining = memoryview(encoded)
                while remaining:
                    written = process.stdin.write(remaining)
                    if not written:
                        raise OSError()
                    remaining = remaining[written:]
            except OSError:
                fault.set()
            finally:
                process.stdin.close()

        workers = [threading.Thread(target=writer, daemon=True),
                   threading.Thread(target=reader, args=(process.stdout, MAX_OUTPUT, stdout), daemon=True),
                   threading.Thread(target=reader, args=(process.stderr, MAX_STDERR), daemon=True)]
        for worker in workers:
            worker.start()

        while process.poll() is None:
            state = expired()
            if state or fault.is_set():
                return result(state or "protocol_error", None if state else "pipe_limit_or_io")
            cancel.wait(min(0.005, max(0, deadline - time.monotonic())))
        process.wait()
        for worker in workers:
            worker.join()
        if expired():
            return result(expired())
        if fault.is_set() or stderr_count[0] or process.returncode != 0:
            return result("unavailable", "process_protocol")
        try:
            payload = _schema(bytes(stdout), layers, mode=request.get("mode", "configuration"),
                runtime_response=request.get("native_requirements_response") is not None)
        except _ProtocolError:
            return result("protocol_error", "response")
        if expired():
            return result(expired())
        return result(payload["status"], payload=payload)
    finally:
        if process is not None:
            if process.poll() is None:
                try:
                    process.kill()
                except OSError:
                    pass
            process.wait()
            for worker in workers:
                if worker.ident is not None:
                    worker.join()
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()
        executable_grant.close()
        if slot_owned:
            _SLOTS.release()
        if response is not None:
            finished = time.monotonic()
            response["cleanup_completed"] = True
            response["cleanup_ms"] = round((finished - terminal_at) * 1000, 3)
            response["elapsed_ms"] = round((finished - started) * 1000, 3)

