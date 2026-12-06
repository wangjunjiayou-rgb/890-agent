"""Private owner publication for a recreated managed checkout.

Git snapshots are evidence, not authority. Only prepare/complete below write the
owner registry. Consumers follow its committed chain; old bundles/tasks stay
immutable, and a new turn still needs an ordinary V1 execution context.
"""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from . import configuration_execution as execution, configuration_layers as layers
from .conversation_workspaces import verify_workspace
from .file_open_with import _directory_identity
from .plugins import _plain
from .managed_worktrees import common_git_lock
from .sidebar_actions import _key, _locked, _tasks
from .workspace import WorkspaceConflict


ORIGIN = ('reference', 'runtime_base', 'profile', 'source_context', 'configuration_revision')
_ADMITTED_ORIGIN = object()


class AdmittedOrigin:
    """A synchronous reader of one still-active host input admission."""
    def __init__(self, token, service, owner, record, context, restoration, recheck=None):
        if token is not _ADMITTED_ORIGIN:
            raise WorkspaceConflict('来源视图缺少服务端准入。')
        self._token, self._active = token, True
        self._service, self._owner, self._record = service, owner, digest(record)
        self._context, self._restoration = deepcopy(context), deepcopy(restoration)
        self._recheck = recheck

    def read(self, service, owner, record):
        if (self._token is not _ADMITTED_ORIGIN or not self._active
                or service is not self._service or owner != self._owner
                or digest(record) != self._record):
            raise WorkspaceConflict('来源视图已失效或不属于当前配置。')
        context = deepcopy(self._context)
        if self._recheck is not None:
            self._recheck()
        layers.verify_execution_context(service, owner, context,
            record['source_context']['conversation_id'], record['runtime_base'])
        return context, deepcopy(self._restoration)


@contextmanager
def _admitted_origin(service, owner, record, context, restoration, recheck=None):
    view = AdmittedOrigin(_ADMITTED_ORIGIN, service, owner, record, context, restoration, recheck)
    try:
        yield view
    finally:
        view._active = False


@contextmanager
def _pin_origin_registration(service, owner, record, restoration):
    """Keep one synchronous build's original Git decision valid, never a cache.

    The host still runs resolve_origin after these pins are acquired. Every
    borrowed read rechecks exact private bytes, attachment, directory identities
    and Git registration bytes. No registry or conversation write lock survives
    a read; a concurrent authority change invalidates the build instead.
    """
    if restoration is None:
        yield None
        return
    from . import configuration_bundle as bundle
    from .artifact_access import file_identity
    from .file_open_with import _directory_grant
    from .workspace import ProjectWorkspace

    cid = record['source_context']['conversation_id']
    trees = service.worktrees()
    private_paths = (trees._path(owner), service._chat_configuration_path(owner, cid))

    def evidence():
        with ExitStack() as reading:
            raw = []
            for path in private_paths:
                for directory in (*reversed(path.parent.parents), path.parent):
                    reading.enter_context(_directory_grant(directory))
                raw.append(bundle._hold_file(reading, path, bundle._LIMIT))
        chat = service.n['load_conversation'](owner, cid)
        if chat.get('id') != cid:
            raise WorkspaceConflict('恢复来源聊天身份已改变。')
        return tuple(raw), _attachment(chat)

    expected = evidence()
    state = json.loads(expected[0][0])
    binding = expected[1]['managed_worktree_binding']
    row = state['worktrees'][binding['worktree_id']]
    operation = state['operations'][binding['operation_id']]
    if state['owner'] != owner or row['restoration'] != restoration:
        raise WorkspaceConflict('恢复来源登记在固定期间改变。')
    root, common = Path(row['root']), Path(row['common_directory']['path'])
    admin = Path(ProjectWorkspace._git(root, ['rev-parse', '--absolute-git-dir']).stdout.decode('utf-8').strip()).resolve()
    if admin.parent != common / 'worktrees':
        raise WorkspaceConflict('托管工作树缺少独立的 Git 注册目录。')
    paths = (root / '.git', admin / 'commondir', admin / 'gitdir', admin / 'HEAD', common / 'HEAD', common / 'config')
    optional = (common / 'config.worktree', admin / 'config.worktree')
    with ExitStack() as held:
        directories, files = {}, []
        for path in (*paths, *optional):
            for directory in (*reversed(path.parent.parents), path.parent):
                if directory not in directories:
                    directories[directory] = held.enter_context(_directory_grant(directory))
            try:
                path.lstat()
            except FileNotFoundError:
                if path not in optional:
                    raise
                files.append((path, None, None))
                continue
            raw = bundle._hold_file(held, path, bundle._LIMIT)
            files.append((path, file_identity(path.lstat()), raw))

        def recheck():
            if evidence() != expected:
                raise WorkspaceConflict('恢复来源的私有登记或聊天关联已改变。')
            if operation['kind'] == 'fork_chat':
                # Its independent journal/SQLite proof may change without the
                # managed registry changing. Keep the original validator live.
                trees._fork_proof(owner, operation, service.n['load_conversation'](owner, cid))
            if any(_directory_identity(path) != identity for path, identity in directories.items()):
                raise WorkspaceConflict('恢复来源的 Git 目录身份已改变。')
            for path, identity, raw in files:
                if identity is None:
                    try:
                        path.lstat()
                    except FileNotFoundError:
                        continue
                    raise WorkspaceConflict('恢复来源出现了新的工作树 Git 配置。')
                # Exact bytes matter even when a writer restores the old mtime.
                if file_identity(path.lstat()) != identity or path.read_bytes() != raw:
                    raise WorkspaceConflict('恢复来源的 Git 注册内容已改变。')

        recheck()
        yield recheck


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def origin(record):
    return digest({key: record[key] for key in ORIGIN})


