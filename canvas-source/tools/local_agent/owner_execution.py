"""Retained execution authority for an authenticated, journalled owner operation.

No task row is fabricated. A source thread needs a durable native acceptance or
published fork receipt, and its actual current workspace must match the editor.
"""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import threading
from uuid import UUID, uuid4

from . import configuration_execution as execution, skill_catalog_context as catalog, dynamic_tool_state
from . import managed_worktree_restoration as restoration
from .configuration import access_mode
from .conversation_workspaces import verify_workspace
from .file_open_with import _directory_grant
from .local_environment_configs import LocalEnvironmentConfigs
from .side_conversation_policy import ATTACHED_SIDE_PURPOSES, USER_SIDE_PURPOSES
from .workspace import WorkspaceConflict

_TOKEN = object()
_INSTANCE = uuid4().hex


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def _source(service, owner, cid):
    manager = service.manager(owner)
    snapshot = catalog._read(service, owner, cid, None, owner_execution=True)
    proof = snapshot['proof']
    task_id = proof.get('task_id')
    with manager._lock:
        if task_id:
            task = deepcopy(manager._task(task_id))
            metadata = deepcopy(manager.metadata(task_id))
            manager._history_checkpoint(task, metadata)
            record = execution.validate_record(metadata['captured_configuration'])
            tools = dynamic_tool_state.read_state({'thread': {'id': task['thread_id']},
                'dynamicToolsState': metadata.get('dynamic_tools_state')}, thread_id=task['thread_id'])
            definitions = tools['tools']
        else:
            task, metadata = None, None
            fork = proof.get('fork')
            if not fork:
                raise WorkspaceConflict('聊天缺少原生来源。')
            record = execution.validate_record(fork['captured_configuration'])
            definitions = fork['dynamic_tools_state']['tools']
    binding = proof['native_binding']
    source_id = binding[0]
    if (str(UUID(source_id)) != source_id or record['reference'] != snapshot['reference']
            or task is not None and task['thread_id'] != source_id
            or record['configuration_revision'] != snapshot['configuration_revision']):
        raise WorkspaceConflict('聊天原生来源与已捕获配置不一致。')
    checkpoint = manager.ledger.get_history_checkpoint(cid)
    return dict(record=record, source_thread_id=source_id, source_task=task,
        history_epoch=checkpoint['epoch'] if checkpoint else 0,
        source_metadata=metadata, snapshot=snapshot, definitions=definitions)


def _retained_source(service, owner, cid, expected):
    """New parent turns cannot replace this assistant's admitted source snapshot."""
    manager = service.manager(owner)
    with manager._lock:
        checkpoint = manager.ledger.get_history_checkpoint(cid)
        if (checkpoint['epoch'] if checkpoint else 0) != expected['history_epoch']:
            raise WorkspaceConflict('环境助手来源历史已改变。')
        original = expected['source_task']
        proof = expected['snapshot']['proof']
        if original is not None:
            task = manager.ledger.get_task(original['id'])
            if task is None or any(task.get(key) != original.get(key)
                    for key in ('id', 'conversation_id', 'workdir', 'thread_id')):
                raise WorkspaceConflict('环境助手原生来源绑定已改变。')
            events = [event for event in manager._all_events(task['id'])
                if event['sequence'] >= proof['accepted_sequence']]
            started = next((item for item in events if item['sequence'] == proof['accepted_sequence']
                and item['type'] == 'task.run.started'), None)
            attempt = started['payload'].get('id') if started else None
            pairs = {(item['payload'].get('thread_id'), item['payload'].get('turn_id'),
                item['payload'].get('workdir')) for item in events if item['type'] == 'task.run.bound'
                and item['payload'].get('id') == attempt}
            if attempt is None or pairs != {tuple(proof['native_binding'])}:
                raise WorkspaceConflict('环境助手原生受理证明已改变。')
        elif manager.ledger.get_conversation_fork(cid) != proof['fork']:
            raise WorkspaceConflict('环境助手原生分支证明已改变。')
    snapshot = expected['snapshot']
    workspace = dict(cwd=snapshot['cwd'], roots=snapshot['workspace_roots'], project_id=snapshot['project_id'])
    verify_workspace(service, workspace)
    _, origin = restoration.resolve_origin(service, owner, expected['record'], cid)
    if origin != proof['restoration']:
        raise WorkspaceConflict('环境助手来源恢复证明已改变。')
    with ExitStack() as pins:
        actual = catalog._captured_snapshot(pins, Path(service.directory(owner)), cid,
            expected['record'], workspace, snapshot['execution_context'], proof)
    if actual != snapshot:
        raise WorkspaceConflict('环境助手原配置资源已改变。')
    return deepcopy(expected)


