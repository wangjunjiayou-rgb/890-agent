"""Bounded local recurrence calculation with the existing portable Node runtime."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import threading

from .browser_runtime import DIRECTORY, plain_path

NODE_SHA256 = '3331e1ffe19874215472217c5e94f5a0c6d8e18c4ac7111d3937aa0ad5e9b4a5'
RRULE_SHA256 = '653c3065b3fa57aa510852ea943f4a359ebdfb3d962340f648a37f744f237204'
_verified = {}
_lock = threading.Lock()


def _verify(path, expected):
    path = plain_path(path)
    signature = (path.stat().st_size, path.stat().st_mtime_ns)
    with _lock:
        if _verified.get(str(path)) != signature:
            if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise ValueError('定时任务计算组件校验失败，请修复安装。')
            _verified[str(path)] = signature
    return path


def calculate(root, rule, zone, kind, identity, salt, current, after_nominal=None):
    directory = Path(__file__).resolve().parent
    node = _verify(Path(root) / DIRECTORY / 'node.exe', NODE_SHA256)
    _verify(directory / 'automation_recurrence_vendor/rrule.js', RRULE_SHA256)
    milliseconds = lambda value: int(value.timestamp() * 1000) if value is not None else None
    request = dict(rule=rule, timezone=zone, kind=kind, id=identity, salt=salt,
                   now=milliseconds(current), afterNominalRunAt=milliseconds(after_nominal))
    environment = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR') if key in os.environ}
    try:
        result = subprocess.run([str(node), str(directory / 'automation_recurrence.cjs')],
                                input=json.dumps(request), encoding='utf-8', stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, cwd=directory, env=environment, timeout=5,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), check=False)
        value = json.loads(result.stdout)
        if result.returncode or value.get('ok') is not True:
            raise ValueError('无效的重复规则。')
    except subprocess.TimeoutExpired:
        raise ValueError('重复规则计算超时，请减少规则的复杂度。') from None
    except (OSError, json.JSONDecodeError):
        raise ValueError('定时任务计算组件不可用，请修复安装。') from None
    upcoming = value['next']
    if upcoming is None:
        return None
    return dict(at=datetime.fromtimestamp(upcoming['nextRunAt'] / 1000, timezone.utc),
                nominal=datetime.fromtimestamp(upcoming['nextRunNominalAt'] / 1000, timezone.utc),
                once=upcoming['once'])