def _seed(service, owner, cid):
    from .skill_catalog_context import _private_json
    path = service._chat_configuration_path(owner, cid)
    with ExitStack() as pins:
        seed = _private_json(pins, path)
    record = execution.validate_record(seed['record'])
    if (seed['conversation_id'] != cid or record['source_context']['owner'] != owner
            or record['source_context']['conversation_id'] != cid):
        raise WorkspaceConflict('恢复来源配置不属于当前聊天。')
    return record


def _origin_or_empty(service, owner, chat):
    """Missing configuration is valid only for an actually untouched new chat."""
    cid = chat['id']
    if service._chat_configuration_path(owner, cid).exists():
        return _seed(service, owner, cid)
    if (_tasks(service, owner, cid)['ids'] or chat.get('local_workspace') is not None
            or (service.directory(owner) / 'tasks.sqlite').exists()
            and service.worktrees()._fork_binding(owner, cid) is not None):
        raise WorkspaceConflict('有执行历史的聊天缺少原配置来源。')
    return None


def _attachment(chat):
    return {key: deepcopy(chat.get(key)) for key in ('id', 'managed_worktree_ids', 'managed_worktree_binding', 'local_project')}


def _row_chat(service, owner, cid):
    chat = service.n['load_conversation'](owner, cid)
    if chat.get('id') != cid:
        raise WorkspaceConflict('恢复聊天身份不匹配。')
    binding = chat.get('managed_worktree_binding')
    if binding is None:
        return chat, None
    trees = service.worktrees()
    trees.execution_binding(owner, chat)
    return chat, trees._record(owner, binding['worktree_id'])