def _native_enabled(record, *, root, parent_session=False, attached=False):
    from . import configuration_launcher as launcher, owner_execution_release
    from .artifact_access import validate_local_artifact
    from .configuration_bundle import verify_bundle
    reference = execution.reference(record)
    with verify_bundle(Path(reference.code_home).parent, reference):
        manifest = json.loads((Path(reference.code_home) / 'bundle-manifest.json').read_bytes())
        descriptor = json.loads((Path(reference.code_home) / 'descriptor.json').read_bytes())
        if descriptor.get('resource_mode') != 'scalar_catalog_v5':
            return False
        original = manifest['identity']['launcher_identity']
        if parent_session:
            parent = launcher._release_for(original, compatible_successor=True)
            return parent['sha256'] == owner_execution_release.PARENT_SHA256
        try:
            side = launcher._side_release_for(original, attached=True) if attached else launcher._side_release_for(original)
            return validate_local_artifact(root / side['path']).stat().st_size == side['size']
        except (launcher.LauncherError, OSError, ValueError):
            return False


def _user_side_current(service, owner, cid, expected=None):
    with service.terminals()._admit(owner, cid, side_parent=True) as scope:
        source = (_source(service, owner, cid) if expected is None else
                  _retained_source(service, owner, cid, expected['source']))
        snapshot = source['snapshot']
        workspace = dict(cwd=snapshot['cwd'], roots=snapshot['workspace_roots'], project_id=snapshot['project_id'])
        verify_workspace(service, workspace)
        if workspace['cwd'] != scope['root']:
            raise WorkspaceConflict('旁聊工作区尚未获得原生来源的当前授权。')
        task = source['source_task']
        if task is not None:
            source['source_task'] = {key: task.get(key) for key in (
                'id', 'conversation_id', 'workdir', 'provider', 'model', 'mode',
                'access_mode', 'thread_id', 'idempotency_key', 'legacy_chat_owner')}
        source.pop('source_metadata', None)
        return dict(scope=scope, config_path=None, workspace=workspace, source=source)


def user_side_scope(service, owner, cid):
    """Read the exact live parent source without choosing an environment config."""
    value = _user_side_current(service, owner, cid)
    task = value['source']['source_task']
    return dict(conversation_id=cid, scope_revision=_digest(value),
                source_thread_id=value['source']['source_thread_id'],
                source_task_id=task['id'] if task is not None else None,
                persistent=_native_enabled(value['source']['record'], root=service.root, attached=True))


def attached_origin(value):
    """Keep native acceptance and workspace evidence without duplicating private TOML."""
    original = deepcopy(value)
    original['scope'].pop('registry_id')
    snapshot = original['source']['snapshot']
    documents_hash = _digest(snapshot.pop('documents'))
    return dict(version=1, authority=original, documents_sha256=documents_hash)


def restore_attached_origin(service, owner, cid, origin):
    expected = deepcopy(origin['authority'])
    source = expected['source']
    snapshot = source['snapshot']
    if (origin.get('version') != 1 or snapshot['owner'] != owner or snapshot['conversation_id'] != cid
            or snapshot['reference'] != source['record']['reference']
            or snapshot['proof']['native_binding'][0] != source['source_thread_id']):
        raise WorkspaceConflict('侧聊原始记录不属于当前聊天。')
    with service.terminals()._admit(owner, cid, side_parent=True) as scope:
        current = _source(service, owner, cid)
        if (expected['scope'] != {k:v for k,v in scope.items() if k != 'registry_id'}
                or current['source_thread_id'] != source['source_thread_id']
                or current['history_epoch'] != source['history_epoch']
                or any(current['snapshot'][k] != snapshot[k] for k in ('cwd','project_id','workspace_roots'))
                or current['record']['execution_policy'] != source['record']['execution_policy']
                or current['record']['explicit_access_mode'] != source['record']['explicit_access_mode']):
            raise WorkspaceConflict('侧聊原聊天的历史、工作区或权限已改变。')
        with ExitStack() as pins:
            actual = catalog._captured_snapshot(pins, Path(service.directory(owner)), cid, source['record'],
                expected['workspace'], snapshot['execution_context'], snapshot['proof'])
        if (_digest(actual['documents']) != origin['documents_sha256']
                or {k:v for k,v in actual.items() if k != 'documents'} != snapshot):
            raise WorkspaceConflict('侧聊原始配置已改变。')
        expected['scope'] = scope
        source['snapshot'] = actual
        current = _user_side_current(service, owner, cid, expected)
        if current != expected:
            raise WorkspaceConflict('侧聊原始执行来源已改变。')
        return current


