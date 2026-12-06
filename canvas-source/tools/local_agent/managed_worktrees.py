"""Candidate W01: owned managed Git checkouts. No deletion or automatic turns.

Load as tools.local_agent.managed_worktrees for isolated tests. Production wiring
is intentionally a separate reviewed patch while the application's source freezes.
"""
from __future__ import annotations

from contextlib import ExitStack, closing
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import threading
import time
import uuid

from tools.workspace_state import atomic_json
from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant, _directory_identity
from .ledger import LedgerConflictError
from .managed_worktree_fetch import deadline_lock
from .plugins import _plain
from .sidebar_actions import _key, _locked, _tasks
from .workspace import ProjectWorkspace, WorkspaceConflict


_guard = threading.Lock()
_git_locks = {}
_RESERVED = re.compile(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])$', re.I)


def git_root(path):
    value = ProjectWorkspace._git(path, ['rev-parse', '--show-toplevel']).stdout.decode('utf-8').strip()
    return Path(value).resolve()


def common_directory(root, *, deadline=None):
    value = ProjectWorkspace._git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        **({'_deadline': deadline} if deadline is not None else {})).stdout.decode('utf-8').strip()
    path = Path(value).resolve()
    return {'path': str(path), 'identity': list(_directory_identity(path))}


def common_git_lock(root):
    """One in-process lock per physical common Git directory; never per checkout."""
    identity = common_directory(root)
    key = (os.path.normcase(identity['path']), *identity['identity'])
    with _guard:
        return _git_locks.setdefault(key, threading.RLock())


def _trees(root, *, deadline=None):
    raw = ProjectWorkspace._git(root, ['worktree', 'list', '--porcelain', '-z'],
        **({'_deadline': deadline} if deadline is not None else {})).stdout.decode('utf-8')
    rows, row = [], {}
    for token in raw.split('\0'):
        if not token:
            if row:
                rows.append(row)
                row = {}
            continue
        key, _, value = token.partition(' ')
        row[key] = value or True
    if row:
        rows.append(row)
    return rows


