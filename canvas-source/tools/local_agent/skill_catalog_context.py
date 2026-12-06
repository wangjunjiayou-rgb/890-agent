"""Read-only, server-owned authority for catalog and dispatched skill captures.

No manager construction, live configuration discovery, native RPC, or writes.
Returned documents are private frozen inputs, not an HTTP response.
"""
from contextlib import ExitStack, closing
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re
import sqlite3

from . import configuration_bundle as bundle, configuration_execution as execution
from . import configuration_layers as layers
from . import managed_worktree_restoration as restoration
from .configuration_admission import public_settings
from .conversation_workspaces import local_record, verify_decision, verify_workspace
from .file_open_with import _directory_grant
from .ledger import _conversation_fork, _read_execution_context
from .runtime_home import owned_runtime_home
from .workspace import WorkspaceConflict


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


@dataclass(frozen=True)
class ChatCatalogContext:
    snapshot_bytes: bytes
    _verify: object

    @property
    def snapshot(self):
        return json.loads(self.snapshot_bytes)

    def revalidate(self):
        self._verify()


def _private_json(stack, path):
    # Pin the complete private path, including missing/replaced parent checks.
    for directory in (*reversed(path.parent.parents), path.parent):
        stack.enter_context(_directory_grant(directory))
    return json.loads(bundle._hold_file(stack, path, bundle._LIMIT))