class OwnerExecutionTarget:
    def __init__(self, token, service, owner, cid, operation_id, scope_revision, config_path, kind, origin=None, generation=1):
        if token is not _TOKEN:
            raise WorkspaceConflict('操作缺少私有执行授权。')
        self.service, self.owner, self.conversation_id = service, owner, cid
        self.operation_id, self.scope_revision, self.config_path, self.kind = operation_id, scope_revision, config_path, kind
        self.owner_instance_id, self.lease_id, self.generation = _INSTANCE, uuid4().hex, generation
        self._lock, self._closed = threading.RLock(), False
        self._pins, self._reservation, self._expected = ExitStack(), ExitStack(), None
        self._leases, self._brokers, self._runtime = 0, set(), None
        self._runtime_closed = True
        self._process_lease = None
        try:
            # Independent observation prevents destructive history operations,
            # while ordinary main-chat turns continue using their own lifecycle.
            self._reservation.enter_context(service.manager(owner).reserve_owner_execution(cid, operation_id,
                **({'kind': kind} if kind in USER_SIDE_PURPOSES else {})))
            if kind == 'attached_side_resume':
                self._expected = restore_attached_origin(service, owner, cid, origin)
                self.scope_revision = _digest(self._expected)
            value = self._current()
            if not _native_enabled(value['source']['record'], root=service.root, parent_session=kind == 'parent_session',
                                   **({'attached': True} if kind in ATTACHED_SIDE_PURPOSES else {})):
                raise WorkspaceConflict('当前原生组件尚未启用环境助手。')
            self._expected = value
            self.record = deepcopy(value['source']['record'])
            self.source_thread_id = value['source']['source_thread_id']
            self.source_task = deepcopy(value['source']['source_task'])
            self.accepted_cwd = value['workspace']['cwd']
            self.reference = execution.reference(self.record)
            roots = [Path(service.directory(owner)),
                     *(Path(item['path']) for item in value['workspace']['roots'])]
            seen = set()
            for root in roots:
                for path in (*reversed(root.parents), root):
                    if path not in seen:
                        self._pins.enter_context(_directory_grant(path))
                        seen.add(path)
            self.validate()
            from .owner_process_lease import store
            self._process_lease = store(service.directory(owner)).reserve(cid, operation_id,
                self.owner_instance_id, self.lease_id, kind=kind)
        except BaseException:
            self._pins.close()
            self._reservation.close()
            self._closed = True
            raise

    def _current(self):
        service, owner, cid = self.service, self.owner, self.conversation_id
        if self.kind in USER_SIDE_PURPOSES:
            value = _user_side_current(service, owner, cid, self._expected)
            if _digest(value) != self.scope_revision or self._expected is not None and value != self._expected:
                raise WorkspaceConflict('旁聊来源、权限或工作区已改变，请重新读取。')
            return value
        configs = LocalEnvironmentConfigs(service.terminals())
        with configs.terminals._admit(owner, cid) as scope:
            with configs.actions._metadata(owner, cid, scope) as (metadata, revision):
                if revision != self.scope_revision:
                    raise WorkspaceConflict('环境助手工作区已变化，请重新读取。')
                # A selected new config may now exist after the assistant writes
                # it; _path enforces the same authorized metadata boundary.
                path = (configs._selected_path(metadata, self.config_path)
                        if self._expected is None else metadata._path(self.config_path))
                source = (_source(service, owner, cid) if self._expected is None else
                          _retained_source(service, owner, cid, self._expected['source']))
                snapshot = source['snapshot']
                workspace = dict(cwd=snapshot['cwd'], roots=snapshot['workspace_roots'],
                    project_id=snapshot['project_id'])
                verify_workspace(service, workspace)
                if workspace['cwd'] != scope['root']:
                    raise WorkspaceConflict('环境助手工作区尚未获得原生来源的当前授权。')
                # Mutable task display state must not alter an immutable lease.
                task = source['source_task']
                if task is not None:
                    source['source_task'] = {key: task.get(key) for key in (
                        'id', 'conversation_id', 'workdir', 'provider', 'model', 'mode',
                        'access_mode', 'thread_id', 'idempotency_key', 'legacy_chat_owner')}
                source.pop('source_metadata', None)
                value = dict(scope=scope, config_path=str(path), workspace=workspace, source=source)
                if self._expected is not None and value != self._expected:
                    raise WorkspaceConflict('环境助手来源、权限或工作区已改变。')
                return value

    def validate(self):
        with self._lock:
            if self._closed:
                raise WorkspaceConflict('环境助手执行授权已释放。')
            return deepcopy(self._current())

    def workspace(self):
        return self.validate()['workspace']

    def read(self, service, owner, record):
        if (service is not self.service or owner != self.owner
                or record != self._expected['source']['record']):
            raise WorkspaceConflict('环境助手执行授权不属于此来源。')
        value = self.validate()
        return dict(workspace=value['workspace'],
            execution_context=value['source']['snapshot']['execution_context'],
            authority_revision=_digest(value))

    @contextmanager
    def lease(self):
        with self._lock:
            self.validate()
            self._leases += 1
        try:
            yield self
        finally:
            with self._lock:
                self._leases -= 1

    def bind_runtime(self, runtime):
        """Register before start; a failed/unknown start keeps the owner fence."""
        with self._lock:
            self.validate()
            if self._runtime is not None or not callable(getattr(runtime, 'close', None)):
                raise WorkspaceConflict('环境助手运行连接已经绑定。')
            from .runtime import LocalAgentRuntime
            from .transport import StdioJsonRpcTransport
            if not isinstance(runtime, LocalAgentRuntime) or runtime._factory is not StdioJsonRpcTransport:
                raise WorkspaceConflict('独立助手必须使用实际受管原生传输。')
            lease = self._process_lease
            def factory(*args, **kwargs):
                return StdioJsonRpcTransport(*args, **kwargs, owner_lease=lease)
            runtime._factory = factory
            self._runtime, self._runtime_closed = runtime, False

    def close_runtime(self):
        with self._lock:
            if not self._runtime_closed:
                self._runtime.close()
                # LocalAgentRuntime.close proves transport exit before returning.
                phase = self._process_lease.store.read(self.lease_id)['phase']
                if phase == 'prepared':
                    self._process_lease.closed()
                elif phase != 'closed':
                    raise WorkspaceConflict('独立助手进程组退出尚未确认。')
                self._runtime_closed = True

    def open_broker(self, *, cancel_event, request_approval, resolve_tool=None, remote_task_id=None):
        from .owner_execution_broker import OwnerBroker
        with self._lock:
            fresh = self.validate()
            authority = self._operation_authority_from_workspace(fresh['workspace'])
            result = OwnerBroker(self, authority=authority, cancel_event=cancel_event, request_approval=request_approval,
                resolve_tool=resolve_tool, remote_task_id=remote_task_id)
            self._brokers.add(result)
            return result

    def close(self):
        with self._lock:
            if self._closed:
                return
            if not self._runtime_closed or self._leases or any(not item.closed for item in self._brokers):
                raise WorkspaceConflict('环境助手连接或工具尚未关闭，仍保留执行占用。')
            self._pins.close()
            if self._process_lease is not None:
                if self._process_lease.store.read(self.lease_id)['phase'] == 'prepared':
                    self._process_lease.closed()
                self._process_lease.release()
            self._reservation.close()
            self._closed = True

    def _operation_authority_from_workspace(self, workspace):
        record = self.record
        return dict(kind=self.kind, operation_id=self.operation_id, conversation_id=self.conversation_id,
            workdir=self.accepted_cwd, workspace_roots=workspace['roots'],
            provider=record['provider'], model=record['selection']['model'], mode='execute',
            access_mode=access_mode(record['resolved_configuration']),
            resolved_configuration=deepcopy(record['resolved_configuration']))

    @property
    def operation_authority(self):
        self.validate()
        return self._operation_authority_from_workspace(self.workspace())


