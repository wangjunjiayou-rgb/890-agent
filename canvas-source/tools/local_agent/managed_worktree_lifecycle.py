"""Owner-bound W02 coordinator. No public path, force or protection override."""
from contextlib import closing, contextmanager, nullcontext
from copy import deepcopy
import json
from pathlib import Path
import sqlite3
import uuid

from .file_open_with import _directory_identity
from .ledger import LedgerConflictError
from .managed_worktrees import common_directory, common_git_lock, git_root
from .managed_worktree_archive_git import ArchiveGit, FLAGS
from .managed_worktree_restoration import ManagedRestorations
from .sidebar_actions import _key, _locked, _tasks


TERMINAL_OPERATIONS = {'ready', 'archived', 'archive_failed', 'restore_failed', 'aborted', 'create_failed'}


class WorktreeLifecycle:
    def __init__(self, trees):
        self.trees, self.service = trees, trees.service

    @staticmethod
    def _request(identity, data):
        if (not isinstance(data, dict) or set(data) != {'revision', 'operation_id'}
                or type(data['revision']) is not int or data['revision'] < 0):
            raise ValueError('工作树操作只接受版本和操作标识。')
        _key(data['operation_id'])
        return {'worktree_id': identity, **deepcopy(data)}

    def _source(self, owner, row):
        project = self.service.project_store(owner).get(row['project_id'])
        cwd = self.service.workdir(project['path'])
        root = git_root(cwd)
        if (str(cwd) != row['source_cwd'] or str(root) != row['source_root']
                or list(_directory_identity(root)) != row['source_identity']
                or common_directory(root) != row['common_directory']):
            raise LedgerConflictError('源项目或 Git 仓库身份已改变。')
        return root

    def _terminal_registry(self):
        adapter = self.service.conversation_terminals
        return adapter.registry if adapter is not None else None

    def _history_pending(self, owner, cid):
        manager = self.service.managers.get(owner)
        if manager is not None and manager.history_busy(cid):
            return True
        directory = self.service.directory(owner)
        database = directory / 'tasks.sqlite'
        if database.is_file():
            with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
                if (db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='history_operations'").fetchone()
                        and db.execute("SELECT 1 FROM history_operations WHERE conversation_id=? AND state='pending'",
                                       (cid,)).fetchone()):
                    return True
        for path in (directory / 'conversation-forks').glob('*.json'):
            record = json.loads(path.read_text(encoding='utf-8'))
            if (record['version'] != 1 or _key(record['operation_id']) != path.stem
                    or not isinstance(record['source_conversation_id'], str)
                    or not isinstance(record['conversation']['id'], str)):
                raise LedgerConflictError('聊天分支记录不完整，无法确认工作树空闲。')
            if (cid in (record['source_conversation_id'], record['conversation']['id'])
                    and record['state'] not in ('completed', 'rejected')):
                return True
        return False

    def _owner_pending(self, owner):
        # Observe existing owner leases only. A new lease can still race this
        # observation; directory pins and post-admission identity checks remain.
        states = []
        host = self.service.configuration_execution_hosts.get(owner)
        if host is not None:
            if host.owner != owner or host.service is not self.service:
                raise LedgerConflictError('配置宿主归属未知。')
            with host._lock:
                if host._closed is not False or not isinstance(host._home_locks, dict):
                    raise LedgerConflictError('配置宿主状态未知。')
                states.extend(lock.locked() for lock in host._home_locks.values())
        catalog = getattr(self.service, 'skill_catalogs', None)
        if catalog is not None:
            if catalog.service is not self.service:
                raise LedgerConflictError('技能目录宿主归属未知。')
            with catalog._lock:
                if catalog._closed is not False or not isinstance(catalog._owners, dict):
                    raise LedgerConflictError('技能目录宿主状态未知。')
                entry = catalog._owners.get(owner)
                if entry is not None:
                    states.append(entry.lock.locked())
        if any(type(state) is not bool for state in states):
            raise LedgerConflictError('配置或技能目录预约状态未知。')
        return any(states)

    @contextmanager
    def _locked(self, owner, identity, operation=None):
        trees = self.trees
        with trees._operation_lock(owner, operation) if operation else nullcontext():
            with _locked(self.service, owner):
                row = trees._record(owner, identity)
                source = self._source(owner, row)
                registry = self._terminal_registry()
                # W01 create already uses common Git -> managed registry.
                with common_git_lock(source), trees.lock, registry._lock if registry else nullcontext():
                    yield trees._record(owner, identity)

    def _flags(self, owner, row, *, exclude=(), check_tree=False, states=('ready',)):
        flags = dict.fromkeys(FLAGS, False)
        try:
            flags['pending'] = self._owner_pending(owner)
            self._source(owner, row)
            if row['status'] not in states:
                flags['pending'] = True
            ids = row['attached_chat_ids']
            if (not isinstance(ids, list) or any(not isinstance(cid, str) or not cid for cid in ids)
                    or len(set(ids)) != len(ids)):
                raise LedgerConflictError('附件集合无效。')
            flags['shared'] = len(ids) > 1
            if callable(getattr(self.service, 'handoffs', None)):
                flags['shared'] |= self.service.handoffs().runtime_dependency(owner, row)
            if Path(row['root']) == Path(row['source_root']) or (Path(row['root']) / '.git').is_dir():
                flags['primary'] = True
            if check_tree:
                self.trees._facts(owner, row)
            for cid in ids:
                chat = self.service.n['load_conversation'](owner, cid)
                if chat.get('id') != cid or row['id'] not in chat.get('managed_worktree_ids', []):
                    raise LedgerConflictError('附件不是双向关联。')
                if type(chat.get('pinned', False)) is not bool:
                    raise LedgerConflictError('固定状态无效。')
                flags['pinned'] |= chat.get('pinned', False)
                tasks = _tasks(self.service, owner, cid)
                flags['active'] |= bool(tasks['running'])
                flags['pending'] |= bool(tasks['blocked'])
                flags['pending'] |= self._history_pending(owner, cid)
            for operation in self.trees._read(owner)['operations'].values():
                if (operation.get('worktree_id') == row['id'] and operation.get('id') not in exclude
                        and (operation.get('state') not in TERMINAL_OPERATIONS
                             or operation.get('kind') == 'archive' and operation.get('cleanup_state') == 'pending')):
                    flags['pending'] = True
            registry = self._terminal_registry()
            if registry is not None:
                root = Path(row['root'])
                for item in registry._sessions.values():
                    try:
                        related = Path(item['root']).resolve().is_relative_to(root)
                    except (ValueError, KeyError, OSError):
                        if item.get('owner') == owner and item.get('conversation_id') in ids:
                            flags['unknown'] = True
                        continue
                    if related:
                        if item.get('owner') != owner:
                            flags['shared'] = True
                        flags['active'] |= bool(item.get('running'))
                        flags['pending'] |= item.get('activation_state') == 'starting'
        except Exception:
            flags['unknown'] = True
        return flags

    @staticmethod
    def _require(flags):
        blocked = [key for key, value in flags.items() if value]
        if blocked:
            raise LedgerConflictError('工作树暂不能执行此操作：' + ', '.join(blocked))

    def _archive(self, owner, row):
        key = row.get('lifecycle_operation')
        operation = self.trees._read(owner)['operations'].get(key)
        if (not operation or operation['kind'] != 'archive' or operation['worktree_id'] != row['id']
                or operation['request']['worktree_id'] != row['id']):
            raise LedgerConflictError('缺少此工作树的精确归档记录。')
        return deepcopy(operation)

    def _core(self, owner, row, operation, *, create=False, extra_exclude=()):
        folder = self.service.directory(owner) / 'worktree-archives' / row['id']
        if create:
            folder.mkdir(parents=True, exist_ok=True)
        excluded = {operation['id'], operation['restoration_key'], *extra_exclude}
        def protection(_root):
            current = self.trees._record(owner, row['id'])
            preparing = current == operation['original_row']
            if current.get('lifecycle_operation') != operation['id'] and not preparing:
                raise LedgerConflictError('另一归档周期已替换当前操作。')
            return self._flags(owner, current, exclude=excluded, states=('ready', 'restoring', 'archived'))
        return ArchiveGit(row['source_root'], self.trees._base(owner, row), folder, protection)

    @staticmethod
    def recovery(operation):
        return {key: deepcopy(operation['request'][key]) for key in ('revision', 'operation_id')}

    def lifecycle(self, owner, identity):
        with self._locked(owner, identity) as row:
            archive = None
            if row.get('lifecycle_operation'):
                archive = self._archive(owner, row)
            excluded = {archive['id'], archive['restoration_key']} if archive else set()
            if archive and row['status'] == 'ready' and archive.get('cleanup_state') == 'pending':
                excluded.remove(archive['id'])
            flags = self._flags(owner, row, exclude=excluded, check_tree=row['status'] == 'ready',
                                states=('ready', 'archived'))
            availability, summary, error = 'unavailable', None, None
            if row['status'] == 'ready' and not flags['unknown']:
                availability = 'available'
            elif row['status'] == 'archived' and archive:
                try:
                    core = self._core(owner, row, archive)
                    facts = core.snapshot_facts(archive['core_operation_id'])
                    if Path(row['root']).exists():
                        raise LedgerConflictError('原路径已被其他目录占用，不会覆盖。')
                    availability = 'restorable'
                    summary = {'commit': facts['commit'], 'original_root': facts['root']}
                except Exception as exc:
                    error = str(exc)
            elif not Path(row['root']).exists() and not archive:
                availability = 'gone'
            allowed = []
            if not any(flags.values()):
                if availability == 'available':
                    allowed.append('archive')
                elif availability == 'restorable':
                    allowed.append('restore')
            active = [op for op in self.trees._read(owner)['operations'].values()
                      if op.get('worktree_id') == identity and op.get('kind') in ('archive', 'restore')
                      and op.get('state') not in TERMINAL_OPERATIONS]
            if not active and archive and archive['state'] == 'archived' and archive.get('cleanup_state') == 'pending':
                active = [archive]
            if len(active) > 1:
                error, allowed = '有多个未完成的生命周期操作，请保留现场后核对。', []
            operation = active[0] if len(active) == 1 else None
            return {'worktree_id': identity, 'revision': row['revision'], 'availability': availability,
                    'protection_reasons': [key for key, value in flags.items() if value],
                    'allowed_actions': allowed, 'snapshot_summary': summary, 'error': error,
                    'operation_id': archive['id'] if archive else None,
                    'cleanup_state': archive.get('cleanup_state') if archive else None,
                    'active_operation': {**{key: operation[key] for key in ('id', 'kind', 'state', 'retry_action')},
                        'recovery_request': self.recovery(operation)} if operation else None}

    def _cleanup(self, owner, operation, core=None):
        operation = deepcopy(operation)
        try:
            if core is None:
                core = self._core(owner, self.trees._record(owner, operation['worktree_id']), operation)
            facts = core.cleanup(operation['core_operation_id'])
            operation.update(cleanup_state=facts['cleanup_state'], cleanup_error=facts.get('cleanup_error'))
        except Exception as exc:
            operation.update(cleanup_state='pending', cleanup_error=str(exc))
        operation['retry_action'] = 'retry_same_operation' if operation['cleanup_state'] == 'pending' else None
        self.trees._update(owner, operation)
        return operation

    def archive(self, owner, identity, data):
        request = self._request(identity, data)
        key = request['operation_id']
        with self._locked(owner, identity, key) as row:
            trees = self.trees
            prior = trees._read(owner)['operations'].get(key)
            if prior:
                operation, _ = trees._begin(owner, key, 'archive', request, identity)
                if operation['state'] == 'archived':
                    if operation.get('cleanup_state') != 'complete' and row.get('lifecycle_operation') == key:
                        self._cleanup(owner, operation)
                    return trees.operation(owner, key)
                if operation['state'] == 'archive_failed':
                    return trees.operation(owner, key)
            else:
                if row['revision'] != request['revision'] or row['status'] != 'ready':
                    raise LedgerConflictError('工作树版本或状态已变化，请重新读取。')
                self._require(self._flags(owner, row, check_tree=True))
                operation, _ = trees._begin(owner, key, 'archive', request, identity)
                operation.update(core_operation_id=uuid.uuid4().hex, restoration_key='restore-' + uuid.uuid4().hex,
                                 state='snapshotting', original_row=deepcopy(row))
                trees._update(owner, operation)
            # Prepare a durable reservation under the ordinary owner locks.
            # The script itself must run after all of these locks are released.
            if row.get('lifecycle_operation') != key and operation['state'] in (
                    'snapshotting', 'environment_pending', 'environment_running', 'environment_failed'):
                trees.environments().prepare_cleanup(owner, key)
        if not trees.environments().run(owner, key):
            return trees.operation(owner, key)
        with self._locked(owner, identity, key) as row:
            operation = deepcopy(trees._read(owner)['operations'][key])
            if operation['state'] in ('archived', 'archive_failed'):
                return trees.operation(owner, key)
            if row.get('lifecycle_operation') != key:
                if operation['state'] != 'snapshotting' or row != operation['original_row']:
                    raise LedgerConflictError('清理结束后的工作树版本或附件已变化。')
                self._require(self._flags(owner, row, check_tree=True,
                    exclude={key, operation['restoration_key']}))
            core = self._core(owner, row, operation, create=True)
            restorations = ManagedRestorations(self.service, core)
            try:
                if not row.get('lifecycle_operation') == key:
                    core.capture(row['root'], operation['core_operation_id'])
                    row = {**row, 'lifecycle_operation': key}
                    trees._update(owner, operation, record=row)
                restorations.prepare(owner, identity, operation['restoration_key'], operation['core_operation_id'])
                operation['state'] = 'archiving'
                trees._update(owner, operation)
                core.remove(operation['core_operation_id'])
                row = trees._record(owner, identity)
                row = {**row, 'status': 'archived'}
                operation.update(state='archived', error=None, retry_action=None, cleanup_state='pending')
                trees._update(owner, operation, record=row)
            except Exception as exc:
                current = trees._read(owner)['operations'].get(operation['restoration_key'])
                safe = current is None
                if current is not None:
                    try:
                        restorations.abort_prepared(owner, operation['restoration_key'])
                        safe = True
                    except Exception:
                        pass
                message = str(exc)
                if safe and operation['state'] == 'snapshotting':
                    message = '快照保存未确认，原工作树已保留；请核对归档记录。' + message
                operation.update(state='archive_failed' if safe else 'unknown',
                    error={'phase': operation['state'], 'message': message},
                    retry_action=None if safe else 'retry_same_operation')
                trees._update(owner, operation)
                return trees.operation(owner, key)
            self._cleanup(owner, operation, core)
            return trees.operation(owner, key)

    def restore(self, owner, identity, data):
        request = self._request(identity, data)
        key = request['operation_id']
        with self._locked(owner, identity, key) as row:
            trees = self.trees
            prior = trees._read(owner)['operations'].get(key)
            if prior:
                operation, _ = trees._begin(owner, key, 'restore', request, identity)
                if operation['state'] == 'ready':
                    return trees.operation(owner, key)
            else:
                if row['revision'] != request['revision'] or row['status'] != 'archived':
                    raise LedgerConflictError('工作树版本或恢复状态已变化，请重新读取。')
                archive = self._archive(owner, row)
                self._require(self._flags(owner, row, states=('archived',),
                    exclude={archive['id'], archive['restoration_key']}))
                if Path(row['root']).exists():
                    raise LedgerConflictError('恢复路径已被占用，不会覆盖。')
                operation, _ = trees._begin(owner, key, 'restore', request, identity)
                operation.update(state='restoring', archive_operation=archive['id'])
                trees._update(owner, operation)
            archive = self._archive(owner, row)
            if operation['archive_operation'] != archive['id']:
                raise LedgerConflictError('原恢复操作不属于当前归档周期。')
            core = self._core(owner, row, archive, extra_exclude={key})
            try:
                core.restore(archive['core_operation_id'])
                operation['state'] = 'registering'
                trees._update(owner, operation)
                ManagedRestorations(self.service, core).complete(owner, archive['restoration_key'])
                operation.update(state='ready', error=None, retry_action=None)
            except Exception as exc:
                retry = 'check_operation'
                try:
                    facts = core.read(archive['core_operation_id'])
                    if facts['state'] == 'restored':
                        core.restoration_facts(archive['core_operation_id'])
                        retry = 'retry_same_operation'
                    elif facts['state'] == 'archived' and not Path(facts['root']).exists():
                        retry = 'retry_same_operation'
                except Exception:
                    pass
                message = str(exc)
                if retry == 'check_operation':
                    message = '恢复现场需要核对，现有目录和快照已保留，不会自动覆盖。' + message
                operation.update(state='unknown', error={'phase': operation['state'], 'message': message},
                                 retry_action=retry)
            # complete() is the sole writer of restored identities and ready row.
            trees._update(owner, operation)
            return trees.operation(owner, key)