def _ledger(path, cid, first):
    """Read acceptance, its immutable authority, and fork identity in one snapshot."""
    node = layers._node(path)
    if node is None or node['kind'] != 'file':
        raise WorkspaceConflict('聊天尚无持久执行绑定，不能推测技能目录。')
    wal = Path(str(path) + '-wal')
    active = layers._node(wal) is not None
    if active and layers._node(Path(str(path) + '-shm')) is None:
        raise WorkspaceConflict('聊天数据库需要恢复，技能目录不会创建恢复文件。')
    # SQLite may create WAL/SHM sidecars even with mode=ro. A closed, checkpointed
    # database is read immutable; a live WAL uses its existing shared read locks.
    uri = path.as_uri() + '?mode=ro' + ('' if active else '&immutable=1')
    with closing(sqlite3.connect(uri, uri=True, timeout=5)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {'tasks', 'task_metadata', 'events'} <= tables:
            raise WorkspaceConflict('聊天执行记录尚不支持只读技能目录。')
        if 'history_operations' in tables and db.execute(
                "SELECT 1 FROM history_operations WHERE conversation_id=? AND state='pending'", (cid,)).fetchone():
            raise WorkspaceConflict('聊天历史正在修改，请完成后再读取技能目录。')
        fork = None
        if 'conversation_forks' in tables:
            row = db.execute('SELECT thread_id,payload FROM conversation_forks WHERE conversation_id=?', (cid,)).fetchone()
            if row:
                fork = _conversation_fork(cid, json.loads(row['payload']))
                if fork['thread_id'] != row['thread_id'] or fork['captured_configuration'] != first:
                    raise WorkspaceConflict('聊天分支与私有配置准备记录不一致。')
        chosen = None
        for row in db.execute('SELECT t.id,t.workdir,m.payload FROM tasks t JOIN task_metadata m ON m.task_id=t.id WHERE t.conversation_id=?', (cid,)).fetchall():
            meta = json.loads(row['payload'])
            if meta.get('chat_settings') is None:
                continue
            accepted = public_settings(meta['chat_settings'])
            record = execution.validate_record(meta.get('captured_configuration'))
            if (any(record[key] != first[key] for key in ('reference', 'runtime_base', 'profile', 'source_context', 'configuration_revision'))
                    or execution.accepted_settings(record, accepted.get('accepted_order')) != accepted):
                raise WorkspaceConflict('聊天已受理配置与原始准备记录不一致。')
            sequence = accepted['accepted_order']
            started = db.execute("SELECT payload FROM events WHERE task_id=? AND sequence=? AND type='task.run.started'", (row['id'], sequence)).fetchone()
            attempt = json.loads(started[0]).get('id') if started else None
            bounds = [json.loads(item[0]) for item in db.execute("SELECT payload FROM events WHERE task_id=? AND type='task.run.bound' AND sequence>?", (row['id'], sequence))]
            bounds = [item for item in bounds if item.get('id') == attempt]
            pairs = {(item.get('thread_id'), item.get('turn_id'), item.get('workdir')) for item in bounds}
            if (not isinstance(attempt, str) or not attempt or len(pairs) != 1
                    or any(not all(isinstance(value, str) and value for value in pair) or pair[2] != row['workdir'] for pair in pairs)):
                raise WorkspaceConflict('聊天配置尚无唯一的原生受理证明。')
            context = _read_execution_context(db, row['id'])
            if context is None:
                raise WorkspaceConflict('聊天缺少已受理的目录授权记录。')
            candidate = dict(task_id=row['id'], sequence=sequence, record=record,
                context=context, workspace=meta.get('workspace_decision'), native_binding=list(next(iter(pairs))),
                runtime_home=meta.get('runtime_home'))
            if chosen is None or sequence > chosen['sequence']:
                chosen = candidate
        after = layers._node(path)
        if after is None or any(after['identity'][key] != node['identity'][key] for key in ('st_dev', 'st_ino')):
            raise WorkspaceConflict('聊天执行数据库身份已改变。')
        if not active and (after != node or wal.exists()):
            raise WorkspaceConflict('聊天数据库已开始写入，请重新读取技能目录。')
        return chosen, fork


def _fork_workspace(stack, owner_dir, cid, fork):
    index = _private_json(stack, owner_dir / 'fork-projections' / (_sha(cid.encode()) + '.json'))
    key = index.get('operation_id')
    if index.get('conversation_id') != cid or not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', key):
        raise WorkspaceConflict('聊天分支投影身份无效。')
    journal = _private_json(stack, owner_dir / 'conversation-forks' / (key + '.json'))
    if (journal.get('operation_id') != key or journal.get('publication') != 'published'
            or journal.get('state') not in ('bound', 'completed') or journal.get('conversation', {}).get('id') != cid
            or any(journal.get(field) != fork[field] for field in (
                'source_conversation_id', 'home_conversation_id', 'captured_configuration', 'thread_id', 'instructions'))):
        raise WorkspaceConflict('聊天分支尚无已发布的工作区证明。')
    return journal['conversation'].get('local_workspace')


def _read(service, owner, cid, project_id, *, owner_execution=False):
    owner_dir = Path(service.directory(owner))
    with ExitStack() as pins:
        for directory in (*reversed(owner_dir.parents), owner_dir):
            pins.enter_context(_directory_grant(directory))
        with service.conversation_lock, ExitStack() as reading:
            conversation = _private_json(reading, Path(service.n['CONVERSATION_DIR']) / owner / (cid + '.json'))
        if conversation.get('id') != cid:
            raise WorkspaceConflict('聊天身份不匹配。')
        local_record(conversation)
        seed = _private_json(pins, owner_dir / 'chat-configurations' / (_sha(cid.encode()) + '.json'))
        first = execution.validate_record(seed['record'])
        if (seed.get('conversation_id') != cid or first['source_context']['owner'] != owner
                or not owner_execution and first['source_context']['conversation_id'] != cid):
            raise WorkspaceConflict('聊天配置准备记录不属于当前身份。')
        chosen, fork = _ledger(owner_dir / 'tasks.sqlite', cid, first)
        if first['source_context']['conversation_id'] != cid and fork is None:
            raise WorkspaceConflict('派生聊天缺少原生分支证明。')
        if chosen is None and fork is None:
            raise WorkspaceConflict('聊天尚未受理执行，不能推测其技能目录。')
        record = chosen['record'] if chosen else first
        source = record['source_context']
        _, restoration_proof = restoration.resolve_origin(service, owner, record, cid)
        reference = execution.reference(record)
        home_cid = fork['home_conversation_id'] if fork else cid
        home = owned_runtime_home(owner_dir, home_cid, 'captured:' + reference.fingerprint)
        if Path(reference.code_home) != home or chosen and chosen['runtime_home'] != str(home):
            raise WorkspaceConflict('聊天配置副本不属于当前所有者的本机执行目录。')
        current = conversation.get('local_workspace')
        if chosen:
            context = chosen['context']
            decision = chosen['workspace']
            if decision:
                if decision.get('execution_context') != context or decision.get('runtime_base') != record['runtime_base']:
                    raise WorkspaceConflict('已受理工作区与原生执行绑定不一致。')
                workspace = decision['workspace']
            else:
                workspace = dict(cwd=context['workdir'], roots=[dict(path=context['workdir'], identity=context['identity'])], project_id=context['project_id'])
            if current and (current.get('accepted_sequence') != chosen['sequence'] or current.get('applied') != workspace):
                raise WorkspaceConflict('聊天工作区的受理投影尚未同步。')
        elif fork:
            frozen = _fork_workspace(pins, owner_dir, cid, fork)
            if not frozen or not current or current.get('accepted_sequence') != 0 or current.get('applied') != frozen.get('applied'):
                raise WorkspaceConflict('聊天分支工作区与已发布的持久证明不一致。')
            workspace = frozen['applied']
            context = None  # Roots are authorized by the private fork journal, not a new admission.
        workspace, context, pending_proof = restoration.pending_view(service, owner, record, workspace, context, current)
        restoration_proof = pending_proof or restoration_proof
        if context:
            layers.verify_execution_context(service, owner, context, cid)
        verify_workspace(service, workspace)
        if context and workspace['cwd'] != context['workdir']:
            raise WorkspaceConflict('聊天工作目录与执行授权不一致。')
        if project_id is not None and workspace['project_id'] != project_id:
            raise WorkspaceConflict('请求项目与聊天已受理工作区不一致。')
        if current and current.get('runtime_base') != record['runtime_base']:
            raise WorkspaceConflict('聊天原生工作目录基准已改变。')
        return _captured_snapshot(pins, owner_dir, cid, record, workspace, context,
            dict(task_id=chosen['task_id'] if chosen else None, accepted_sequence=chosen['sequence'] if chosen else 0,
                native_binding=chosen['native_binding'] if chosen else [fork['thread_id']], fork=fork, restoration=restoration_proof))


def _captured_snapshot(pins, owner_dir, cid, record, workspace, context, proof):
    source = record['source_context']
    reference = bundle.BundleReference(**record['reference'])
    home = Path(reference.code_home)
    for directory in dict.fromkeys([Path(record['runtime_base']), *(Path(item['root']) for item in source['grants']),
            *(Path(item['path']) for item in workspace['roots']), *(Path(item['root']) for item in (context or {}).get('grants', []))]):
        for ancestor in (*reversed(directory.parents), directory):
            pins.enter_context(_directory_grant(ancestor))
    verified = bundle.verify_bundle(home.parent, reference)
    verified.__enter__()
    pins.callback(verified.__exit__, None, None, None)
    descriptor = json.loads((home / 'descriptor.json').read_bytes())
    manifest = json.loads((home / 'bundle-manifest.json').read_bytes())
    user_dir = owner_dir / 'desktop'
    if (descriptor['cwd'] != record['runtime_base'] or descriptor['user_source_dir'] != str(user_dir)
            or descriptor['profile'] != record['profile'] or source.get('profile') != record['profile']
            or manifest['identity']['selection_identity'] != record['configuration_revision']
            or descriptor.get('host_provider') != {'provider_id': 'workbench', 'base_url': record['base_url'], 'env_key': 'WB_LOCAL_AGENT_API_KEY'}):
        raise WorkspaceConflict('私有配置副本与已受理来源不一致。')
    documents = [dict(source='user', path=str(user_dir / 'config.toml'),
        content=(home / 'config.toml').read_bytes().decode('utf-8'), enabled=True)]
    if record['profile'] is not None:
        name = record['profile'] + '.config.toml'
        documents.append(dict(source='user', path=str(user_dir / name), content=(home / name).read_bytes().decode('utf-8'), enabled=True))
    documents.extend(dict(source='other', path=str(Path(item['dot_codex_folder']) / 'config.toml'),
        content=item['content'], enabled=item['enabled']) for item in descriptor['project_layers'])
    return dict(version=1, owner=source['owner'], conversation_id=cid, cwd=workspace['cwd'], project_id=workspace['project_id'],
        runtime_base=record['runtime_base'], workspace_roots=workspace['roots'], source_context=source,
        execution_context=context, profile=record['profile'], documents=documents, session_flags=descriptor['session_flags'],
        configuration_revision=record['configuration_revision'], reference=record['reference'],
        proof=proof)


def capture_preflight(service, owner, record, admit_inputs):
    """Read an admitted immutable bundle before a task or execution policy exists."""
    frozen = json.loads(_json(record))
    reference = bundle.BundleReference(**frozen['reference'])

    def read():
        with admit_inputs(reference) as admitted:
            source = frozen['source_context']
            cid = source['conversation_id']
            if type(admitted) is restoration.AdmittedOrigin:
                source, restoration_proof = admitted.read(service, owner, frozen)
            elif admitted is None:
                # Existing internal callbacks without a source view still do a
                # full fresh resolution; no unchecked mapping is accepted.
                source, restoration_proof = restoration.resolve_origin(service, owner, frozen, cid)
            else:
                raise WorkspaceConflict('技能预检来源缺少当前准入证明。')
            workspace = dict(cwd=source['workdir'], project_id=source['project_id'],
                roots=[dict(path=source['workdir'], identity=source['identity'])])
            verify_workspace(service, workspace)
            with ExitStack() as pins:
                return _json(_captured_snapshot(pins, Path(service.directory(owner)), cid, frozen,
                    workspace, source, dict(preflight_revision=_sha(_json(frozen)), restoration=restoration_proof)))

    expected = read()

    def revalidate():
        if read() != expected:
            raise WorkspaceConflict('技能预检的配置或原工作目录已改变。')

    revalidate()
    return ChatCatalogContext(expected, revalidate)


def capture_handoff(service, owner, record, target, admit_inputs):
    """Target metadata for a private history fork; no child task is fabricated."""
    from .handoff_history_authority import HandoffTarget
    if type(target) is not HandoffTarget:
        raise WorkspaceConflict('移交技能目录缺少私有目标准入。')
    frozen = json.loads(_json(record))
    reference = bundle.BundleReference(**frozen['reference'])

    def read():
        with admit_inputs(reference) as admitted:
            if type(admitted) is not restoration.AdmittedOrigin:
                raise WorkspaceConflict('移交技能目录缺少原配置来源租约。')
            _, restoration_proof = admitted.read(service, owner, frozen)
            authority = target.read(service, owner, frozen)
            cid = authority['target_conversation_id']
            with ExitStack() as pins:
                return _json(_captured_snapshot(pins, Path(service.directory(owner)), cid, frozen,
                    authority['workspace'], authority['execution_context'], dict(
                        handoff_operation=authority['operation_id'],
                        authority_revision=authority['authority_revision'], restoration=restoration_proof)))

    expected = read()

    def revalidate():
        if read() != expected:
            raise WorkspaceConflict('移交技能目录的目标或原配置已改变。')

    revalidate()
    return ChatCatalogContext(expected, revalidate)


def capture_attempt(service, owner, task, metadata, *, admitted_origin=None):
    """Freeze one dispatched task's authority without consulting public chat state.

    The existing owner manager/ledger must already be admitted. The result is
    immutable input, not a process-lifetime lease or a tool filesystem grant.
    """
    if not isinstance(task, dict) or not isinstance(metadata, dict):
        raise WorkspaceConflict('技能执行捕获缺少已派发任务。')
    fields = ('captured_configuration', 'runtime_home', 'workspace_decision', 'legacy_chat_owner', 'history_epoch')
    expected_task = {key: task.get(key) for key in ('id', 'conversation_id', 'workdir', 'provider', 'model')}
    expected_meta = json.loads(_json({key: metadata.get(key) for key in fields}))

    def read():
        try:
            owner_dir = Path(service.directory(owner))
            ledger = service.managers[owner].ledger
            with ledger._lock:
                current = ledger.get_task(expected_task['id'])
                saved = ledger.get_metadata(expected_task['id'])
                if (current is None or {key: current.get(key) for key in expected_task} != expected_task
                        or {key: saved.get(key) for key in fields} != expected_meta):
                    raise WorkspaceConflict('技能执行任务或已派发配置已改变。')
                context = ledger.get_execution_context(current['id'])
                fork = ledger.get_conversation_fork(current['conversation_id'])
            cid = current['conversation_id']
            record = execution.validate_record(saved['captured_configuration'])
            if current['provider'] != record['provider'] or current['model'] != record['selection']['model']:
                raise WorkspaceConflict('技能执行任务与配置选择不一致。')
            if admitted_origin is None:
                _, restoration_proof = restoration.resolve_origin(service, owner, record, cid)
            elif type(admitted_origin) is restoration.AdmittedOrigin:
                _, restoration_proof = admitted_origin.read(service, owner, record)
            else:
                raise WorkspaceConflict('技能执行来源缺少当前准入证明。')
            layers.verify_execution_context(service, owner, context, cid, current['workdir'])
            decision = saved.get('workspace_decision')
            if decision is not None:
                verify_decision(service, owner, current, decision)
                if decision['execution_context'] != context or decision['runtime_base'] != record['runtime_base']:
                    raise WorkspaceConflict('技能执行工作区与已派发授权不一致。')
                workspace = decision['workspace']
            else:
                if context['workdir'] != record['runtime_base']:
                    raise WorkspaceConflict('技能执行工作区缺少原生回合覆盖决定。')
                workspace = dict(cwd=context['workdir'], roots=[dict(path=context['workdir'], identity=context['identity'])],
                                 project_id=context['project_id'])
            verify_workspace(service, workspace)
            if workspace['cwd'] != context['workdir']:
                raise WorkspaceConflict('技能执行工作目录与原授权不一致。')
            reference = execution.reference(record)
            if fork and ({key: value for key, value in fork['captured_configuration'].items() if key != 'selection'}
                         != {key: value for key, value in record.items() if key != 'selection'}):
                raise WorkspaceConflict('技能执行配置与聊天分支不一致。')
            home = owned_runtime_home(owner_dir, fork['home_conversation_id'] if fork else cid,
                                      'captured:' + reference.fingerprint, saved.get('legacy_chat_owner'))
            if Path(reference.code_home) != home or saved['runtime_home'] != str(home):
                raise WorkspaceConflict('技能执行配置副本不属于当前所有者或聊天。')
            with ExitStack() as pins:
                for directory in (*reversed(owner_dir.parents), owner_dir):
                    pins.enter_context(_directory_grant(directory))
                return _json(_captured_snapshot(pins, owner_dir, cid, record, workspace, context,
                    dict(task_id=current['id'], authority_revision=_sha(_json([expected_task, expected_meta, context, fork])), restoration=restoration_proof)))
        except WorkspaceConflict:
            raise
        except (ValueError, KeyError, TypeError, AttributeError, OSError, sqlite3.Error, RuntimeError):
            raise WorkspaceConflict('技能执行任务的持久授权或配置副本不可用。') from None

    expected = read()

    def revalidate():
        if read() != expected:
            raise WorkspaceConflict('技能执行捕获的工作区或配置已改变。')

    revalidate()
    return ChatCatalogContext(expected, revalidate)


def capture(service, owner, conversation_id, *, project_id=None):
    for value in (conversation_id, project_id):
        if value is not None and (not isinstance(value, str) or not value or len(value) > 160):
            raise ValueError('聊天技能目录上下文身份无效。')
    if conversation_id is None or not re.fullmatch(r'[A-Za-z0-9_-]+', conversation_id):
        raise ValueError('缺少聊天身份。')

    def read():
        try:
            return _json(_read(service, owner, conversation_id, project_id))
        except WorkspaceConflict:
            raise
        except (ValueError, KeyError, TypeError, OSError, sqlite3.Error, RuntimeError):
            raise WorkspaceConflict('聊天技能目录的持久授权或配置副本不可用，请刷新后重试。') from None

    expected = read()

    def revalidate():
        if read() != expected:
            raise WorkspaceConflict('聊天技能目录上下文已改变，请重新读取。')

    revalidate()  # Close the projection/SQLite/bundle observation window.
    return ChatCatalogContext(expected, revalidate)


def capture_owner_execution(service, owner, record, target, admit_inputs):
    """Resource capture for an actual retained owner operation, never a fake task."""
    from .owner_execution import OwnerExecutionTarget
    if type(target) is not OwnerExecutionTarget:
        raise WorkspaceConflict('操作缺少私有执行目标准入。')
    frozen = json.loads(_json(record))
    reference = bundle.BundleReference(**frozen['reference'])

    def read():
        with admit_inputs(reference) as admitted:
            if type(admitted) is not restoration.AdmittedOrigin:
                raise WorkspaceConflict('操作缺少原配置来源租约。')
            _, origin = admitted.read(service, owner, frozen)
            value = target.read(service, owner, frozen)
            with ExitStack() as pins:
                return _json(_captured_snapshot(pins, Path(service.directory(owner)),
                    target.conversation_id, frozen, value['workspace'], value['execution_context'],
                    dict(owner_operation=target.operation_id, owner_instance=target.owner_instance_id,
                        lease_id=target.lease_id, authority_revision=value['authority_revision'],
                        restoration=origin)))

    expected = read()
    def revalidate():
        if read() != expected:
            raise WorkspaceConflict('操作的工作区或配置来源已改变。')
    revalidate()
    return ChatCatalogContext(expected, revalidate)
