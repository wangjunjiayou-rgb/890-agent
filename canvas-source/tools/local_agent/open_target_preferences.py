"""Owner-scoped application choices, independent of OS file associations."""
from __future__ import annotations

import json
import os
from pathlib import Path
import threading

from tools.workspace_state import atomic_json


_guard = threading.Lock()
_locks = {}


class OpenTargetPreferences:
    def __init__(self, directory, known_targets=None):
        self.path = Path(directory) / 'open-target-preferences.json'
        self.known_targets = set(known_targets) if known_targets is not None else None
        with _guard:
            self.lock = _locks.setdefault(os.path.normcase(str(self.path.absolute())), threading.RLock())

    def read(self):
        with self.lock:
            if not self.path.exists():
                return {'revision': 0, 'perPath': {}}
            try:
                value = json.loads(self.path.read_text(encoding='utf-8'))
                if (not isinstance(value, dict) or type(value.get('revision', 0)) is not int
                        or not isinstance(value.get('perPath', {}), dict)
                        or any(not isinstance(k, str) or not isinstance(v, str) for k, v in value.get('perPath', {}).items())
                        or ('global' in value and not isinstance(value['global'], str))):
                    raise ValueError()
                def target(value):
                    value = 'fileManager' if value == 'finder' else value
                    return value if self.known_targets is None or value in self.known_targets else None
                global_target = target(value.get('global'))
                return {'revision': value.get('revision', 0),
                        'perPath': {path: mapped for path, item in value.get('perPath', {}).items() if (mapped := target(item))},
                        **({'global': global_target} if global_target else {})}
            except (OSError, ValueError):
                raise ValueError('无法读取默认打开应用偏好，请检查本机配置文件。') from None

    def set(self, target, cwd=None):
        if not isinstance(target, str) or not target or (self.known_targets is not None and target not in self.known_targets):
            raise ValueError('请选择打开应用')
        with self.lock:
            current = self.read()
            current['global'] = target
            if cwd is not None:
                current['perPath'][os.path.normcase(str(cwd))] = target
            current['revision'] += 1
            atomic_json(self.path, current)
            return current


def preferred_target(state, targets, cwd=None):
    selected = state.get('perPath', {}).get(os.path.normcase(str(cwd))) if cwd is not None else None
    selected = selected or state.get('global')
    if selected == 'finder':
        selected = 'fileManager'
    available = [target['id'] for target in targets]
    return selected if selected in available else next(iter(available), None)