class ManagedWorktrees:
    def __init__(self, service, *, managed_root=None):
        self.service = service
        self.root = Path(managed_root or service.default_workdir.parent / '890托管工作树').absolute()
        self.lock = threading.RLock()
        self.operation_locks = {}
        self._settings = None
        self._cleanup = None
        self._environments = None
        self._upstream_refreshes = {}
        self._upstream_retained = {}
        self._closed = False

    def skip_upstream(self, owner, identity, data):
        if data != {}:
            raise ValueError('跳过上游更新不接受额外参数。')
        _key(identity)
        with self.lock:
            state = self._read(owner)
            operation = state['operations'].get(identity)
            if operation is None:
                raise KeyError(identity)
            if operation['kind'] != 'create':
                raise ValueError('只能跳过工作树创建的上游更新。')
            live = self._upstream_refreshes.get((owner, identity))
            if operation.get('upstream', {}).get('state') in ('refreshing', 'stopping'):
                if live is None or operation['state'] != 'creating':
                    raise LedgerConflictError('原获取进程尚未确认，请查询原创建操作。')
                operation['upstream'] = {'state': 'stopping', 'warning': None}
                self._save(owner, state)
                live['cancel'].set()
        return self.operation(owner, identity)

    def _refresh_upstream(self, owner, operation, source, reference, start, mode):
        from .managed_worktree_upstream import refresh
        from .managed_worktree_fetch import FetchExitUnknown
        key = (owner, operation['id'])
        live = {'cancel': threading.Event(), 'done': threading.Event()}
        with self.lock:
            if self._closed:
                raise LedgerConflictError('服务正在关闭，未开始上游获取。')
            self._upstream_refreshes[key] = live
        def started():
            operation['upstream'] = {'state': 'refreshing', 'warning': None}
            self._update(owner, operation)
        try:
            result = refresh(source, reference, start, mode, cancel=live['cancel'], on_refresh=started)
            with self.lock:
                if self._closed:
                    raise LedgerConflictError('服务正在关闭，未继续创建工作树。')
                if live['cancel'].is_set() and result['state'] == 'refreshed':
                    result = {'state': 'skipped', 'warning': None}
                operation['upstream'] = result
                self._update(owner, operation)
        except FetchExitUnknown as error:
            with self.lock:
                self._upstream_retained[key] = error.lease
            raise
        finally:
            with self.lock:
                if self._upstream_refreshes.get(key) is live:
                    del self._upstream_refreshes[key]
                live['done'].set()

    def close(self):
        with self.lock:
            self._closed = True
            active = list(self._upstream_refreshes.values())
            for live in active:
                live['cancel'].set()
        for live in active:
            if not live['done'].wait(12):
                raise RuntimeError('上游获取尚未停止，请重试关闭服务。')
        with self.lock:
            retained = list(self._upstream_retained.items())
        for key, lease in retained:
            lease.close()
            with self.lock:
                if self._upstream_retained.get(key) is lease:
                    del self._upstream_retained[key]

    def settings(self, *, deadline=None):
        from .managed_worktree_settings import WorktreeSettings
        with deadline_lock(self.lock, deadline):
            if self._settings is None:
                self._settings = WorktreeSettings(self)
            return self._settings

    def environments(self):
        from .managed_worktree_environments import ManagedWorktreeEnvironments
        with self.lock:
            if self._environments is None:
                self._environments = ManagedWorktreeEnvironments(self)
            return self._environments

    def cleanup(self):
        from .managed_worktree_cleanup import ManagedWorktreeCleanup
        with self.lock:
            if self._cleanup is None:
                self._cleanup = ManagedWorktreeCleanup(self)
            return self._cleanup

    def _base(self, owner, row=None, *, deadline=None):
        partition = hashlib.sha256(owner.encode()).hexdigest()[:24]
        if row is None:
            return Path(self.settings().snapshot(owner)['allocation']['base'])
        allocation = row.get('allocation')
        if allocation is None:
            # Rows created before owner settings belong to the original root.
            return self.root / partition
        if (not isinstance(allocation, dict) or set(allocation) != {'base', 'root_proof', 'settings_revision', 'identity'}
                or type(allocation['settings_revision']) is not int or allocation['settings_revision'] < 0):
            raise LedgerConflictError('工作树创建根记录无效。')
        self.settings(**({'deadline': deadline} if deadline is not None else {})).verify_root(allocation['root_proof'])
        base = Path(allocation['base'])
        if base != Path(allocation['root_proof']['path']) / partition:
            raise LedgerConflictError('工作树创建根归属不匹配。')
        if allocation['identity'] is not None:
            _plain(base)
            if list(_directory_identity(base)) != allocation['identity']:
                raise LedgerConflictError('工作树创建根身份已改变。')
        return base

    def _allocation(self, owner):
        settings = self.settings().snapshot(owner)
        base = Path(settings['allocation']['base'])
        with self.lock:
            rows = deepcopy(list(self._read(owner)['worktrees'].values()))
        for row in rows:
            if row.get('allocation', {}).get('base') == str(base):
                self._base(owner, row)
        return settings

    def lifecycle(self):
        from .managed_worktree_lifecycle import WorktreeLifecycle
        return WorktreeLifecycle(self)

    def _path(self, owner):
        return self.service.directory(owner) / 'managed-worktrees.json'

    def _read(self, owner):
        path = self._path(owner)
        value = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {
            'version': 1, 'owner': owner, 'worktrees': {}, 'operations': {}}
        if (value.get('version') != 1 or value.get('owner') != owner
                or not isinstance(value.get('worktrees'), dict) or not isinstance(value.get('operations'), dict)):
            raise LedgerConflictError('托管工作树记录无效，请保留现场后核对。')
        return value

    def _save(self, owner, value):
        atomic_json(self._path(owner), value)

    def _operation_lock(self, owner, identity):
        with self.lock:
            return self.operation_locks.setdefault((owner, _key(identity)), threading.RLock())

    def _record(self, owner, identity):
        if not isinstance(identity, str) or re.fullmatch(r'[a-f0-9]{32}', identity) is None:
            raise LedgerConflictError('工作树身份无效。')
        record = self._read(owner)['worktrees'].get(identity)
        if record is None:
            raise KeyError(identity)
        if record.get('owner') != owner or record.get('id') != identity:
            raise LedgerConflictError('工作树归属不一致。')
        return record

    def _begin(self, owner, identity, kind, request, worktree_id=None):
        with self.lock:
            state = self._read(owner)
            prior = state['operations'].get(identity)
            if prior:
                if prior['kind'] != kind or prior['request'] != request:
                    raise LedgerConflictError('此操作标识已用于其他请求。')
                return prior, False
            operation = {'id': identity, 'kind': kind, 'request': deepcopy(request), 'state': 'creating',
                         'worktree_id': worktree_id, 'conversation_id': request.get('conversation_id'),
                         'error': None, 'retry_action': None}
            state['operations'][identity] = operation
            self._save(owner, state)
            return operation, True

    def _update(self, owner, operation, *, record=None):
        with self.lock:
            state = self._read(owner)
            state['operations'][operation['id']] = deepcopy(operation)
            if record is not None:
                state['worktrees'][record['id']] = deepcopy(record)
            self._save(owner, state)

    def _facts(self, owner, row, *, deadline=None):
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError('工作树目录验证已超时。')
        target = Path(row['root'])
        if not target.is_absolute() or not target.is_relative_to(self._base(owner, row, **({'deadline': deadline} if deadline is not None else {}))):
            raise WorkspaceConflict('托管工作树路径不匹配。')
        workspace = Path(row['workspace_root'])
        for path in (target, workspace):
            self.service.workdir(path)
            _plain(path)
        if not workspace.is_relative_to(target) or not (target / '.git').is_file():
            raise WorkspaceConflict('只能关联实际托管的 linked 工作树。')
        if (row['identity'] != list(_directory_identity(target))
                or row['workspace_identity'] != list(_directory_identity(workspace))
                or common_directory(target, **({'deadline': deadline} if deadline is not None else {})) != row['common_directory']):
            raise WorkspaceConflict('工作树目录身份已改变。')
        rows = _trees(target, **({'deadline': deadline} if deadline is not None else {}))
        found = next((item for item in rows if Path(item['worktree']).resolve() == target), None)
        if found is None or Path(rows[0]['worktree']).resolve() == target:
            raise WorkspaceConflict('当前目录不是已登记的 linked 工作树。')
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError('工作树目录验证已超时。')
        return found

    def _public(self, owner, row):
        result = {key: deepcopy(row[key]) for key in ('id', 'project_id', 'name', 'root', 'workspace_root',
                  'attached_chat_ids', 'revision', 'status')}
        setup = deepcopy(row.get('environment', {}).get('setup', {'state':'not_requested'}))
        result.update(head=row.get('starting_oid'), detached=True, setup={**setup, 'status':setup['state']})
        if row['status'] == 'environment_setup':
            operation = self._read(owner)['operations'].get(row.get('create_operation'), {})
            result['setup']['status'] = operation.get('environment', {}).get('state',
                'failed' if operation.get('state') == 'environment_failed' else 'pending')
        reasons = []
        if row['status'] not in ('ready', 'archived'):
            reasons.append('pending')
        elif row['status'] == 'ready':
            try:
                facts = self._facts(owner, row)
                result.update(head=facts['HEAD'], detached=bool(facts.get('detached')))
            except (OSError, ValueError, KeyError):
                reasons.append('unknown')
                result['status'] = 'unavailable'
        if len(row['attached_chat_ids']) > 1:
            reasons.append('shared')
        for cid in row['attached_chat_ids']:
            try:
                chat = self.service.n['load_conversation'](owner, cid)
                if row['id'] not in chat.get('managed_worktree_ids', []):
                    raise ValueError('关联不一致')
                if chat.get('pinned'):
                    reasons.append('pinned')
                tasks = _tasks(self.service, owner, cid)
                if tasks['running']:
                    reasons.append('active')
                if tasks['blocked']:
                    reasons.append('pending')
            except Exception:
                reasons.append('unknown')
        result['protection_reasons'] = list(dict.fromkeys(reasons))
        return result

    def list(self, owner, project_id=None):
        store = self.service.project_store(owner)
        project = None
        if project_id is not None:
            snapshot = store.snapshot(project_id)
            if snapshot['record'] is None:
                raise KeyError(project_id)
            project = {key: snapshot['record'][key] for key in ('id', 'name', 'path')}
            project['revision'] = snapshot['revision']
        with self.lock:
            rows = deepcopy(list(self._read(owner)['worktrees'].values()))
        return {'project': project, 'worktrees': [self._public(owner, row) for row in rows
                if project_id is None or row['project_id'] == project_id]}

    def operation(self, owner, identity):
        _key(identity)
        with self.lock:
            state = self._read(owner)
            operation = state['operations'].get(identity)
            if operation is None:
                raise KeyError(identity)
            result = {key: deepcopy(operation[key]) for key in ('id', 'kind', 'state', 'worktree_id',
                      'conversation_id', 'error', 'retry_action')}
            if operation['kind'] in ('archive', 'restore'):
                result['recovery_request'] = self.lifecycle().recovery(operation)
                for key in ('cleanup_state', 'cleanup_error'):
                    if key in operation:
                        result[key] = deepcopy(operation[key])
            if operation['kind'] == 'create' and 'upstream' in operation:
                result['upstream'] = deepcopy(operation['upstream'])
                live = self._upstream_refreshes.get((owner, identity))
                result['upstream']['can_skip'] = (operation['state'] == 'creating'
                    and operation['upstream']['state'] == 'refreshing' and live is not None
                    and not live['cancel'].is_set())
            if operation['kind'] == 'create' and 'included_files' in operation:
                result['worktreeinclude_copied'] = sum(item['label'] == '.worktreeinclude'
                    for item in operation['included_files']['copied'])
            if operation.get('environment'):
                result['environment'] = {key: deepcopy(operation['environment'][key]) for key in
                    ('stage', 'operation_id', 'state', 'process_closed') if key in operation['environment']}
            if operation.get('environment_warning'):
                result['environment_warning'] = operation['environment_warning']
            row = state['worktrees'].get(operation['worktree_id'])
        chat = None
        if operation['state'] == 'ready' and operation['conversation_id']:
            chat = self.service.n['load_conversation'](owner, operation['conversation_id'])
        value = {'operation': result, 'worktree': self._public(owner, row) if row else None, 'conversation': chat}
        if chat is not None and operation['kind'] == 'new_chat':
            value['execution_project'] = self.execution_binding(owner, chat)
        return value

    def _default_ref(self, root):
        remotes = ProjectWorkspace._git(root, ['remote']).stdout.decode().splitlines()
        remotes.sort(key=lambda name: (name != 'origin', name))
        for remote in remotes:
            known = ProjectWorkspace._git(root, ['symbolic-ref', '--quiet', 'refs/remotes/' + remote + '/HEAD'], check=False)
            if known.returncode == 0:
                return known.stdout.decode().strip()
            live = ProjectWorkspace._git(root, ['remote', 'show', remote], check=False)
            match = re.search(r'HEAD branch:\s*(.+)', live.stdout.decode('utf-8', 'replace'))
            if live.returncode == 0 and match and match[1].strip() != '(unknown)':
                return 'refs/remotes/' + remote + '/' + match[1].strip()
            for branch in ('main', 'master'):
                ref = 'refs/remotes/' + remote + '/' + branch
                if ProjectWorkspace._git(root, ['show-ref', '--verify', '--quiet', ref], check=False).returncode == 0:
                    return ref
        raise ValueError('无法确定远端默认分支，请选择明确 ref。')

    @staticmethod
    def _request(data):
        required = {'project_id', 'project_revision', 'operation_id'}
        if not required <= set(data) or set(data) - required - {'name', 'starting_state', 'conversation_id', 'environment', 'upstream_refresh_mode'}:
            raise ValueError('工作树创建参数无效。')
        _key(data['operation_id'])
        if 'upstream_refresh_mode' in data and data['upstream_refresh_mode'] != 'never':
            raise ValueError('单次创建仅支持明确跳过上游获取。')
        if 'environment' in data:
            from .managed_worktree_environments import ManagedWorktreeEnvironments
            ManagedWorktreeEnvironments.selection(data['environment'])
        if not isinstance(data['project_id'], str) or not data['project_id'] or type(data['project_revision']) is not int:
            raise ValueError('源项目身份或版本无效。')
        name = data.get('name')
        if name is not None and (not isinstance(name, str) or not re.fullmatch('[a-z0-9]+(?:-[a-z0-9]+)*', name)
                or len(name) > 64 or _RESERVED.fullmatch(name) or re.fullmatch('[a-f0-9]{4,}', name)):
            raise ValueError('名称应为非保留的小写字母、数字和连字符，最长 64 字符。')
        start = data.get('starting_state')
        if start is not None:
            if not isinstance(start, dict) or start.get('type') not in ('branch', 'working-tree'):
                raise ValueError('工作树起始状态无效。')
            if start['type'] == 'working-tree' and set(start) != {'type'}:
                raise ValueError('当前工作区复制不接受额外 ref。')
            if start['type'] == 'branch' and (set(start) != {'type', 'ref'} or not isinstance(start['ref'], str)
                    or not start['ref'] or any(ord(c) < 32 for c in start['ref']) or len(start['ref']) > 1024):
                raise ValueError('请选择有效 Git ref。')
        if 'conversation_id' in data and (not isinstance(data['conversation_id'], str) or not data['conversation_id']):
            raise ValueError('聊天身份无效。')
        return deepcopy(data)

    def create(self, owner, data):
        request = self._request(data)
        key = request['operation_id']
        with self.lock:
            if self._closed or self._upstream_retained:
                raise LedgerConflictError('原获取进程尚未停止，暂不创建其他工作树。')
        store = self.service.project_store(owner)
        with self._operation_lock(owner, key):
            with self.lock:
                prior = self._read(owner)['operations'].get(key)
            if prior is not None:
                self._begin(owner, key, 'create', request)
                if prior['state'] in ('created', 'environment_pending', 'environment_running', 'environment_failed'):
                    return self._finish_created(owner, prior)
                if prior['state'] == 'ready':
                    self.cleanup().request(owner, trigger='create:' + key)
                elif prior['state'] == 'creating' and 'settings_revision' in prior:
                    prior.update(state='unknown', error={'phase': 'creating',
                        'message': '原创建操作尚未确认，请核对现场；不会重复获取上游或创建目录。'}, retry_action='check_operation')
                    self._update(owner, prior)
                return self.operation(owner, key)
            snapshot = store.snapshot(request['project_id'])
            if snapshot['record'] is None or snapshot['revision'] != request['project_revision']:
                raise LedgerConflictError('源项目已变化，请重新读取。')
            source_cwd = self.service.workdir(snapshot['record']['path'])
            source = git_root(source_cwd)
            self.service.workdir(source)
            source_identity = list(_directory_identity(source))
            if request.get('conversation_id'):
                self.service.n['load_conversation'](owner, request['conversation_id'])
            with common_git_lock(source):
                if store.snapshot(request['project_id']) != snapshot or list(_directory_identity(source)) != source_identity:
                    raise LedgerConflictError('源项目或仓库身份已变化。')
                start = request.get('starting_state')
                settings = self._allocation(owner)
                identity = uuid.uuid4().hex
                name = request.get('name') or 'tree-' + identity[:8]
                target = Path(settings['allocation']['base']) / name / source.name
                if target.parent.exists():
                    raise LedgerConflictError('同名托管目录已存在，请选择其他名称。')
                operation, _ = self._begin(owner, key, 'create', request, identity)
                operation.update(allocation=deepcopy(settings['allocation']), settings_revision=settings['revision'])
                self._update(owner, operation)
                from .managed_worktree_fetch import FetchExitUnknown
                try:
                    reference = 'HEAD' if start and start['type'] == 'working-tree' else start['ref'] if start else self._default_ref(source)
                    self._refresh_upstream(owner, operation, source, reference, start, request.get('upstream_refresh_mode', settings['values']['upstream_refresh_mode']))
                    oid = ProjectWorkspace._git(source, ['rev-parse', '--verify', '--end-of-options', reference + '^{commit}']).stdout.decode().strip()
                    relative = source_cwd.relative_to(source)
                    if str(relative) != '.' and not (start and start['type'] == 'working-tree'):
                        kind = ProjectWorkspace._git(source, ['cat-file', '-t', oid + ':' + relative.as_posix()], check=False)
                        if kind.returncode or kind.stdout.strip() != b'tree':
                            raise ValueError('所选提交不包含当前项目子目录，请选择其他 ref。')
                except FetchExitUnknown:
                    operation.update(state='unknown', error={'phase': 'upstream',
                        'message': '上游获取进程退出尚未确认；未创建工作树，请核对原操作。'}, retry_action='check_operation')
                    self._update(owner, operation)
                    return self.operation(owner, key)
                except Exception:
                    operation.update(state='create_failed', error={'phase': 'starting_ref',
                        'message': '起始提交未确认，未创建工作树。'}, retry_action=None)
                    self._update(owner, operation)
                    return self.operation(owner, key)
                row = {'id': identity, 'owner': owner, 'project_id': request['project_id'], 'source_project': snapshot,
                       'source_root': str(source), 'source_identity': source_identity, 'source_cwd': str(source_cwd),
                       'name': name, 'root': str(target), 'workspace_root': str(target / relative),
                       'common_directory': common_directory(source), 'starting_oid': oid, 'starting_ref': reference,
                       'identity': None, 'workspace_identity': None, 'attached_chat_ids': [], 'revision': 1,
                       'status': 'creating', 'create_operation': key, 'allocation': deepcopy(settings['allocation']),
                       'created_at_ms': int(time.time() * 1000)}
                self._update(owner, operation, record=row)
                try:
                    with ExitStack() as pins:
                        self.settings().verify_root(row['allocation']['root_proof'])
                        for parent in reversed(target.parent.parents):
                            if not parent.exists():
                                parent.mkdir()
                            pins.enter_context(_directory_grant(parent))
                        row['allocation']['identity'] = list(_directory_identity(Path(row['allocation']['base'])))
                        operation['allocation'] = deepcopy(row['allocation'])
                        self._update(owner, operation, record=row)
                        target.parent.mkdir()
                        pins.enter_context(_directory_grant(target.parent))
                        patch, untracked = self._copy_capture(source) if start and start['type'] == 'working-tree' else (None, [])
                        ProjectWorkspace._git(source, ['worktree', 'add', '--detach', str(target), oid])
                        if patch:
                            ProjectWorkspace._git(target, ['apply', '--binary', '--whitespace=nowarn', '-'], input=patch)
                        for item in untracked:
                            original = ProjectWorkspace.resolve(source, item['path'])
                            destination = ProjectWorkspace.resolve(target, item['path'], missing=True)
                            destination.parent.mkdir(parents=True, exist_ok=True)
                            with open_registered_file(original, item['identity']) as stream, destination.open('xb') as output:
                                shutil.copyfileobj(stream, output)
                            if file_identity(original.stat()) != item['identity']:
                                raise WorkspaceConflict('复制期间未跟踪文件已变化。')
                        if patch is not None and self._copy_capture(source) != (patch, untracked):
                            raise WorkspaceConflict('复制期间源工作区已变化。')
                        from .managed_worktree_includes import copy_special_files
                        operation['included_files'] = copy_special_files(source, target)
                        if store.snapshot(request['project_id']) != snapshot or list(_directory_identity(source)) != source_identity:
                            raise WorkspaceConflict('创建期间源项目或仓库身份已变化。')
                        workspace = self.service.workdir(target / relative)
                        row.update(identity=list(_directory_identity(target)), workspace_identity=list(_directory_identity(workspace)),
                                   status='environment_setup' if request.get('environment') else 'ready', revision=2)
                        self._facts(owner, row)
                        operation['state'] = 'created'
                        self._update(owner, operation, record=row)
                except Exception:
                    operation.update(state='unknown' if target.exists() else 'create_failed',
                                     error={'phase': 'creating', 'message': '工作树创建或复制未完成；已保留现场，请核对原操作。'},
                                     retry_action='check_operation' if target.exists() else None)
                    row['status'] = operation['state']
                    self._update(owner, operation, record=row)
                    return self.operation(owner, key)
            return self._finish_created(owner, operation)

    def _finish_created(self, owner, operation):
        key, identity = operation['id'], operation['worktree_id']
        request = operation['request']
        environments = self.environments()
        environments.prepare_setup(owner, key, request.get('environment'))
        if not environments.run(owner, key):
            return self.operation(owner, key)
        with self.lifecycle()._locked(owner, identity) as row:
            operation = deepcopy(self._read(owner)['operations'][key])
            if operation['state'] != 'created' or row['status'] != 'ready':
                raise LedgerConflictError('初始化结束后的工作树状态已变化。')
            self._facts(owner, row)
        if request.get('conversation_id'):
            try:
                operation['state'] = 'registering'
                self._update(owner, operation)
                self._attach(owner, identity, request['conversation_id'], row['revision'])
                operation['conversation_id'] = request['conversation_id']
            except Exception:
                operation.update(state='registration_failed', error={'phase': 'registering',
                                 'message': '工作树已创建，聊天关联未完成。请恢复关联，不要重复创建。'}, retry_action='retry_attach')
                self._update(owner, operation)
                return self.operation(owner, key)
        operation.update(state='ready', error=None, retry_action=None)
        self._update(owner, operation)
        self.cleanup().request(owner, trigger='create:' + key)
        return self.operation(owner, key)

    @staticmethod
    def _copy_capture(source):
        patch = ProjectWorkspace._git(source, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', 'HEAD', '--']).stdout
        names = ProjectWorkspace._git(source, ['ls-files', '--others', '--exclude-standard', '-z']).stdout.decode('utf-8').split('\0')
        files = []
        for name in filter(None, names):
            path = ProjectWorkspace.resolve(source, name)
            _plain(path)
            if path.stat().st_nlink != 1:
                raise ValueError('暂不复制硬链接文件，请先处理后重试。')
            files.append({'path': name, 'identity': file_identity(path.stat())})
        return patch, files

    def _attachment(self, owner, identity, cid, revision):
        row = self._record(owner, identity)
        if row['status'] != 'ready':
            raise LedgerConflictError('工作树尚未完成创建。')
        self._facts(owner, row)
        chat = self.service.n['load_conversation'](owner, cid)
        if chat.get('archived'):
            raise LedgerConflictError('请先恢复聊天再关联工作树。')
        ids = chat.get('managed_worktree_ids', [])
        already = cid in row['attached_chat_ids'] and identity in ids
        if not already:
            if row['revision'] != revision:
                raise LedgerConflictError('工作树关联已变化，请重新读取。')
            if row['attached_chat_ids'] and cid not in row['attached_chat_ids']:
                raise LedgerConflictError('此树属于其他聊天；请使用“在此工作树中新建聊天”。')
        return row, chat, already

    def _attach(self, owner, identity, cid, revision):
        with _locked(self.service, owner), self.lock:
            row, chat, already = self._attachment(owner, identity, cid, revision)
            if not already:
                chat['managed_worktree_ids'] = list(dict.fromkeys([*chat.get('managed_worktree_ids', []), identity]))
                atomic_json(self.service.n['conversation_path'](owner, cid), chat)
            if cid not in row['attached_chat_ids']:
                row['attached_chat_ids'].append(cid)
                row['revision'] += 1
            state = self._read(owner)
            state['worktrees'][identity] = row
            original = state['operations'].get(row['create_operation'])
            if (original and original['state'] == 'registration_failed'
                    and original['request'].get('conversation_id') == cid):
                original.update(state='ready', conversation_id=cid, error=None, retry_action=None)
            self._save(owner, state)

    def attach(self, owner, identity, data):
        if (set(data) != {'conversation_id', 'revision', 'operation_id'} or type(data['revision']) is not int
                or not isinstance(data['conversation_id'], str) or not data['conversation_id']):
            raise ValueError('工作树关联参数无效。')
        key = _key(data['operation_id'])
        request = {'worktree_id': identity, **data}
        with self._operation_lock(owner, key), _locked(self.service, owner), self.lock:
            prior = self._read(owner)['operations'].get(key)
            if prior is None:
                self._attachment(owner, identity, data['conversation_id'], data['revision'])
            operation, fresh = self._begin(owner, key, 'attach', request, identity)
            if not fresh and operation['state'] == 'ready':
                self.cleanup().request(owner, trigger='attach:' + key)
                return self.operation(owner, key)
            try:
                self._attach(owner, identity, data['conversation_id'], data['revision'])
                operation.update(state='ready', conversation_id=data['conversation_id'], error=None, retry_action=None)
            except Exception:
                operation.update(state='registration_failed', error={'phase': 'registering',
                    'message': '工作树关联未完成，请核对原操作后恢复。'}, retry_action='retry_attach')
            self._update(owner, operation)
            if operation['state'] == 'ready':
                self.cleanup().request(owner, trigger='attach:' + key)
            return self.operation(owner, key)

    def execution_project(self, owner, project_id, *, deadline=None, private_snapshot=None):
        """Private real checkout registration; caller must not list it as a UI project."""
        prefix = 'managed-worktree-'
        if not isinstance(project_id, str) or not project_id.startswith(prefix):
            raise KeyError(project_id)
        with deadline_lock(self.lock, deadline):
            row = self._record(owner, project_id[len(prefix):])
        if row['status'] != 'ready':
            raise LedgerConflictError('工作树尚未完成创建。')
        self._facts(owner, row, **({'deadline': deadline} if deadline is not None else {}))
        if private_snapshot is not None:
            def verify_current():
                with deadline_lock(self.lock, deadline):
                    if self._record(owner, row['id']) != row:
                        raise WorkspaceConflict('托管工作树登记已改变，请重新读取。')
            private_snapshot.update(path=row['workspace_root'], identity=list(row['workspace_identity']),
                                    verify_current=verify_current)
        return {'id': project_id, 'name': row['name'], 'path': row['workspace_root']}

    def execution_binding(self, owner, conversation):
        """Require a private operation receipt and bilateral attachment, not browser cwd."""
        binding = conversation.get('managed_worktree_binding')
        if binding is None:
            return None
        if (not isinstance(binding, dict) or set(binding) != {'worktree_id', 'operation_id'}
                or not isinstance(binding['worktree_id'], str)
                or not isinstance(binding['operation_id'], str)
                or not isinstance(conversation.get('managed_worktree_ids'), list)):
            raise LedgerConflictError('聊天的托管工作树绑定格式无效。')
        with self.lock:
            row = self._record(owner, binding['worktree_id'])
            operation = self._read(owner)['operations'].get(binding['operation_id'])
        if (operation is None or operation['kind'] not in {'new_chat', 'fork_chat', 'handoff_chat'} or operation['state'] != 'ready'
                or operation['conversation_id'] != conversation['id'] or operation['worktree_id'] != row['id']
                or conversation['id'] not in row['attached_chat_ids']
                or row['id'] not in conversation.get('managed_worktree_ids', [])
                or (conversation.get('local_project') or {}).get('id') != row['project_id']):
            raise LedgerConflictError('聊天的托管工作树绑定未完成或已改变。')
        if operation['kind'] == 'fork_chat':
            self._fork_proof(owner, operation, conversation)
        elif operation['kind'] == 'handoff_chat':
            self.service.handoffs().verify_target_binding(owner, operation, conversation, row)
        return self.execution_project(owner, 'managed-worktree-' + row['id'])

    @staticmethod
    def _fork_facts(row):
        return {key: deepcopy(row[key]) for key in
            ('project_id', 'root', 'workspace_root', 'identity', 'workspace_identity', 'common_directory')}

    def _fork_source_project(self, owner, row):
        project = self.service.project_store(owner).snapshot(row['project_id'])
        if (project['record'] is None or Path(project['record']['path']).resolve() != Path(row['source_cwd'])
                or list(_directory_identity(Path(row['source_root']))) != row['source_identity']):
            raise LedgerConflictError('分支的源项目或原目录身份已改变。')
        return project

    def capture_fork(self, owner, source, draft, fork_key):
        """Called only while preparing an owned native fork, before its RPC."""
        with _locked(self.service, owner), self.lock:
            execution = self.execution_binding(owner, source)
            if execution is None:
                raise LedgerConflictError('分支来源没有托管执行绑定。')
            identity = source['managed_worktree_binding']['worktree_id']
            row = self._record(owner, identity)
            self._facts(owner, row)
            project = self._fork_source_project(owner, row)
            applied = draft.get('local_workspace', {}).get('applied', {})
            if applied.get('cwd') != execution['path'] or applied.get('project_id') != execution['id']:
                raise LedgerConflictError('分支工作区与托管执行目录不一致。')
            key = hashlib.sha256(('fork-chat\0' + _key(fork_key)).encode()).hexdigest()
            proof = dict(version=1, fork_operation_id=fork_key, operation_id=key, worktree_id=identity,
                conversation_id=draft['id'], source_conversation_id=source['id'],
                source_binding=deepcopy(source['managed_worktree_binding']), facts=self._fork_facts(row),
                source_project=project)
            draft.update(managed_worktree_id=identity, managed_worktree_ids=[identity],
                managed_worktree_binding={'worktree_id': identity, 'operation_id': key})
            return proof

    def _fork_proof(self, owner, operation, conversation):
        """A managed kind label alone cannot substitute for the native fork ledger."""
        from .conversation_fork import ConversationForks
        proof = operation['request']
        path = self.service.directory(owner) / 'conversation-forks' / (_key(proof['fork_operation_id']) + '.json')
        record = json.loads(path.read_text(encoding='utf-8'))
        if (record.get('managed_worktree') != proof or record.get('state') not in {'bound', 'completed'}
                or record.get('publication') != 'published' or record['conversation']['id'] != conversation['id']
                or record['source_conversation_id'] != proof['source_conversation_id']
                or proof['conversation_id'] != conversation['id'] or proof['operation_id'] != operation['id']
                or record['conversation'].get('managed_worktree_binding') != conversation.get('managed_worktree_binding')):
            raise LedgerConflictError('托管分支与已发布的原生分支记录不一致。')
        binding = self._fork_binding(owner, conversation['id'])
        if binding is None or binding != ConversationForks._binding(record, binding['dynamic_tools_state']):
            raise LedgerConflictError('托管分支缺少一致的原生线程绑定。')
        return record

    def _fork_binding(self, owner, cid):
        # Only the immutable fork row is relevant. A pending or failed later
        # task cannot revoke it, including before a manager has been opened.
        from .configuration_layers import _node
        from .ledger import _conversation_fork
        path = self.service.directory(owner) / 'tasks.sqlite'
        node = _node(path)
        if node is None or node['kind'] != 'file':
            raise LedgerConflictError('托管分支缺少原生线程数据库。')
        wal = Path(str(path) + '-wal')
        active = _node(wal) is not None
        if active and _node(Path(str(path) + '-shm')) is None:
            raise LedgerConflictError('原生线程数据库尚待恢复。')
        uri = path.as_uri() + '?mode=ro' + ('' if active else '&immutable=1')
        with closing(sqlite3.connect(uri, uri=True, timeout=5)) as db:
            db.execute('BEGIN')
            row = db.execute('SELECT thread_id,payload FROM conversation_forks WHERE conversation_id=?', (cid,)).fetchone()
            binding = _conversation_fork(cid, json.loads(row[1])) if row else None
            after = _node(path)
            if (after is None or any(after['identity'][key] != node['identity'][key] for key in ('st_dev', 'st_ino'))
                    or not active and (after != node or wal.exists())
                    or row is not None and binding['thread_id'] != row[0]):
                raise LedgerConflictError('原生线程数据库身份或分支行已改变。')
            return binding

    def verify_fork_source(self, owner, record):
        proof = record['managed_worktree']
        with _locked(self.service, owner), self.lock:
            operation = self._read(owner)['operations'].get(proof['operation_id'])
            if operation is not None and operation['state'] == 'ready':
                if operation['kind'] != 'fork_chat' or operation['request'] != proof:
                    raise LedgerConflictError('已登记分支的私有来源已改变。')
                chat = self.service.n['load_conversation'](owner, proof['conversation_id'])
                self.execution_binding(owner, chat)
                if chat.get('managed_worktree_binding') != {'worktree_id': proof['worktree_id'], 'operation_id': proof['operation_id']}:
                    raise LedgerConflictError('已登记分支的子聊天绑定已改变。')
                return self._record(owner, proof['worktree_id'])
            source = self.service.n['load_conversation'](owner, proof['source_conversation_id'])
            execution = self.execution_binding(owner, source)
            row = self._record(owner, proof['worktree_id'])
            self._facts(owner, row)
            if (source.get('managed_worktree_binding') != proof['source_binding']
                    or self._fork_facts(row) != proof['facts'] or execution is None
                    or execution['path'] != proof['facts']['workspace_root']
                    or self._fork_source_project(owner, row) != proof['source_project']):
                raise LedgerConflictError('分支来源的托管工作树归属或目录已改变。')
            return row

    def publish_fork(self, owner, record):
        """Finish the existing fork's bilateral registration; never rewrite its chat."""
        proof = record['managed_worktree']
        identity, cid, key = proof['worktree_id'], proof['conversation_id'], proof['operation_id']
        with _locked(self.service, owner), self.lock:
            row = self.verify_fork_source(owner, record)
            chat = self.service.n['load_conversation'](owner, cid)
            if (chat.get('managed_worktree_binding') != {'worktree_id': identity, 'operation_id': key}
                    or identity not in chat.get('managed_worktree_ids', [])
                    or (chat.get('local_project') or {}).get('id') != row['project_id']):
                raise LedgerConflictError('子聊天的托管绑定已改变，未覆盖当前聊天。')
            operation, _ = self._begin(owner, key, 'fork_chat', proof, identity)
            self._fork_proof(owner, operation, chat)
            if operation['state'] == 'ready':
                if cid not in row['attached_chat_ids']:
                    raise LedgerConflictError('已登记分支的工作树关联已改变。')
                self.cleanup().request(owner, trigger='fork:' + key)
                return
            if chat.get('local_workspace') != record['conversation'].get('local_workspace'):
                raise LedgerConflictError('待登记分支的工作区已改变，未覆盖当前聊天。')
            if cid not in row['attached_chat_ids']:
                row['attached_chat_ids'].append(cid)
                row['revision'] += 1
            operation.update(state='ready', conversation_id=cid, error=None, retry_action=None)
            self._update(owner, operation, record=row)
            self.cleanup().request(owner, trigger='fork:' + key)

    def chat_context(self, owner, conversation_id):
        conversation = self.service.n['load_conversation'](owner, conversation_id)
        execution = self.execution_binding(owner, conversation)
        return {'execution_project': execution,
                'source_project_id': (conversation.get('local_project') or {}).get('id'),
                'worktree_id': conversation['managed_worktree_binding']['worktree_id'] if execution else None}

    def new_chat(self, owner, identity, data):
        if set(data) != {'revision', 'operation_id'} or type(data['revision']) is not int:
            raise ValueError('工作树新聊天参数无效。')
        key = _key(data['operation_id'])
        request = {'worktree_id': identity, **data}
        # No runtime is created; new_conversation is only a persistent UI record.
        with self._operation_lock(owner, key), _locked(self.service, owner), self.lock:
            prior = self._read(owner)['operations'].get(key)
            if prior is None:
                row = self._record(owner, identity)
                self._facts(owner, row)
                if row['status'] != 'ready' or row['revision'] != data['revision']:
                    raise LedgerConflictError('工作树状态或关联已变化。')
            operation, fresh = self._begin(owner, key, 'new_chat', request, identity)
            if not fresh and operation['state'] == 'ready':
                self.cleanup().request(owner, trigger='new_chat:' + key)
                return self.operation(owner, key)
            row = self._record(owner, identity)
            self._facts(owner, row)
            if row['status'] != 'ready' or row['revision'] != data['revision'] and not operation.get('draft'):
                raise LedgerConflictError('工作树状态或关联已变化。')
            if 'draft' not in operation:
                source = self.service.project_store(owner).get(row['project_id'])
                chat = self.service.n['new_conversation'](owner, '新对话', persist=False)
                chat.update(local_project=source, managed_worktree_id=identity, managed_worktree_ids=[identity],
                            managed_worktree_binding={'worktree_id': identity, 'operation_id': key})
                operation.update(draft=chat, conversation_id=chat['id'], state='registering')
                self._update(owner, operation)
            chat = operation['draft']
            path = Path(self.service.n['conversation_path'](owner, chat['id']))
            try:
                if path.exists():
                    existing = self.service.n['load_conversation'](owner, chat['id'])
                    if existing.get('managed_worktree_binding') != chat['managed_worktree_binding']:
                        raise LedgerConflictError('已分配聊天身份被其他记录占用。')
                else:
                    atomic_json(path, chat)
                if chat['id'] not in row['attached_chat_ids']:
                    row['attached_chat_ids'].append(chat['id'])
                    row['revision'] += 1
                operation.update(state='ready', error=None, retry_action=None)
                self._update(owner, operation, record=row)
            except Exception:
                operation.update(state='registration_failed', error={'phase': 'registering',
                    'message': '新聊天登记未完成，请用原操作核对后重试。'}, retry_action='retry_same_operation')
                self._update(owner, operation)
            if operation['state'] == 'ready':
                self.cleanup().request(owner, trigger='new_chat:' + key)
            return self.operation(owner, key)