def _chain(service, owner, chat, row):
    """Read only the ready chain reachable from this currently bound tree."""
    from .skill_catalog_context import _private_json
    trees = service.worktrees()
    with ExitStack() as pins:
        state = _private_json(pins, trees._path(owner))
    if state.get('owner') != owner or state['worktrees'].get(row['id']) != row:
        raise WorkspaceConflict('恢复登记在读取期间改变。')
    pointer, seen, result = row.get('restoration'), set(), []
    before_chat = False
    while pointer is not None:
        key = _key(pointer['operation_id'])
        if key in seen:
            raise WorkspaceConflict('恢复来源链存在循环。')
        seen.add(key)
        operation = state['operations'].get(key, {})
        receipt = operation.get('receipt', {})
        request = operation.get('request', {})
        if (operation.get('kind') != 'restore_worktree' or operation.get('state') != 'ready'
                or operation.get('worktree_id') != row['id'] or digest(receipt) != pointer['sha256']
                or receipt.get('request_sha256') != digest(request)
                or receipt.get('owner') != owner or receipt.get('operation_id') != key
                or receipt.get('worktree_id') != row['id']
                or receipt.get('owner_identity') != list(_directory_identity(service.directory(owner)))
                or receipt.get('snapshot_sha256') != request['snapshot']['immutable_snapshot_sha256']
                or request['snapshot']['root'] != row['root']
                or request['row']['id'] != row['id'] or request['row']['owner'] != owner):
            raise WorkspaceConflict('恢复回执未由当前所有者完整登记。')
        item = next((item for item in receipt['chats'] if item['conversation_id'] == chat['id']), None)
        if item is None:
            if not result:
                raise WorkspaceConflict('当前恢复回执不包含此聊天。')
            before_chat = True
        elif (before_chat or item['binding'] != chat.get('managed_worktree_binding')
                or item['origin_sha256'] is not None and item['origin_sha256'] != origin(_seed(service, owner, chat['id']))):
            raise WorkspaceConflict('恢复回执的聊天或原配置来源不一致。')
        if result and result[-1][0]['old_root_identity'] != receipt['new_root_identity']:
            raise WorkspaceConflict('恢复目录身份链不连续。')
        result.append((receipt, item))
        pointer = receipt['previous']
    if result and result[0][0]['new_root_identity'] != row['identity']:
        raise WorkspaceConflict('恢复回执与当前工作树身份不一致。')
    return list(reversed(result))


def _mapped(value, chain, *, workspace=False):
    result = deepcopy(value)
    for receipt, chat in chain:
        if chat is None:
            continue  # Validate the whole tree chain, but grant no pre-chat identity edge.
        pairs = {item['path']: item for item in receipt['directories']}
        fields = [(item, 'path', 'identity') for item in result['roots']] if workspace else [
            (result, 'workdir', 'identity'), *((item, 'root', 'identity') for item in result['grants'])]
        for item, path, identity in fields:
            replacement = pairs.get(item[path])
            if replacement and item[identity] == replacement['old_identity']:
                item[identity] = deepcopy(replacement['new_identity'])
    return result


def resolve_origin(service, owner, record, cid=None):
    """Resolve historical config roots only; never mutate/renew a task context."""
    cid = cid or record['source_context']['conversation_id']
    if (record['source_context']['conversation_id'] != cid
            or record['source_context']['owner'] != owner):
        raise WorkspaceConflict('原配置不属于当前聊天。')
    try:
        layers.verify_execution_context(service, owner, record['source_context'], cid, record['runtime_base'])
        return deepcopy(record['source_context']), None
    except WorkspaceConflict:
        chat, row = _row_chat(service, owner, cid)
        if row is None or origin(_seed(service, owner, cid)) != origin(record):
            raise WorkspaceConflict('原配置目录变化没有当前聊天的恢复登记。') from None
        chain = _chain(service, owner, chat, row)
        if not chain:
            raise WorkspaceConflict('原配置目录变化没有恢复回执。') from None
        context = _mapped(record['source_context'], chain)
        layers.verify_execution_context(service, owner, context, cid, record['runtime_base'])
        return context, deepcopy(row['restoration'])


