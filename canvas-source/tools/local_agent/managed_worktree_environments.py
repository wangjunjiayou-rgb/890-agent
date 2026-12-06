"""W04 owner lifecycle candidate. All execution paths start from private rows.

The caller holds no service/common-Git/registry lock while run() executes scripts.
The original lifecycle owns Git creation, snapshots, moving and registration.
"""
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
import re
import threading
import time
import uuid

from .file_open_with import _directory_identity
from .ledger import LedgerConflictError
from .local_environment_execution import LocalEnvironmentExecutions, digest
from .local_environments import LocalEnvironments, selected_script
from .workspace import ProjectWorkspace


class ManagedWorktreeEnvironments:
    def __init__(self, trees, *, process=None):
        self.trees, self.service = trees, trees.service
        self.process = process
        self.lock, self.executors = threading.RLock(), {}
        self.changed = threading.Condition(self.lock)
        self.running, self.closed = set(), False

    @staticmethod
    def selection(value):
        if value is None:
            return None
        if (not isinstance(value, dict) or set(value) != {'config_path', 'config_revision'}
                or not isinstance(value['config_path'], str) or not value['config_path']
                or not isinstance(value['config_revision'], str)
                or re.fullmatch(r'sha256:[a-f0-9]{64}', value['config_revision']) is None):
            raise ValueError('环境选择仅接受配置路径与原字节版本。')
        return deepcopy(value)

    def _metadata(self, row, source=False):
        root = Path(row['source_root'] if source else row['root'])
        cwd = Path(row['source_cwd'] if source else row['workspace_root'])
        return LocalEnvironments(root, cwd,
            root_identity=row['source_identity'] if source else row['identity'],
            workspace_identity=list(_directory_identity(cwd)) if source else row['workspace_identity'])

    def _map_setup(self, row, selection):
        """Map a selected source config to this actual created revision only."""
        if selection is None:
            return None
        source = self._metadata(row, source=True)
        selected = source.execution_selection(selection['config_path'], selection['config_revision'])
        source_path = Path(selection['config_path'])
        relative = source_path.relative_to(Path(row['source_root']))
        target_path = Path(row['root']) / relative
        target = self._metadata(row)
        current = target.read(target_path)
        origin = 'target'
        if not current['exists']:
            tracked = ProjectWorkspace._git(Path(row['source_root']),
                ['ls-files', '--error-unmatch', '--', relative.as_posix()], check=False)
            if tracked.returncode == 0:
                # The source tracks this config but the selected target commit
                # does not: original desktop treats it as no mapped environment.
                return None
            if tracked.returncode != 1:
                raise LedgerConflictError('不能确认所选环境文件的 Git 来源。')
            ignored = ProjectWorkspace._git(Path(row['source_root']),
                ['check-ignore', '--quiet', '--', relative.as_posix()], check=False)
            origin = 'source' if ignored.returncode not in (0, 1) else 'target'
            if ignored.returncode == 0:
                target_ignored = ProjectWorkspace._git(Path(row['root']),
                    ['check-ignore', '--quiet', '--', relative.as_posix()], check=False)
                if target_ignored.returncode != 0:
                    origin = 'source'
            if origin == 'target':
                saved = target.save(target_path, selected['raw'], None)
                if saved.get('type') != 'success':
                    raise LedgerConflictError('目标环境配置在映射时已变化。')
                current = target.read(target_path)
        if origin == 'source':
            target_path, mapped = source_path, selected
        else:
            mapped = target.execution_selection(str(target_path), current['revision'])
        return dict(source_path=str(source_path), source_revision=selected['revision'],
            origin=origin, target_path=str(target_path), target_revision=mapped['revision'],
            cwd_relative_to_git_root=mapped['environment']['cwdRelativeToGitRoot'])

    def _selected_metadata(self, row, mapped):
        return self._metadata(row, source=mapped.get('origin') == 'source')

    @staticmethod
    def _same_row(row, original, stage):
        value = {**row, 'status': original['status']}
        if value != original or row['status'] != 'environment_' + stage:
            raise LedgerConflictError('脚本等待期间工作树身份、附件或版本已变化。')

    def _parent(self, owner, key):
        value = self.trees._read(owner)['operations'].get(key)
        if value is None or value['kind'] not in ('create', 'archive'):
            raise LedgerConflictError('缺少真实创建或归档操作。')
        return deepcopy(value)

    def _facts(self, owner, row, operation):
        item = operation['environment']
        self._same_row(row, item['original_row'], item['stage'])
        if operation['state'] not in ('environment_pending', 'environment_running', 'environment_failed'):
            raise LedgerConflictError('环境脚本父操作已经结束或被替换。')
        self.trees._facts(owner, row)
        result = dict(owner=owner, worktree_id=row['id'],
            revision=digest(dict(parent=operation['id'], request=operation['request'],
                script=item['operation_id'], original=item['original_row'])),
            source=dict(path=row['source_root'], identity=row['source_identity']),
            root=dict(path=row['root'], identity=row['identity']),
            workspace=dict(path=row['workspace_root'], identity=row['workspace_identity']))
        if item['selection'].get('origin') == 'source':
            result['configuration_origin'] = dict(kind='source', workspace=dict(
                path=row['source_cwd'], identity=list(_directory_identity(Path(row['source_cwd'])))))
        return result

    @contextmanager
    def _admit(self, owner, key, script_id, tree_id, stage):
        with self.lock:
            if self.closed:
                raise LedgerConflictError('环境执行服务已关闭。')
        lifecycle = self.trees.lifecycle()
        with lifecycle._locked(owner, tree_id) as row:
            operation = self._parent(owner, key)
            item = operation.get('environment')
            if (not item or item['operation_id'] != script_id or item['stage'] != stage
                    or operation['worktree_id'] != tree_id):
                raise LedgerConflictError('环境脚本不属于当前真实父操作。')
            facts = self._facts(owner, row, operation)
        try:
            yield facts
        finally:
            with lifecycle._locked(owner, tree_id) as row:
                current = self._parent(owner, key)
                if self._facts(owner, row, current) != facts:
                    raise LedgerConflictError('环境脚本执行期间所有权或目录已变化。')

    def _executor(self, owner, operation):
        item = operation['environment']
        key = owner, item['operation_id']
        with self.lock:
            if key not in self.executors:
                if self.closed:
                    raise LedgerConflictError('环境执行服务已关闭。')
                def admit(actual_owner, tree_id, stage):
                    if actual_owner != owner:
                        raise LedgerConflictError('环境脚本用户不一致。')
                    return self._admit(owner, operation['id'], item['operation_id'], tree_id, stage)
                options = {} if self.process is None else {'process': self.process}
                self.executors[key] = LocalEnvironmentExecutions(self.service, admit, **options)
            return self.executors[key]

    def _prepare(self, owner, key, stage, selection):
        with self.lock:
            if self.closed:
                raise LedgerConflictError('环境执行服务已关闭。')
        trees, operation = self.trees, self._parent(owner, key)
        tree_id = operation['worktree_id']
        with trees.lifecycle()._locked(owner, tree_id, key) as row:
            operation = self._parent(owner, key)
            if stage == 'setup' and self.selection(operation['request'].get('environment')) != self.selection(selection):
                raise LedgerConflictError('环境选择与原创建请求不一致。')
            if operation.get('environment') is not None:
                if operation['environment']['stage'] != stage:
                    raise LedgerConflictError('环境脚本阶段不一致。')
                return operation
            expected = 'created' if stage == 'setup' else 'snapshotting'
            kind = 'create' if stage == 'setup' else 'archive'
            preparation = operation.get('environment_preparation')
            if preparation is not None:
                if preparation['stage'] != stage:
                    raise LedgerConflictError('原环境准备阶段不一致。')
                if preparation['state'] == 'completed':
                    return operation
                self._same_row(row, preparation['original_row'], stage)
            elif (operation['kind'] != kind or operation['state'] != expected
                    or row['status'] not in (('ready', 'environment_setup') if stage == 'setup' else ('ready',))):
                raise LedgerConflictError('工作树当前不能准备此环境脚本。')
            trees._facts(owner, row)
            if preparation is None:
                preparation = dict(stage=stage, state='pending', original_row={**deepcopy(row), 'status':'ready'})
                operation['environment_preparation'] = preparation
                operation['state'] = 'environment_pending'
                row = {**row, 'status':'environment_' + stage}
                trees._update(owner, operation, record=row)
            try:
                if stage == 'setup':
                    mapped = self._map_setup(row, self.selection(selection))
                else:
                    mapped = deepcopy(row.get('environment', {}).get('selection'))
                    if mapped:
                        current = self._selected_metadata(row, mapped).read(mapped['target_path'])
                        if not current['exists'] or (current.get('environment') or {}).get('type') != 'success':
                            # Original cleanup logs unavailable metadata and skips the script.
                            operation['environment_warning'] = 'cleanup_config_unavailable'
                            mapped = None
                        else:
                            mapped['target_revision'] = current['revision']
                script = ''
                if mapped:
                    selected = self._selected_metadata(row, mapped).execution_selection(
                        mapped['target_path'], mapped['target_revision'])
                    script = selected_script(selected['environment']['environment'], stage, 'win32') or ''
            except Exception as error:
                operation.update(state='environment_failed', error={'phase':'environment_mapping',
                    'message':str(error)}, retry_action='retry_environment')
                trees._update(owner, operation, record=row)
                raise
            if not script:
                row = {**row, 'status':'ready'}
                if stage == 'setup':
                    row['environment'] = dict(selection=mapped, setup={'state':'not_requested'})
                preparation['state'] = 'completed'
                operation.update(state=expected, error=None, retry_action=None)
                trees._update(owner, operation, record=row)
                return operation
            operation['environment'] = dict(stage=stage, operation_id=uuid.uuid4().hex,
                original_row=deepcopy(preparation['original_row']), selection=mapped, state='pending')
            operation['state'] = 'environment_pending'
            row = {**row, 'status':'environment_' + stage}
            trees._update(owner, operation, record=row)
        executor = self._executor(owner, operation)
        item = operation['environment']
        executor.prepare(owner, item['operation_id'], worktree_id=tree_id, stage=stage,
            config_path=mapped['target_path'], config_revision=mapped['target_revision'])
        return operation

    def prepare_setup(self, owner, key, selection):
        return self._prepare(owner, key, 'setup', selection)

    def prepare_cleanup(self, owner, key):
        return self._prepare(owner, key, 'cleanup', None)

    def run(self, owner, key):
        identity = owner, key
        with self.changed:
            if self.closed:
                raise LedgerConflictError('环境执行服务已关闭。')
            if identity in self.running:
                return False
            self.running.add(identity)
        try:
            return self._run(owner, key)
        finally:
            with self.changed:
                self.running.remove(identity)
                self.changed.notify_all()

    def _run(self, owner, key):
        operation = self._parent(owner, key)
        item = operation.get('environment')
        if not item:
            return operation.get('environment_preparation', {}).get('state', 'completed') == 'completed'
        executor = self._executor(owner, operation)
        if item['state'] in ('succeeded', 'continued'):
            result = executor.status(owner, item['operation_id'])
            if (item.get('result_sha256') != result.get('result_sha256')
                    or item.get('receipt_sha256') != result.get('receipt_sha256')
                    or not (result['state'] == 'succeeded'
                        or item['state'] == 'continued' and result.get('continued') is True)):
                raise LedgerConflictError('已完成环境脚本的持久结果已改变。')
            return True
        # Reconstruct a missing pending child only from this exact durable parent.
        executor.prepare(owner, item['operation_id'], worktree_id=operation['worktree_id'], stage=item['stage'],
            config_path=item['selection']['target_path'], config_revision=item['selection']['target_revision'],
            retry_of=item.get('retry_of'))
        with self.trees.lifecycle()._locked(owner, operation['worktree_id']) as row:
            operation = self._parent(owner, key)
            self._facts(owner, row, operation)
            operation['state'] = 'environment_running'
            self.trees._update(owner, operation)
        try:
            result = executor.run(owner, item['operation_id'])
        except Exception:
            # Durable child status preserves failed/unknown facts; no implicit retry.
            result = executor.status(owner, item['operation_id'])
            self._publish(owner, key, result)
            raise
        return self._publish(owner, key, result)

    def _publish(self, owner, key, result):
        operation = self._parent(owner, key)
        if self._executor(owner, operation).status(owner, operation['environment']['operation_id']) != result:
            raise LedgerConflictError('环境脚本结果不是当前服务端持久事实。')
        with self.trees.lifecycle()._locked(owner, operation['worktree_id']) as row:
            operation = self._parent(owner, key)
            item = operation['environment']
            self._facts(owner, row, operation)
            if result['operation_id'] != item['operation_id']:
                raise LedgerConflictError('环境脚本结果不属于此操作。')
            item['state'] = result['state']
            item['process_closed'] = result['process_closed']
            item['result_sha256'] = result.get('result_sha256')
            if result.get('receipt_sha256'):
                item['receipt_sha256'] = result['receipt_sha256']
            allowed = result['state'] == 'succeeded' or item['stage'] == 'setup' and result.get('continued') is True
            if allowed:
                item['state'] = 'succeeded' if result['state'] == 'succeeded' else 'continued'
                row = {**row, 'status':'ready'}
                if item['stage'] == 'setup':
                    row['environment'] = dict(selection=item['selection'], setup={k:deepcopy(item[k])
                        for k in ('operation_id','state','receipt_sha256') if k in item})
                operation['state'] = 'created' if item['stage'] == 'setup' else 'snapshotting'
                operation['retry_action'] = None
            else:
                operation['state'] = 'environment_failed'
                operation['retry_action'] = 'retry_environment' if result['state'] in ('failed','cancelled') and result['process_closed'] else 'check_operation'
            self.trees._update(owner, operation, record=row)
            return allowed

    def cancel(self, owner, key):
        operation = self._parent(owner, key)
        return self._executor(owner, operation).cancel(owner, operation['environment']['operation_id'])

    def continue_setup(self, owner, key):
        operation = self._parent(owner, key)
        if operation['environment']['stage'] != 'setup':
            raise LedgerConflictError('清理失败不能跳过并继续删除。')
        result = self._executor(owner, operation).continue_failed_setup(owner, operation['environment']['operation_id'])
        return self._publish(owner, key, result)

    def retry(self, owner, key):
        operation = self._parent(owner, key)
        previous = self._executor(owner, operation).status(owner, operation['environment']['operation_id'])
        if previous['state'] not in ('failed','cancelled') or previous['process_closed'] is not True:
            raise LedgerConflictError('未确认终止的环境脚本不能重试。')
        with self.trees.lifecycle()._locked(owner, operation['worktree_id']) as row:
            operation = self._parent(owner, key)
            self._facts(owner, row, operation)
            old = operation['environment']['operation_id']
            if old != previous['operation_id'] or self._executor(owner, operation).status(owner, old) != previous:
                raise LedgerConflictError('原失败脚本已被其他恢复操作替换。')
            item = operation['environment']
            metadata = self._selected_metadata(row, item['selection'])
            current = metadata.read(item['selection']['target_path'])
            metadata.execution_selection(item['selection']['target_path'], current['revision'])
            item.update(operation_id=uuid.uuid4().hex, retry_of=old, state='pending')
            item['selection']['target_revision'] = current['revision']
            for name in ('result_sha256','receipt_sha256','process_closed'):
                item.pop(name, None)
            operation['state'], operation['retry_action'] = 'environment_pending', None
            self.trees._update(owner, operation)
        return self.run(owner, key)

    def close(self, timeout=10):
        with self.changed:
            self.closed = True
            owned = tuple(self.executors.items())
            for _key, executor in owned:
                with executor._lock:
                    for cancel in executor._live.values():
                        cancel.set()
            deadline = time.monotonic() + timeout
            while self.running:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise LedgerConflictError('环境脚本尚未确认退出，工作树与执行记录已保留。')
                self.changed.wait(remaining)
        for (owner, operation), executor in owned:
            with executor._lock:
                retained = bool(executor._retained)
            if retained:
                executor.retry_cleanup(owner, operation)
