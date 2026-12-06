"""One cancellable Windows Common Item Dialog in a confirmed owned process."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from .managed_worktree_fetch import _Lease, _resume, FetchExitUnknown
from .transport import _WindowsJob
from . import folder_dialog


class PickerUnavailable(RuntimeError):
    def __init__(self, message, lease=None):
        super().__init__(message)
        self.lease = lease


def choose(initial, cancel):
    if cancel.is_set():
        return ''
    if os.name != 'nt':
        raise PickerUnavailable('当前系统暂不支持临时文件夹选择。')
    deadline = time.monotonic() + 180
    lease = _Lease()
    try:
        lease.job = _WindowsJob()
        env = {key: value for key, value in os.environ.items()
               if key.upper() in {'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'PATH'}}
        command = [sys.executable, '-I', '-B', str(Path(folder_dialog.__file__))]
        process = lease.process = subprocess.Popen(command, env=env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False,
            creationflags=subprocess.CREATE_NO_WINDOW | 0x00000004)
        lease.job.assign(process.pid)
        if cancel.is_set():
            return ''
        _resume(process)
        payload = json.dumps({'initial': str(initial)}, ensure_ascii=False).encode('utf-8')
        while not cancel.is_set():
            remaining = deadline - 1 - time.monotonic()
            if remaining <= 0:
                raise PickerUnavailable('选择文件夹已超时，请重新打开。')
            try:
                stdout, _ = process.communicate(input=payload, timeout=min(.05, remaining))
                if cancel.is_set():
                    return ''
                if process.returncode:
                    raise PickerUnavailable('无法完成文件夹选择，请重试。')
                value = json.loads(stdout.decode('utf-8'))
                if not isinstance(value, str) or len(value) > 8192 or '\0' in value:
                    raise ValueError('文件夹选择结果无效。')
                return value
            except subprocess.TimeoutExpired:
                payload = None
        return ''
    finally:
        try:
            lease.close(deadline=min(deadline, time.monotonic() + 2))
        except FetchExitUnknown as error:
            raise PickerUnavailable('选择器退出尚未确认，请稍后重试。', error.lease) from None