def pending_view(service, owner, record, workspace, context, current):
    """Metadata-only current view before the first accepted restored turn."""
    if not current or current.get('pending') is None:
        return workspace, context, None
    cid = record['source_context']['conversation_id']
    chat, row = _row_chat(service, owner, cid)
    if row is None or not row.get('restoration'):
        return workspace, context, None  # Existing ordinary A-to-B catalog semantics.
    chain = _chain(service, owner, chat, row)
    _, last = chain[-1]
    if current != last['workspace_after']:
        return workspace, context, None  # A later user workspace decision is not a restore grant.
    if workspace != current['applied']:
        raise WorkspaceConflict('恢复前已受理工作区投影不一致。')
    updated = _mapped(workspace, chain, workspace=True)
    if updated != current['pending']:
        raise WorkspaceConflict('待恢复工作区与精确目录身份链不一致。')
    context = _mapped(context, chain) if context is not None else None
    verify_workspace(service, updated)
    if context is not None:
        layers.verify_execution_context(service, owner, context, cid)
    return updated, context, deepcopy(row['restoration'])


def fresh_context(service, owner, cid):
    """Only an exact restore-pending chat may bypass historical task reuse."""
    chat, row = _row_chat(service, owner, cid)
    current = chat.get('local_workspace')
    if row is None or not row.get('restoration') or not current or not current.get('pending'):
        return None
    record = _seed(service, owner, cid)
    resolve_origin(service, owner, record)
    chain = _chain(service, owner, chat, row)
    if current != chain[-1][1]['workspace_after']:
        return None
    verify_workspace(service, current['pending'])
    return layers.execution_context(service, owner, cid, current['pending']['cwd'],
        current['pending']['project_id'], profile=record['profile'])


