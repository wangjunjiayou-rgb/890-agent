"""Owner-bound metadata and controls for existing environment operations.

No public request supplies a process, cwd, script or environment delta.
Scripts remain children of the original durable create/archive operation.
"""
from contextlib import contextmanager
from copy import deepcopy
import codecs
from pathlib import Path

from .file_open_with import _directory_identity
from .ledger import LedgerConflictError
from .local_environments import LocalEnvironments, environment_root


class LocalEnvironmentAPI:
    def __init__(self, service):
        self.service = service

    @contextmanager
    def _project(self, owner, project_id, revision=None):
        store = self.service.project_store(owner)
        with store._lock:
            snapshot = store.snapshot(project_id)
            if snapshot['record'] is None:
                raise KeyError(project_id)
            if revision is not None and (type(revision) is not int or revision != snapshot['revision']):
                raise LedgerConflictError('项目已变化，请重新读取环境列表。')
            cwd = self.service.workdir(snapshot['record']['path'])
            root = environment_root(cwd)
            self.service.workdir(root)
            metadata = LocalEnvironments(root, cwd, root_identity=_directory_identity(root),
                workspace_identity=_directory_identity(cwd))
            with metadata._scope():
                yield snapshot, metadata

    def list(self, owner, project_id):
        with self._project(owner, project_id) as (project, metadata):
            entries = []
            for value in metadata.discover():
                entry = deepcopy(value)
                try:
                    entry['revision'] = metadata.read(entry['configPath'])['revision']
                except (OSError, ValueError):
                    entry['revision'] = None
                entry['inherited'] = Path(entry['configPath']).parent.parent.parent != metadata.workspace
                entries.append(entry)
            folder = metadata.workspace / '.codex/environments'
            number = 1
            while True:
                path = folder / ('environment.toml' if number == 1 else f'environment-{number}.toml')
                try:
                    path.lstat()
                except FileNotFoundError:
                    break
                number += 1
            return dict(project_id=project_id, project_revision=project['revision'], environments=entries,
                new_config_path=str(path))

    def read(self, owner, project_id, data):
        if (not isinstance(data, dict) or set(data) != {'config_path', 'project_revision'}
                or type(data['project_revision']) is not int):
            raise ValueError('读取环境仅接受项目版本和配置路径。')
        with self._project(owner, project_id, data['project_revision']) as (_, metadata):
            return dict(config_path=data['config_path'], **metadata.read(data['config_path']))

    def save(self, owner, project_id, data):
        required = {'config_path', 'project_revision', 'raw', 'expected_revision'}
        if (not isinstance(data, dict) or set(data) != required
                or type(data['project_revision']) is not int):
            raise ValueError('保存环境仅接受项目版本、配置路径、原字节版本和文本。')
        if not isinstance(data['raw'], str) or len(data['raw'].encode('utf-8')) > 1024 * 1024:
            raise ValueError('环境配置文本过大。')
        with self._project(owner, project_id, data['project_revision']) as (_, metadata):
            path = data['config_path']
            if not isinstance(path, str):
                raise ValueError('请使用已读取的环境配置路径。')
            result = metadata.save(path, data['raw'], data['expected_revision'])
            return dict(config_path=str(path), **result)

    @staticmethod
    def _public_child(value):
        result = {key: deepcopy(value[key]) for key in (
            'operation_id', 'state', 'process_closed', 'cancel_requested', 'continued',
            'created_at_ms', 'started_at_ms', 'finished_at_ms') if key in value}
        result['stage'] = value['request']['stage']
        result['exit_code'] = value.get('result', {}).get('exit_code')
        result['error'] = value.get('error')
        return result

    def status(self, owner, key, offset=0):
        if type(offset) is not int or offset < 0:
            raise ValueError('日志偏移无效。')
        trees = self.service.worktrees()
        coordinator = trees.environments()
        with trees.lock:
            operation = coordinator._parent(owner, key)
        item = operation.get('environment')
        value = dict(operation_id=key, worktree_id=operation['worktree_id'],
            kind=operation['kind'], parent_state=operation['state'], environment=None,
            log='', next_offset=offset, allowed_actions=[])
        if not item:
            if operation['state'] == 'environment_failed':
                value['error'] = operation.get('error', {}).get('message')
                value['allowed_actions'] = ['retry']
            return value
        executor = coordinator._executor(owner, operation)
        child = executor.status(owner, item['operation_id'])
        if child['request']['worktree_id'] != operation['worktree_id']:
            raise LedgerConflictError('环境脚本不属于原工作树。')
        value['environment'] = self._public_child(child)
        with executor._lock, executor._directory(owner, item['operation_id']) as (directory, _):
            path = directory / 'output.log'
            raw = executor._bytes(path) if path.exists() else b''
        # Bounded chunks, with an explicit byte cursor. No public filesystem path.
        chunk = raw[offset:offset + 65536]
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        text = decoder.decode(chunk, final=offset + len(chunk) >= len(raw))
        consumed = len(chunk) - len(decoder.getstate()[0])
        cursor = min(offset + consumed, len(raw))
        value.update(log=text, next_offset=cursor, has_more=cursor < len(raw))
        if child['state'] in ('pending', 'running'):
            value['allowed_actions'] = ['cancel']
        elif child['state'] in ('failed', 'cancelled') and child['process_closed'] is True and not child.get('continued'):
            value['allowed_actions'] = ['retry'] + (['continue'] if item['stage'] == 'setup' else [])
        elif child['state'] == 'unknown':
            value['allowed_actions'] = ['check']
        return value

    def control(self, owner, key, action, data):
        if data != {}:
            raise ValueError('环境操作不接受脚本、路径或环境覆盖。')
        if action not in ('cancel', 'retry', 'continue', 'check'):
            raise ValueError('未知环境操作。')
        trees, coordinator = self.service.worktrees(), self.service.worktrees().environments()
        if action == 'check':
            return self.status(owner, key)
        if action == 'cancel':
            coordinator.cancel(owner, key)
            return self.status(owner, key)
        with trees._operation_lock(owner, key):
            operation = coordinator._parent(owner, key)
            if action not in self.status(owner, key)['allowed_actions']:
                raise LedgerConflictError('环境操作状态已变化，请查询原操作。')
            if action == 'continue':
                coordinator.continue_setup(owner, key)
            elif operation.get('environment'):
                coordinator.retry(owner, key)
            # Resume the original durable owner request. Never allocate another tree.
            operation = coordinator._parent(owner, key)
            if operation['kind'] == 'create':
                trees.create(owner, operation['request'])
            else:
                request = {name: operation['request'][name] for name in ('revision', 'operation_id')}
                trees.lifecycle().archive(owner, operation['worktree_id'], request)
        return self.status(owner, key)
