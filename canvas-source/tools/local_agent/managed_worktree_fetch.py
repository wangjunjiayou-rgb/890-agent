"""Owned Git subprocesses and deadline-bound reads; confirm exit before success."""
from contextlib import contextmanager
import ctypes
import os
import subprocess
import tempfile
import threading
import time

from .transport import _WindowsJob


@contextmanager
def deadline_lock(lock, deadline=None):
    if deadline is None:
        with lock:
            yield
        return
    if not lock.acquire(timeout=max(0, deadline - time.monotonic())):
        raise TimeoutError('文件查询等待登记锁已超时。')
    try:
        if time.monotonic() >= deadline:
            raise TimeoutError('文件查询等待登记锁已超时。')
        yield
    finally:
        lock.release()


class FetchSkipped(RuntimeError):
    pass


class FetchExitUnknown(RuntimeError):
    def __init__(self, lease):
        super().__init__('上游获取进程退出尚未确认；未创建工作树，请核对原操作。')
        self.lease = lease


def reap_query_exit(lease, recover, seconds):
    """Release a discarded file query's pins after the owned process actually exits."""
    process = getattr(lease, 'process', None)
    if process is None and getattr(lease, 'job', None) is None:
        return

    def finish():
        if process is not None:
            try:
                process.wait(timeout=seconds)
            except (OSError, subprocess.TimeoutExpired):
                pass
        try:
            # The provider serializes this with the next request and shutdown.
            # Only its existing verified-exit path may remove the lease or pins.
            recover(time.monotonic() + seconds)
        except (OSError, RuntimeError, ValueError):
            pass  # Still registered for the next request or service shutdown.

    try:
        threading.Thread(target=finish, name='file-query-cleanup', daemon=True).start()
    except RuntimeError:
        pass  # Synchronous recovery remains available if a thread cannot start.


class _Lease:
    def __init__(self):
        self.process = self.job = None
        self.input_file = None

    def close(self, *, deadline=None):
        errors = []
        if self.job is not None:
            try:
                if deadline is None:
                    self.job.close()  # Confirms all members and retained process handles exited.
                else:
                    self.job.close(deadline=deadline)
                self.job = None
            except Exception as error:
                errors.append(error)
        if self.process is not None:
            try:
                if self.process.poll() is None:
                    self.process.kill()
                self.process.communicate(timeout=5 if deadline is None else max(0, min(5, deadline-time.monotonic())))
            except Exception as error:
                errors.append(error)
        if errors:
            raise FetchExitUnknown(self) from None
        if self.process is not None:
            for pipe in (self.process.stdout, self.process.stderr):
                try:
                    pipe.close()
                except Exception as error:
                    errors.append(error)
        if errors:
            raise FetchExitUnknown(self) from None
        self.process = None
        if self.input_file is not None:
            try:
                self.input_file.close()
            except Exception:
                raise FetchExitUnknown(self) from None
            self.input_file = None


def _resume(process):
    # Popen closes the primary thread handle. Resume the suspended process only
    # after Job assignment, so no Git credential/transport child can escape it.
    from ctypes import wintypes
    api = ctypes.WinDLL('ntdll')
    api.NtResumeProcess.argtypes = [wintypes.HANDLE]
    api.NtResumeProcess.restype = ctypes.c_long
    if api.NtResumeProcess(int(process._handle)) < 0:
        raise OSError('Cannot resume owned Git process')


def run(command, *, env, timeout, cancel, cwd=None, deadline=None, input=None):
    result_deadline = min(time.monotonic() + timeout, deadline) if deadline is not None else time.monotonic() + timeout
    if cancel.is_set():
        raise FetchSkipped()
    if deadline is not None and time.monotonic() >= deadline:
        raise subprocess.TimeoutExpired(command, timeout)
    if os.name != 'nt':
        raise OSError('Cancellable worktree fetch requires the Windows host')
    lease = _Lease()
    try:
        if input is not None:
            lease.input_file = tempfile.TemporaryFile()
            lease.input_file.write(input)
            lease.input_file.flush()
            lease.input_file.seek(0)
        if cancel.is_set():
            raise FetchSkipped()
        if time.monotonic() >= result_deadline:
            raise subprocess.TimeoutExpired(command, timeout)
        lease.job = _WindowsJob()
        process = lease.process = subprocess.Popen(command, env=env,
            stdin=lease.input_file if lease.input_file is not None else subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False,
            creationflags=subprocess.CREATE_NO_WINDOW | 0x00000004,
            **({'cwd': cwd} if cwd is not None else {}))  # CREATE_SUSPENDED
        lease.job.assign(process.pid)
        if cancel.is_set():
            raise FetchSkipped()
        if time.monotonic() >= result_deadline:
            raise subprocess.TimeoutExpired(command, timeout)
        _resume(process)
        while True:
            if cancel.is_set():
                raise FetchSkipped()
            remaining = result_deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(command, timeout)
            try:
                stdout, stderr = process.communicate(timeout=min(.1, remaining))
                if deadline is not None and time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(command, timeout)
                return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
            except subprocess.TimeoutExpired:
                pass
    finally:
        # Cleanup failure supersedes skipped/timeout/success: caller cannot use refs.
        if deadline is None:
            lease.close()
        else:
            lease.close(deadline=deadline)