class ManagedRestorations:
    """Server-owned producer. core is the internal ArchiveGit instance, not input JSON."""
    def __init__(self, service, core):
        self.service, self.core = service, core

    def prepare(self, owner, worktree_id, operation_id, core_operation_id):
        from . import skill_catalog_context as catalog
        service, trees = self.service, self.service.worktrees()
        key = _key(operation_id)
        with _locked(service, owner), common_git_lock(self.core.source), trees.lock:
            prior = trees._read(owner)['operations'].get(key)
            if prior:
                if (prior['kind'] != 'restore_worktree' or prior['worktree_id'] != worktree_id
                        or prior['request']['snapshot']['operation_id'] != core_operation_id
                        or prior['state'] == 'aborted'):
                    raise WorkspaceConflict('恢复操作标识已用于其他来源。')
                return deepcopy(prior)
            row = trees._record(owner, worktree_id)
            if trees._public(owner, row)['protection_reasons']:
                raise WorkspaceConflict('工作树仍有活动、共享或未完成操作。')
            facts = self.core.snapshot_facts(core_operation_id)
            if (facts['root'] != row['root'] or facts['identity'] != row['identity']
                    or facts['common_directory'] != row['common_directory']
                    or facts['source'] != row['source_root'] or facts['source_identity'] != row['source_identity']):
                raise WorkspaceConflict('Git 快照与所有者托管登记不一致。')
            chats, attachments, directories = [], [], {}
            def directory(path, identity):
                if Path(path).is_relative_to(Path(row['root'])):
                    if list(_directory_identity(Path(path))) != identity:
                        raise WorkspaceConflict('归档前目录授权已改变。')
                    if path in directories and directories[path] != identity:
                        raise WorkspaceConflict('归档前目录授权冲突。')
                    directories[path] = identity
            directory(row['root'], row['identity'])
            directory(row['workspace_root'], row['workspace_identity'])
            for cid in row['attached_chat_ids']:
                chat = service.n['load_conversation'](owner, cid)
                if chat.get('id') != cid or row['id'] not in chat.get('managed_worktree_ids', []):
                    raise WorkspaceConflict('工作树附件归属已改变。')
                attachments.append(_attachment(chat))
                if (chat.get('managed_worktree_binding') or {}).get('worktree_id') != row['id']:
                    continue  # An artifact attachment must never move a chat's cwd.
                chat, actual = _row_chat(service, owner, cid)
                if actual != row:
                    raise WorkspaceConflict('恢复准备期间聊天关联已改变。')
                record = _origin_or_empty(service, owner, chat)
                if record is None:
                    chats.append(dict(conversation_id=cid, binding=deepcopy(chat['managed_worktree_binding']),
                        origin_sha256=None, workspace_before=None))
                    continue
                snapshot = catalog.capture(service, owner, cid).snapshot
                resolved, _ = resolve_origin(service, owner, record)
                for context in (resolved, snapshot['execution_context']):
                    if context:
                        directory(context['workdir'], context['identity'])
                        for grant in context['grants']:
                            directory(grant['root'], grant['identity'])
                for item in snapshot['workspace_roots']:
                    directory(item['path'], item['identity'])
                current = deepcopy(chat.get('local_workspace'))
                if not current or current['applied']['cwd'] != row['workspace_root']:
                    raise WorkspaceConflict('恢复聊天缺少已受理工作区。')
                if current['pending'] is not None and fresh_context(service, owner, cid) is None:
                    raise WorkspaceConflict('聊天有其他待应用工作区。')
                chats.append(dict(conversation_id=cid, binding=deepcopy(chat['managed_worktree_binding']),
                    origin_sha256=origin(record), workspace_before=current))
            request = dict(snapshot=facts, row=deepcopy(row), chats=chats, attachments=attachments, directories=directories,
                owner_identity=list(_directory_identity(service.directory(owner))))
            operation = dict(id=key, kind='restore_worktree', request=request, worktree_id=worktree_id,
                conversation_id=None, state='prepared', error=None, retry_action=None)
            blocked = deepcopy(row)
            blocked['status'] = 'restoring'
            trees._update(owner, operation, record=blocked)
            return deepcopy(operation)

    def complete(self, owner, operation_id):
        service, trees = self.service, self.service.worktrees()
        key = _key(operation_id)
        with _locked(service, owner), common_git_lock(self.core.source), trees.lock:
            operation = deepcopy(trees._read(owner)['operations'].get(key, {}))
            if operation.get('kind') != 'restore_worktree':
                raise WorkspaceConflict('缺少所有者恢复准备记录。')
            request = operation['request']
            if operation['state'] == 'ready':
                if digest(operation['receipt']) != operation['receipt_sha256']:
                    raise WorkspaceConflict('恢复回执已改变。')
                return deepcopy(operation['receipt'])
            if operation['state'] not in ('prepared', 'registering'):
                raise WorkspaceConflict('恢复授权操作已撤回或状态未知。')
            prior, row = request['row'], trees._record(owner, operation['worktree_id'])
            expected = deepcopy(prior)
            expected['status'] = 'restoring'
            archived = {**prior, 'status': 'archived'}
            if row not in (prior, expected, archived) or request['owner_identity'] != list(_directory_identity(service.directory(owner))):
                raise WorkspaceConflict('恢复登记或所有者身份已改变。')
            facts = self.core.restoration_facts(request['snapshot']['operation_id'])
            if facts['snapshot'] != request['snapshot']:
                raise WorkspaceConflict('实际恢复不是原先准备的 Git 快照。')
            directories = []
            for path, identity in request['directories'].items():
                target = Path(path)
                # Git does not preserve empty directories. Recreate only the exact
                # previously authorized descendant, never a new path or ancestor.
                if not target.is_relative_to(Path(prior['root'])):
                    raise WorkspaceConflict('恢复目录超出原工作树。')
                _plain(target)
                target.mkdir(parents=True, exist_ok=True)
                service.workdir(target)
                directories.append(dict(path=path, old_identity=identity,
                    new_identity=list(_directory_identity(target))))
            if next(item['new_identity'] for item in directories if item['path'] == prior['root']) != facts['restored_identity']:
                raise WorkspaceConflict('恢复期间实际工作树发生变化。')
            receipt = dict(schema_version=1, owner=owner, owner_identity=request['owner_identity'],
                operation_id=key, worktree_id=prior['id'], request_sha256=digest(request),
                snapshot_sha256=request['snapshot']['immutable_snapshot_sha256'], previous=prior.get('restoration'),
                old_root_identity=prior['identity'], new_root_identity=facts['restored_identity'],
                directories=directories, chats=[])
            projections = []
            for attachment in request['attachments']:
                chat = service.n['load_conversation'](owner, attachment['id'])
                tasks = _tasks(service, owner, attachment['id'])
                if _attachment(chat) != attachment or tasks['running'] or tasks['blocked']:
                    raise WorkspaceConflict('恢复期间附件或任务状态已改变。')
            for item in request['chats']:
                cid = item['conversation_id']
                chat = service.n['load_conversation'](owner, cid)
                if (chat.get('id') != cid or chat.get('managed_worktree_binding') != item['binding']
                        or prior['id'] not in chat.get('managed_worktree_ids', [])
                        or (chat.get('local_project') or {}).get('id') != prior['project_id']):
                    raise WorkspaceConflict('恢复期间聊天或配置来源已改变。')
                record = _origin_or_empty(service, owner, chat)
                if (origin(record) if record is not None else None) != item['origin_sha256']:
                    raise WorkspaceConflict('恢复期间聊天原配置已改变。')
                if record is None:
                    receipt['chats'].append({**item, 'workspace_after': None})
                    continue  # A fresh chat keeps its original first-send capture path.
                before = item['workspace_before']
                after = deepcopy(before)
                effective = before['pending'] or before['applied']
                after.update(revision=before['revision'] + 1, pending=_mapped(effective, [(receipt, item)], workspace=True))
                verify_workspace(service, after['pending'])
                if chat.get('local_workspace') not in (before, after):
                    raise WorkspaceConflict('恢复期间工作区版本已改变。')
                receipt['chats'].append({**item, 'workspace_after': after})
                projections.append((chat, after))
            operation['state'] = 'registering'
            trees._update(owner, operation, record=expected)  # Never expose a partially projected ready tree.
            for chat, after in projections:
                if chat.get('local_workspace') != after:
                    chat['local_workspace'] = after
                    service.n['save_conversation'](owner, chat)
            updated = deepcopy(prior)
            ids = {item['path']: item['new_identity'] for item in directories}
            updated.update(identity=ids[prior['root']], workspace_identity=ids[prior['workspace_root']],
                revision=prior['revision'] + 1, status='ready', restoration={'operation_id': key, 'sha256': digest(receipt)})
            trees._facts(owner, updated)
            operation.update(state='ready', receipt=receipt, receipt_sha256=digest(receipt))
            trees._update(owner, operation, record=updated)
            return deepcopy(receipt)

    def abort_prepared(self, owner, operation_id):
        """Release only a provably unmoved checkout; retain the failed operation."""
        service, trees = self.service, self.service.worktrees()
        key = _key(operation_id)
        with _locked(service, owner), common_git_lock(self.core.source), trees.lock:
            operation = deepcopy(trees._read(owner)['operations'].get(key, {}))
            if operation.get('kind') != 'restore_worktree' or operation.get('state') not in ('prepared', 'aborted'):
                raise WorkspaceConflict('当前恢复操作不能撤回。')
            request = operation['request']
            prior = request['row']
            row = trees._record(owner, operation['worktree_id'])
            if operation['state'] == 'aborted':
                return deepcopy(operation)
            facts = self.core.read(request['snapshot']['operation_id'])
            if (facts['state'] not in ('snapshot_saved', 'retaining')
                    or self.core.snapshot_facts(facts['operation_id']) != request['snapshot']
                    or Path(facts['retained_root']).exists()
                    or row != {**prior, 'status': 'restoring'}
                    or request['owner_identity'] != list(_directory_identity(service.directory(owner)))):
                raise WorkspaceConflict('不能证明工作树尚未移动，已保留恢复状态。')
            trees._facts(owner, prior)
            operation['state'] = 'aborted'
            trees._update(owner, operation, record=prior)
            return deepcopy(operation)
