"""Thread-safe JSONL RPC over an owned local process's standard streams.

This module only transports messages. It neither chooses tools nor approves them.
Pass a complete ``env`` to isolate credentials/configuration from the host process.
Server requests and notifications share ``next_event``; answering a request is an
explicit caller operation, so a pending question never blocks the stdout reader.
"""
from __future__ import annotations

import codecs
import ctypes
import json
import math
import os
import queue
import re
import signal
import subprocess
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional, Sequence


class TransportError(RuntimeError):
    """A process or protocol failure, with no raw process output in its message."""


class TransportClosedError(TransportError):
    pass


class TransportTimeoutError(TransportError, TimeoutError):
    pass


class TransportStartError(TransportError):
    def __init__(self, *, cleanup_transport=None):
        # Private retry owner only; never serialize or include it in diagnostics.
        self.cleanup_transport = cleanup_transport
        super().__init__("Cannot start the local agent process.")


class RpcError(TransportError):
    def __init__(self, code: Any, message: str, data: Any = None):
        super().__init__(message)
        self.code = code
        self.data = data


@dataclass
class _Pending:
    ready: threading.Event = field(default_factory=threading.Event)
    result: Any = None
    error: Optional[BaseException] = None
    abandoned: bool = False


def _remaining(deadline):
    if type(deadline) not in (int, float) or not math.isfinite(deadline):
        raise ValueError("Invalid local agent request deadline.")
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TransportTimeoutError("The local agent request deadline expired.")
    return remaining


