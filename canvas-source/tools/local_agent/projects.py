"""User-owned directory registrations; registering never moves project files."""
from __future__ import annotations

import json
import os
from pathlib import Path
import threading
import uuid
import copy
from contextlib import ExitStack

from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError
from .managed_worktree_fetch import deadline_lock


def project_workspace_paths(record):
    """Return primary and extra registered roots without touching the disk."""
    extras = record.get('workspace_roots', [])
    if not isinstance(extras, list):
        raise ValueError('项目工作区目录无效。')
    paths, seen = [], set()
    for value in [record['path'], *extras]:
        if not isinstance(value, str) or not value or '\0' in value or not Path(value).is_absolute():
            raise ValueError('项目工作区目录无效。')
        value = os.path.normpath(value)
        key = os.path.normcase(value)
        if key not in seen:
            seen.add(key)
            paths.append(value)
    return paths


def _captured_roots(values):
    if not isinstance(values, list):
        raise ValueError('项目工作区目录身份无效。')
    result = {}
    for value in values:
        if not isinstance(value, dict) or set(value) != {'path', 'identity'}:
            raise ValueError('项目工作区目录身份无效。')
        path = project_workspace_paths({'path': value['path']})[0]
        identity = value['identity']
        if (not isinstance(identity, list) or len(identity) != 2
                or any(type(part) is not int or part < 0 for part in identity)):
            raise ValueError('项目工作区目录身份无效。')
        key = os.path.normcase(path)
        captured = {'path': path, 'identity': identity}
        if key in result and result[key]['identity'] != identity:
            raise LedgerConflictError('项目工作区目录身份已改变。')
        result[key] = captured
    return result


def registry_value(value):
    """Decode the old array and the atomic history envelope without writing."""
    if isinstance(value, list):
        if any(not isinstance(item, dict) or not isinstance(item.get("id"), str) for item in value):
            raise LedgerConflictError("项目注册信息无效，请重新读取。")
        value = {"version": 1, "projects": value, "states": {item["id"]: {"revision": 0, "operation": None} for item in value}}
    if not isinstance(value, dict) or value.get("version") != 1 or not isinstance(value.get("projects"), list) or not isinstance(value.get("states"), dict):
        raise LedgerConflictError("项目注册信息无效，请重新读取。")
    ids = set()
    for project in value["projects"]:
        if not isinstance(project, dict) or not all(isinstance(project.get(key), str) and project[key] for key in ("id", "path")) or project["id"] in ids or project["id"] not in value["states"]:
            raise LedgerConflictError("项目注册信息无效，请重新读取。")
        if 'workspace_roots' in project:
            try:
                project_workspace_paths(project)
            except ValueError:
                raise LedgerConflictError('项目工作区目录无效，请重新读取。') from None
        ids.add(project["id"])
    for identity, state in value["states"].items():
        if not isinstance(identity, str) or not isinstance(state, dict) or type(state.get("revision")) is not int or state["revision"] < 0 or state.get("operation") is not None and not isinstance(state["operation"], str):
            raise LedgerConflictError("项目注册版本无效，请重新读取。")
    return copy.deepcopy(value)