def admit(service, owner, cid, operation_id, expected_scope_revision, config_path=None, *, kind='environment_assistant', origin=None, generation=1):
    if (kind not in USER_SIDE_PURPOSES | {'environment_assistant'}
            or (kind == 'attached_side_resume') != (origin is not None)
            or type(generation) is not int or not 1 <= generation <= 2**53 - 1
            or kind != 'attached_side_resume' and generation != 1
            or kind in USER_SIDE_PURPOSES and config_path is not None or not isinstance(operation_id, str)
            or re.fullmatch('[0-9a-f]{32}', operation_id) is None
            or not isinstance(cid, str) or re.fullmatch('[0-9a-f]{32}', cid) is None
            or not isinstance(expected_scope_revision, str)
            or re.fullmatch('[0-9a-f]{64}', expected_scope_revision) is None):
        raise WorkspaceConflict('环境助手操作身份无效。')
    return OwnerExecutionTarget(_TOKEN, service, owner, cid, operation_id,
        expected_scope_revision, config_path, kind, origin, generation)


def capability(service, owner, cid):
    """Read-only source/installation check: no lease, capsule or native startup."""
    from .owner_execution_release import RELEASE
    if RELEASE is None:
        return dict(available=False, reason='当前原生组件尚未启用环境助手。')
    try:
        source = _source(service, owner, cid)
        # Capability is exported only by the successor activation manifest. The
        # registry still performs full admission after its prepared CAS.
        enabled = _native_enabled(source['record'], root=service.root)
        return dict(available=enabled, reason=None if enabled else '当前原生组件尚未启用环境助手。')
    except (ValueError, KeyError, TypeError, OSError, RuntimeError):
        return dict(available=False, reason='当前聊天的原生来源或执行配置尚不可用。')