class _WindowsJob:
    """Retain the job until every owned process has stopped."""

    def __init__(self, *, name=None):
        from ctypes import wintypes

        class BasicLimits(ctypes.Structure):
            _fields_ = [
                ("process_time", ctypes.c_longlong), ("job_time", ctypes.c_longlong),
                ("flags", wintypes.DWORD), ("minimum_working_set", ctypes.c_size_t),
                ("maximum_working_set", ctypes.c_size_t), ("active_processes", wintypes.DWORD),
                ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
                ("scheduling", wintypes.DWORD),
            ]

        class IoCounters(ctypes.Structure):
            _fields_ = [(name, ctypes.c_ulonglong) for name in
                        ("read_ops", "write_ops", "other_ops", "read_bytes", "write_bytes", "other_bytes")]

        class ExtendedLimits(ctypes.Structure):
            _fields_ = [("basic", BasicLimits), ("io", IoCounters),
                        ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                        ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t)]

        class BasicAccounting(ctypes.Structure):
            _fields_ = [(name, ctypes.c_longlong) for name in
                        ("user_time", "kernel_time", "period_user_time", "period_kernel_time")] + [
                            (name, wintypes.DWORD) for name in
                            ("page_faults", "total_processes", "active_processes", "terminated_processes")]

        self._accounting_type = BasicAccounting
        self._member_handles = []

        self.api = ctypes.WinDLL("kernel32", use_last_error=True)
        self.api.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        self.api.CreateJobObjectW.restype = wintypes.HANDLE
        self.api.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        self.api.SetInformationJobObject.restype = wintypes.BOOL
        self.api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.api.OpenProcess.restype = wintypes.HANDLE
        self.api.IsProcessInJob.argtypes = [wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL)]
        self.api.IsProcessInJob.restype = wintypes.BOOL
        self.api.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        self.api.WaitForSingleObject.restype = wintypes.DWORD
        self.api.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        self.api.AssignProcessToJobObject.restype = wintypes.BOOL
        self.api.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
        self.api.TerminateJobObject.restype = wintypes.BOOL
        self.api.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
                                                       wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
        self.api.QueryInformationJobObject.restype = wintypes.BOOL
        self.api.CloseHandle.argtypes = [wintypes.HANDLE]
        self.api.CloseHandle.restype = wintypes.BOOL
        ctypes.set_last_error(0)
        self.handle = self.api.CreateJobObjectW(None, name)
        if self.handle and name is not None and ctypes.get_last_error() == 183:
            self.api.CloseHandle(self.handle)
            self.handle = None
            raise TransportError("The owned process group already exists.")
        if not self.handle:
            raise TransportError("Cannot create the local agent process group.")
        limits = ExtendedLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not self.api.SetInformationJobObject(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            self.close()
            raise TransportError("Cannot configure the local agent process group.")

    def assign(self, pid: int):
        process = self.api.OpenProcess(0x0100 | 0x0001, False, pid)  # SET_QUOTA | TERMINATE
        if not process:
            raise TransportError("Cannot attach the local agent process group.")
        try:
            if not self.api.AssignProcessToJobObject(self.handle, process):
                raise TransportError("Cannot attach the local agent process group.")
        finally:
            self.api.CloseHandle(process)

    def _hold_members(self):
        # Job accounting can reach zero before process handles become signaled.
        # Retain object handles so a reused PID cannot satisfy the exit check.
        from ctypes import wintypes
        capacity = 16
        while True:
            data = ctypes.create_string_buffer(8 + capacity * ctypes.sizeof(ctypes.c_size_t))
            if self.api.QueryInformationJobObject(self.handle, 3, data, len(data), None):
                count = ctypes.c_uint32.from_buffer(data, 4).value
                if count > capacity:
                    raise TransportError("Cannot enumerate the local agent process group.")
                pids = list((ctypes.c_size_t * count).from_buffer(data, 8))
                break
            if ctypes.get_last_error() != 234 or capacity >= 65536:  # ERROR_MORE_DATA
                raise TransportError("Cannot enumerate the local agent process group.")
            capacity *= 2
        for pid in pids:
            process = self.api.OpenProcess(0x100000 | 0x0400, False, pid)  # SYNCHRONIZE | QUERY_INFORMATION
            if not process:
                if ctypes.get_last_error() == 87:  # The process object has already exited.
                    continue
                raise TransportError("Cannot retain the local agent process identity.")
            member = wintypes.BOOL()
            if not self.api.IsProcessInJob(process, self.handle, ctypes.byref(member)):
                self.api.CloseHandle(process)
                raise TransportError("Cannot verify the local agent process identity.")
            if member.value:
                self._member_handles.append(process)
            else:
                self.api.CloseHandle(process)

    def close(self, *, deadline=None):
        if self.handle:
            self._hold_members()
            if not self.api.TerminateJobObject(self.handle, 1):
                raise TransportError("Cannot stop the local agent process group.")
            deadline = time.monotonic() + 5.0 if deadline is None else deadline
            self._hold_members()
            while True:
                accounting = self._accounting_type()
                if not self.api.QueryInformationJobObject(
                        self.handle, 1, ctypes.byref(accounting), ctypes.sizeof(accounting), None):
                    raise TransportError("Cannot verify the local agent process group stopped.")
                if accounting.active_processes == 0:
                    break
                if time.monotonic() >= deadline:
                    raise TransportError("The local agent process group did not stop.")
                time.sleep(.01)
            for process in self._member_handles:
                remaining = max(0, int((deadline - time.monotonic()) * 1000))
                if self.api.WaitForSingleObject(process, remaining) != 0:
                    raise TransportError("The local agent process did not finish exiting.")
            while self._member_handles:
                if not self.api.CloseHandle(self._member_handles[-1]):
                    raise TransportError("Cannot close the local agent process identity.")
                self._member_handles.pop()
            if not self.api.CloseHandle(self.handle):
                raise TransportError("Cannot close the local agent process group.")
            self.handle = None


class StdioJsonRpcTransport:
    """Own a JSONL RPC process. ``close`` terminates its entire process group.

    Request timeouts remove only their pending response; they do not implicitly
    interrupt model turns. Send the runtime's explicit interrupt RPC when needed.
    No wire payload is logged. ``stderr_tail`` redacts supplied secrets and values
    of credential-named environment variables before retaining a bounded tail.
    """

    _MAX_MESSAGE_BYTES = 16 * 1024 * 1024
    _END = object()

    def __init__(self, command: Sequence[str], *, cwd: Optional[str] = None,
                 env: Optional[Mapping[str, str]] = None, redact_values: Sequence[str] = (),
                 stderr_limit: int = 8192, owner_lease=None):
        if isinstance(command, (str, bytes)) or not command:
            raise ValueError("command must be a non-empty argument list")
        if stderr_limit < 0:
            raise ValueError("stderr_limit must be non-negative")
        process_env = dict(os.environ if env is None else env)
        credential_name = re.compile(r"api.?key|token|password|secret|auth|credential", re.I)
        secrets = list(redact_values) + [value for key, value in process_env.items() if credential_name.search(key)]
        self._secrets = sorted({value for value in secrets if value}, key=len, reverse=True)
        self._stderr_limit = stderr_limit
        self._stderr = ""
        self._lock = threading.Lock()
        self._process_lock = threading.Lock()
        self._pending: dict[int, _Pending] = {}
        self._events: queue.Queue = queue.Queue()
        self._outbound: queue.Queue = queue.Queue()
        self._next_id = 1
        self._terminal: Optional[TransportError] = None
        self._graceful_close = False
        self._close_deadline = None
        self.close_reason = None
        if owner_lease is not None:
            from .owner_process_lease import OwnerProcessLease, OwnerHostProcessLease
            if type(owner_lease) not in (OwnerProcessLease, OwnerHostProcessLease) or os.name != "nt":
                raise TransportError("Invalid private process owner.")
        self._owner_lease = owner_lease
        self._job = _WindowsJob() if os.name == "nt" and owner_lease is None else None
        self._job_assigned = False
        self._process = None
        self._threads = []
        creation = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt" else 0
        if owner_lease is not None:
            creation |= 0x00000004  # CREATE_SUSPENDED; no descendant before Job assignment.
        try:
            if owner_lease is not None:
                self._job = _WindowsJob(name=owner_lease.starting())
            self._process = subprocess.Popen(
                list(command), cwd=cwd, env=process_env, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False,
                creationflags=creation, start_new_session=os.name != "nt",
            )
            if owner_lease is not None and type(owner_lease) is OwnerHostProcessLease:
                owner_lease.spawned(self._process)
            if self._job:
                self._job.assign(self._process.pid)
                self._job_assigned = True
                if owner_lease is not None:
                    owner_lease.assigned()
                    from .owner_process_lease import resume_owned_process
                    resume_owned_process(self._process)
            self._threads = [
                threading.Thread(target=self._read_stdout, name="local-agent-stdout", daemon=True),
                threading.Thread(target=self._read_stderr, name="local-agent-stderr", daemon=True),
                threading.Thread(target=self._write_stdin, name="local-agent-stdin", daemon=True),
                threading.Thread(target=self._watch_process, name="local-agent-exit", daemon=True),
            ]
            for thread in self._threads:
                thread.start()
        except Exception:
            try:
                self.close()
            except Exception:
                raise TransportStartError(cleanup_transport=self) from None
            # Popen exceptions can contain arguments, paths, or credential values.
            raise TransportStartError() from None

    @property
    def pid(self) -> int:
        return self._process.pid

    @property
    def returncode(self) -> Optional[int]:
        return self._process.poll()

    @property
    def stderr_tail(self) -> str:
        with self._lock:
            return self._stderr

    def _redact(self, text: str) -> str:
        for secret in self._secrets:
            text = text.replace(secret, "[REDACTED]")
        text = re.sub(r"(?i)\bBearer\s+\S+", "Bearer [REDACTED]", text)
        text = re.sub(r"\bsk-[A-Za-z0-9_-]{8,}", "[REDACTED]", text)
        text = re.sub(r"(?i)((?:api[_-]?key|token|password|secret|authorization)[\"']?\s*[:=]\s*[\"']?)[^\s\"',;]+",
                      r"\1[REDACTED]", text)
        text = re.sub(r"(https?://)[^/\s:@]+:[^/\s@]+@", r"\1[REDACTED]@", text)
        return text

    def _finish(self, error: TransportError):
        with self._lock:
            if self._terminal is not None:
                return
            self._terminal = error
            pending = list(self._pending.values())
            self._pending.clear()
            for waiter in pending:
                waiter.error = error
                waiter.ready.set()
            self._events.put(self._END)
            self._outbound.put(self._END)

    def _prune_abandoned(self):
        # All dictionary mutation stays under _lock. A timed-out caller never
        # waits past its deadline just to remove its own response slot.
        for request_id, waiter in tuple(self._pending.items()):
            if waiter.abandoned:
                self._pending.pop(request_id, None)

    def _write(self, message: dict, pending_id: Optional[int] = None, *, deadline=None):
        encoded = (json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        if deadline is not None:
            if not self._lock.acquire(timeout=_remaining(deadline)):
                raise TransportTimeoutError("Timed out waiting for local agent transport ownership.")
            try:
                self._prune_abandoned()
                if self._terminal is not None:
                    raise self._terminal
                # Queue.put(timeout) does not bound its initial mutex wait.
                # This existing queue is unbounded (maxsize=0); preserve its
                # put/notify bookkeeping under a deadline-bounded mutex.
                if not self._outbound.mutex.acquire(timeout=_remaining(deadline)):
                    raise TransportTimeoutError("Timed out queuing a local agent message.")
                try:
                    _remaining(deadline)
                    self._outbound._put((encoded, pending_id, deadline))
                    self._outbound.unfinished_tasks += 1
                    self._outbound.not_empty.notify()
                finally:
                    self._outbound.mutex.release()
            finally:
                self._lock.release()
            return
        with self._lock:
            self._prune_abandoned()
            if self._terminal is not None:
                raise self._terminal
            self._outbound.put((encoded, pending_id))

    def _write_stdin(self):
        try:
            # A full stdin pipe must not keep a caller stuck beyond its RPC timeout.
            while True:
                item = self._outbound.get()
                if item is self._END:
                    return
                encoded, pending_id = item[:2]
                deadline = item[2] if len(item) == 3 else None
                with self._lock:
                    self._prune_abandoned()
                    if self._terminal is not None:
                        return
                    if pending_id is not None and pending_id not in self._pending:
                        continue  # Expired before writing; do not start stale work.
                if deadline is not None and time.monotonic() >= deadline:
                    continue
                try:
                    # Once a buffered pipe write starts, it and its flush must
                    # drain together. They cannot be preempted by this deadline;
                    # the requesting caller still rejects a late response.
                    self._process.stdin.write(encoded)
                    self._process.stdin.flush()
                except (OSError, ValueError):
                    self._finish(TransportClosedError("The local agent input stream is closed."))
                    self._terminate_tree()
                    return
        finally:
            if self._graceful_close:
                # Only the writer owns this buffered stream. A blocked write
                # must not make the closing caller block inside stream.close().
                try:
                    self._process.stdin.close()
                except (OSError, ValueError):
                    pass

    def _request_before(self, method, params, timeout, deadline):
        _remaining(deadline)
        if timeout is not None:
            if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout < 0:
                raise ValueError("Invalid local agent request timeout.")
            deadline = min(deadline, time.monotonic() + timeout)
        waiter = _Pending()
        if not self._lock.acquire(timeout=_remaining(deadline)):
            raise TransportTimeoutError("Timed out waiting for local agent transport ownership.")
        try:
            _remaining(deadline)
            self._prune_abandoned()
            if self._terminal is not None:
                raise self._terminal
            request_id = self._next_id
            self._next_id += 1
            self._pending[request_id] = waiter
        finally:
            self._lock.release()
        try:
            self._write({"id": request_id, "method": method, "params": params},
                        pending_id=request_id, deadline=deadline)
            if not waiter.ready.wait(_remaining(deadline)):
                raise TransportTimeoutError("Timed out waiting for a local agent response.")
            _remaining(deadline)
            if waiter.error is not None:
                raise waiter.error
            return waiter.result
        finally:
            waiter.abandoned = True
            if self._lock.acquire(blocking=False):
                try:
                    self._prune_abandoned()
                finally:
                    self._lock.release()

    def request(self, method: str, params: Any = None, *, timeout: Optional[float] = 30.0, deadline=None) -> Any:
        if deadline is not None:
            return self._request_before(method, params, timeout, deadline)
        waiter = _Pending()
        with self._lock:
            self._prune_abandoned()
            if self._terminal is not None:
                raise self._terminal
            request_id = self._next_id
            self._next_id += 1
            self._pending[request_id] = waiter
        try:
            self._write({"id": request_id, "method": method, "params": params}, pending_id=request_id)
        except Exception:
            with self._lock:
                self._pending.pop(request_id, None)
            raise
        if not waiter.ready.wait(timeout):
            with self._lock:
                if not waiter.ready.is_set():
                    self._pending.pop(request_id, None)
                    raise TransportTimeoutError("Timed out waiting for a local agent response.")
        if waiter.error is not None:
            raise waiter.error
        return waiter.result

    def notify(self, method: str, params: Any = None):
        self._write({"method": method, "params": params})

    def respond(self, request_id: Any, result: Any = None, *, error: Optional[dict] = None, deadline=None):
        message = {"id": request_id}
        message["error" if error is not None else "result"] = error if error is not None else result
        if deadline is None:
            self._write(message)
        else:
            self._write(message, deadline=deadline)

    def next_event(self, timeout: Optional[float] = None) -> dict:
        try:
            event = self._events.get(timeout=timeout)
        except queue.Empty:
            raise TransportTimeoutError("Timed out waiting for a local agent event.") from None
        if event is self._END:
            self._events.put(self._END)  # Wake additional consumers as well.
            raise self._terminal
        return event

    def _read_message(self):
        raw = self._process.stdout.readline(self._MAX_MESSAGE_BYTES + 1)
        if len(raw) > self._MAX_MESSAGE_BYTES:
            raise ValueError("oversized message")
        return raw

    def _queue_event(self, message):
        self._events.put(message)

    def _read_stdout(self):
        failure = TransportClosedError("The local agent output stream is closed.")
        try:
            while True:
                raw = self._read_message()
                if not raw:
                    break
                if not raw.strip():
                    continue
                message = json.loads(raw)
                if not isinstance(message, dict):
                    raise ValueError("non-object message")
                if isinstance(message.get("method"), str):
                    self._queue_event(message)
                    continue
                if "id" not in message or not ("result" in message or "error" in message):
                    raise ValueError("invalid response")
                if "error" in message and not isinstance(message["error"], dict):
                    raise ValueError("invalid error response")
                with self._lock:
                    self._prune_abandoned()
                    waiter = self._pending.pop(message["id"], None)
                    if waiter is None:
                        continue  # A timed-out request may still finish remotely.
                    if "error" in message:
                        error = message["error"]
                        waiter.error = RpcError(error.get("code"), self._redact(str(error.get("message", "Agent RPC failed."))),
                                                error.get("data"))
                    else:
                        waiter.result = message["result"]
                    waiter.ready.set()
        except (OSError, ValueError, TypeError, UnicodeError):
            failure = TransportError("The local agent sent an invalid JSONL message.")
        finally:
            self._finish(failure)
            if not self._graceful_close or not isinstance(failure, TransportClosedError):
                if self._graceful_close:
                    self.close_reason = 'transport_fault_forced'
                self._terminate_tree()

    def _append_stderr(self, line: str):
        safe = self._redact(line)
        with self._lock:
            encoded = (self._stderr + safe).encode("utf-8")
            self._stderr = encoded[-self._stderr_limit:].decode("utf-8", errors="ignore") if self._stderr_limit else ""

    def _read_stderr(self):
        # Buffer one line before redaction so a credential split across pipe reads
        # cannot appear briefly in stderr_tail. Discard oversized lines entirely.
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        pending = ""
        dropping = False
        limit = max(self._stderr_limit * 2, 1024)
        try:
            while True:
                chunk = self._process.stderr.read1(1024)
                if not chunk:
                    pending += decoder.decode(b"", final=True)
                    if pending and not dropping:
                        self._append_stderr(pending)
                    break
                pending += decoder.decode(chunk)
                while "\n" in pending:
                    line, pending = pending.split("\n", 1)
                    if not dropping:
                        self._append_stderr(line + "\n" if len(line) <= limit else "[stderr line omitted: limit exceeded]\n")
                    dropping = False
                if len(pending) > limit:
                    if not dropping:
                        self._append_stderr("[stderr line omitted: limit exceeded]\n")
                    pending = ""
                    dropping = True
        except (OSError, ValueError):
            pass

    def _terminate_tree(self, *, strict=False):
        deadline = self._close_deadline
        acquired = (self._process_lock.acquire() if deadline is None else
                    self._process_lock.acquire(timeout=max(0.0, deadline - time.monotonic())))
        if not acquired:
            if strict:
                raise TransportError("The local agent process cleanup did not finish.")
            return
        try:
            if self._job is not None:
                if (self._process is not None and not self._job_assigned
                        and self._process.poll() is None):
                    self._process.kill()
                try:
                    if deadline is None:
                        self._job.close()
                    else:
                        self._job.close(deadline=deadline)
                except TransportError:
                    # Background EOF/exit observers cannot release caller pins.
                    # close() must verify again and retain ownership on failure.
                    if strict:
                        raise
            elif os.name != "nt" and self._process is not None:
                try:
                    os.killpg(self._process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        finally:
            self._process_lock.release()

    def _watch_process(self):
        self._process.wait()
        self._terminate_tree()  # Descendants may still hold stdout/stderr open.
        self._threads[0].join(timeout=(2.0 if self._close_deadline is None else
                                      max(0.0, self._close_deadline - time.monotonic())))  # Drain final responses.
        self._finish(TransportClosedError("The local agent process exited."))

    def close(self, *, graceful=False):
        healthy = self._terminal is None and self._process is not None and self._process.poll() is None
        self._graceful_close = bool(graceful and healthy)
        self._close_deadline = time.monotonic() + 5.0 if self._graceful_close else None
        self.close_reason = ('normal_eof' if self._graceful_close else
                             'transport_fault_forced' if graceful and not healthy else 'forced')
        self._finish(TransportClosedError("The local agent transport is closed."))
        if self._graceful_close:
            # SessionEnd is capped at three seconds natively. Keep one second
            # of the shared five-second close budget for forced owner cleanup.
            try:
                self._process.wait(timeout=max(0.0, self._close_deadline - time.monotonic() - 1.0))
            except subprocess.TimeoutExpired:
                self.close_reason = 'normal_eof_timeout_forced'
        self._terminate_tree(strict=True)
        if self._process is None:
            if self._owner_lease is not None:
                self._owner_lease.closed()
            return
        try:
            self._process.wait(timeout=(5.0 if self._close_deadline is None else
                                        max(0.0, self._close_deadline - time.monotonic())))
        except subprocess.TimeoutExpired:
            raise TransportError("The local agent process did not stop.") from None
        for thread in self._threads:
            if thread is not threading.current_thread() and thread.ident is not None:
                thread.join(timeout=(2.0 if self._close_deadline is None else
                                     max(0.0, self._close_deadline - time.monotonic())))
        if any(thread.is_alive() for thread in self._threads if thread is not threading.current_thread()):
            raise TransportError("The local agent transport workers did not stop.")
        for stream in (self._process.stdin, self._process.stdout, self._process.stderr):
            stream.close()
        if self._owner_lease is not None:
            if not self._job_assigned:
                raise TransportError("Process group assignment remains unconfirmed.")
            self._owner_lease.closed()

    def __enter__(self) -> StdioJsonRpcTransport:
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