class ProjectStore:
    def __init__(self, path, validate_directory, *, resolve_private=None, resolve_conversation=None):
        self.path = Path(path)
        self.validate_directory = validate_directory
        self.resolve_private = resolve_private
        self.resolve_conversation = resolve_conversation
        self._lock = threading.RLock()

    def list(self, *, deadline=None):
        with deadline_lock(self._lock, deadline):
            return copy.deepcopy(self._read()["projects"])

    def catalog(self):
        with self._lock:
            state = self._read()
            return {"projects": state["projects"], "selected_project_id": state.get("selected_project_id")}

    def _read(self):
        value = json.loads(self.path.read_text(encoding="utf-8")) if self.path.exists() else []
        return registry_value(value)

    def snapshot(self, project_id, *, deadline=None):
        with deadline_lock(self._lock, deadline):
            state = self._read()
            record = next((row for row in state["projects"] if row["id"] == project_id), None)
            if project_id not in state["states"]:
                raise KeyError(project_id)
            return {"record": copy.deepcopy(record), **copy.deepcopy(state["states"][project_id])}

    def commit(self, project_id, expected, record, operation_id=None):
        """Record the exact mutation and its identity in the same atomic file."""
        with self._lock:
            state = self._read()
            current = self.snapshot(project_id)
            if operation_id and current.get("operation") == operation_id:
                if current["record"] != record:
                    raise LedgerConflictError("项目操作标识已用于其他内容。")
                return current
            if current != expected:
                raise LedgerConflictError("项目已改变，请重新读取。")
            if record is not None:
                if record.get("id") != project_id:
                    raise ValueError("项目身份无效")
                if 'workspace_roots' in record:
                    project_workspace_paths(record)
                directory = self.validate_directory(record["path"])
                roots = tuple(map(os.path.normcase, project_workspace_paths(record)))
                if any(row["id"] != project_id and tuple(map(os.path.normcase, project_workspace_paths(row))) == roots for row in state["projects"]):
                    raise LedgerConflictError("此目录已注册为另一个项目，不能恢复旧项目。")
            state["projects"] = [row if row["id"] != project_id else record for row in state["projects"]]
            state["projects"] = [row for row in state["projects"] if row is not None]
            if record is not None and not any(row["id"] == project_id for row in state["projects"]):
                state["projects"].append(copy.deepcopy(record))
            if record is None and state.get("selected_project_id") == project_id:
                state.pop("selected_project_id")
            state["states"][project_id] = {"revision": current["revision"] + 1, "operation": operation_id}
            atomic_json(self.path, state)
            return self.snapshot(project_id)

    def get(self, project_id, *, deadline=None, private_snapshot=None):
        if not isinstance(project_id, str) or not project_id:
            raise ValueError("请选择有效项目")
        project = next((item for item in self.list(**({'deadline': deadline} if deadline is not None else {})) if item["id"] == project_id), None)
        if project is None:
            if self.resolve_private is not None:
                options = {} if deadline is None else {'deadline': deadline}
                if private_snapshot is not None:
                    options['private_snapshot'] = private_snapshot
                return self.resolve_private(project_id, **options)
            raise KeyError(project_id)
        return project

    def add_workspace_roots(self, project_id, expected, roots, operation_id, *, expected_root_identities):
        """Append confirmed captured roots; caller owns source authorization/consent.

        Captured identities are server data, never caller-supplied HTTP paths.
        The exact operation marker is proof on retry, not permission to replay.
        """
        from .file_open_with import _directory_grant
        if not isinstance(operation_id, str) or not operation_id:
            raise ValueError('项目工作区操作身份无效。')
        additions, target = _captured_roots(roots), _captured_roots(expected_root_identities)
        record = copy.deepcopy(expected.get('record')) if isinstance(expected, dict) else None
        if not isinstance(record, dict) or record.get('id') != project_id:
            raise LedgerConflictError('项目已改变，请重新读取。')
        existing = project_workspace_paths(record)
        if set(target) != {os.path.normcase(path) for path in existing}:
            raise LedgerConflictError('项目工作区目录已改变，请重新准备。')
        appended = [item['path'] for key, item in additions.items() if key not in target]
        if appended:
            record['workspace_roots'] = existing[1:] + appended
        with self._lock:
            current = self.snapshot(project_id)
            if current.get('operation') == operation_id:
                if current['record'] != record:
                    raise LedgerConflictError('项目操作标识已用于其他内容。')
                return current
            if current != expected:
                raise LedgerConflictError('项目已改变，请重新读取。')
            with ExitStack() as pins:
                for item in [*target.values(), *additions.values()]:
                    path = self.validate_directory(item['path'])
                    if (os.path.normcase(str(path)) != os.path.normcase(item['path'])
                            or list(pins.enter_context(_directory_grant(path))) != item['identity']):
                        raise LedgerConflictError('项目工作区目录身份已改变，请重新准备。')
                if not appended:
                    return current
                return self.commit(project_id, expected, record, operation_id)

    def select_single_root(self, directory):
        key = os.path.normcase(str(directory))
        with self._lock:
            state = self._read()
            match = next((item for item in state["projects"] if list(map(os.path.normcase, project_workspace_paths(item))) == [key]), None)
            if match and state.get("selected_project_id") != match["id"]:
                state["selected_project_id"] = match["id"]
                atomic_json(self.path, state)
            return match

    def registration_snapshot(self):
        """Host-only consent baseline; changing the active project is unrelated."""
        with self._lock:
            state = self._read()
            state.pop('selected_project_id', None)
            return state

    def register_confirmed_root(self, path, identity, expected):
        """Register a displayed single root while retaining its directory identity.

        Other windows may only have added live registrations since preparation.
        Removed/edited records or new tombstones require another confirmation.
        This does not select the project or change directory trust.
        """
        from .file_open_with import _directory_grant
        captured = _captured_roots([{'path': path, 'identity': identity}])
        item = next(iter(captured.values()))
        expected = registry_value(expected)
        with self._lock:
            current = self.registration_snapshot()
            old = {row['id']: row for row in expected['projects']}
            now = {row['id']: row for row in current['projects']}
            if (any(now.get(key) != row for key, row in old.items())
                    or any(current['states'].get(key) != value for key, value in expected['states'].items())
                    or any(key not in now for key in current['states'].keys() - expected['states'].keys())):
                raise LedgerConflictError('项目列表已改变，请重新确认要添加的项目。')
            with _directory_grant(Path(item['path'])) as actual:
                directory = self.validate_directory(item['path'])
                if (os.path.normcase(str(directory)) != os.path.normcase(item['path'])
                        or list(actual) != item['identity']):
                    raise LedgerConflictError('项目文件夹身份已改变，请重新确认。')
                match = next((row for row in current['projects']
                              if list(map(os.path.normcase, project_workspace_paths(row)))
                              == [os.path.normcase(str(directory))]), None)
                if match is not None:
                    return copy.deepcopy(match)
                project = {'id': uuid.uuid4().hex, 'name': directory.name, 'path': str(directory)}
                state = self._read()
                state['projects'].append(project)
                state['states'][project['id']] = {'revision': 1, 'operation': None}
                atomic_json(self.path, state)
                return copy.deepcopy(project)

    def create(self, path, name=None, *, single_root=False, workspace_roots=None):
        if not isinstance(path, str) or not path.strip():
            raise ValueError("请选择项目文件夹")
        directory = self.validate_directory(path.strip())
        roots = [str(directory)]
        if workspace_roots is not None:
            for extra in project_workspace_paths({"path": str(directory), "workspace_roots": workspace_roots})[1:]:
                validated = str(self.validate_directory(extra))
                if os.path.normcase(validated) not in {os.path.normcase(item) for item in roots}:
                    roots.append(validated)
        if name is not None and (not isinstance(name, str) or not name.strip() or len(name.strip()) > 80):
            raise ValueError("项目名称应为 1–80 个字符")
        with self._lock:
            state = self._read()
            projects = state["projects"]
            identity = os.path.normcase(str(directory))
            existing = next((item for item in projects if os.path.normcase(item["path"]) == identity and
                             (not single_root or len(project_workspace_paths(item)) == 1) and
                             (workspace_roots is None or list(map(os.path.normcase, project_workspace_paths(item))) == list(map(os.path.normcase, roots)))), None)
            if existing is not None:
                if single_root and state.get("selected_project_id") != existing["id"]:
                    state["selected_project_id"] = existing["id"]
                    atomic_json(self.path, state)
                return existing
            project = {"id": uuid.uuid4().hex, "name": name.strip() if name is not None else directory.name,
                       "path": str(directory)}
            if len(roots) > 1:
                project["workspace_roots"] = roots[1:]
            state["projects"].append(project)
            state["states"][project["id"]] = {"revision": 1, "operation": None}
            if single_root:
                state["selected_project_id"] = project["id"]
            atomic_json(self.path, state)
            return dict(project)

    def rename(self, project_id, name):
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
            raise ValueError("项目名称应为 1–80 个字符")
        with self._lock:
            before = self.snapshot(project_id)
            original = self.get(project_id)
            if original["name"] == name.strip():
                return original
            updated = {**original, "name": name.strip()}
            self.commit(project_id, before, updated)
            return updated

    def remove(self, project_id):
        with self._lock:
            project = self.get(project_id)
            self.commit(project_id, self.snapshot(project_id), None)
            return project
