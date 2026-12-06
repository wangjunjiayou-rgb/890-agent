"""Authenticated entry point for retained native collaboration owners."""
from copy import deepcopy
from dataclasses import replace
import json
import re
import threading

from . import collaboration_release, configuration_launcher, configuration_execution
from .collaboration_journal import CollaborationJournal
from .collaboration_owner import RootOwner, identity
from .collaboration_target import CollaborationTarget
from .configuration_bundle import verify_bundle
from .skill_catalog_context import capture_attempt
from .suggestion_metadata import parse_toml
from .workspace import WorkspaceConflict
from pathlib import Path


def source_allows(snapshot):
    """Host isolation flags never erase the effective source opt-out."""
    def merge(left, right):
        for key, value in right.items():
            if isinstance(value, dict) and isinstance(left.get(key), dict):
                merge(left[key], value)
            else:
                left[key] = deepcopy(value)
    value = {}
    for document in snapshot['documents']:
        if document['enabled']:
            merge(value, parse_toml(document['content']))
    if (value.get('agents') or {}).get('enabled') is False:
        return False
    resolved = {}
    for key, enabled in sorted((value.get('features') or {}).items()):
        canonical = 'multi_agent' if key == 'collab' else key
        if canonical in {'multi_agent', 'multi_agent_v2'}:
            if type(enabled) is not bool:
                return False
            resolved[canonical] = enabled
    return all(value is not False for value in resolved.values())


def enabled(record):
    reference = configuration_execution.reference(record)
    with verify_bundle(Path(reference.code_home).parent, reference):
        home = Path(reference.code_home)
        if json.loads((home / 'descriptor.json').read_bytes()).get('resource_mode') != 'scalar_catalog_v5':
            return False
        original = json.loads((home / 'bundle-manifest.json').read_bytes())['identity']['launcher_identity']
        try:
            collaboration_release.for_identity(original)
            return True
        except configuration_launcher.LauncherError:
            return False


class CollaborationCoordinator:
    def __init__(self, service, user):
        self.service, self.user = service, user
        self.lock, self.closed = threading.RLock(), False
        self.journal = CollaborationJournal(service.directory(user))
        self.owners = {}
        self._recovery_errors = {}
        for row in self.journal.retained():
            self._recover_parent(row['cid'])

    def _recover_parent(self, cid):
        """No process termination, file deletion, task replay or public API."""
        from .owner_process_lease import store
        with self.lock, self.journal.lock:
            if cid in self.owners:
                return False
            row = self.journal.read(cid)
            if row is None:
                return True
            try:
                manager = self.service.managers.get(self.user)
                if manager is None:
                    raise WorkspaceConflict('父会话执行管理器尚未注册。')
                if row['state'] == 'closed':
                    with manager._lock:
                        if cid not in manager._parent_sessions:
                            self._recovery_errors.pop(cid, None)
                            return True
                lease_store = store(self.service.directory(self.user))
                result = lease_store.release_retained_parent(row)
                if row['state'] != 'closed':
                    data = deepcopy(row['data'])
                    data['parent_recovery'] = result
                    data['message'] = '已核实旧父会话资源退出；原任务和操作结果保留，未重复发送。'
                    for child in data['children'].values():
                        if child['status'] not in {'completed', 'interrupted', 'failed', 'errored', 'shutdown'}:
                            child['status'] = 'unknown'
                    self.journal.save(row, 'closed', data)
                if self.service.managers.get(self.user) is not manager:
                    raise WorkspaceConflict('恢复期间父会话执行管理器已改变。')
                manager.release_recovered_parent(cid, row['data']['operation_id'], result['lease_id'])
                self._recovery_errors.pop(cid, None)
                return True
            except WorkspaceConflict as error:
                self._recovery_errors[cid] = str(error)
            except Exception:
                self._recovery_errors[cid] = '旧父会话的来源或清理状态尚未核实，继续保留恢复占用。'
            return False

    def require_no_retained(self, cid):
        self._recover_parent(cid)
        row = self.journal.read(cid)
        if row and row['state'] != 'closed':
            raise WorkspaceConflict('协作子任务仍持有原生连接，请结束协作后再执行历史维护。')

    def retire_idle(self, cid):
        """Called outside manager/conversation locks under a transition fence."""
        with self.lock:
            owner = self.owners.get(cid)
        if owner is None:
            self.require_no_retained(cid)
            return
        with owner.lifecycle:
            if owner.row['state'] != 'closed':
                if not owner._retire_idle():
                    raise WorkspaceConflict('原生任务、子任务或未核实操作仍在运行，不能替换会话。')
                owner.close()
        with self.lock:
            if self.owners.get(cid) is owner:
                self.owners.pop(cid)

    def _new_owner(self, run, task, metadata, captured, collaboration_enabled):
        target = CollaborationTarget(self.service, self.user, task, metadata,
                                     collaboration_enabled=collaboration_enabled)
        try:
            owner = RootOwner(self, target, captured, task, metadata)
        except BaseException:
            target.close()
            raise
        self.owners[task['conversation_id']] = owner
        run.collaboration = owner
        return owner

    def admit_run(self, run, task, metadata):
        cid = task['conversation_id']
        record = metadata.get('captured_configuration')
        if record is None or record['selection']['reasoning_effort'] != 'ultra':
            self.retire_idle(cid)
            return None
        if not enabled(record):
            raise WorkspaceConflict('此聊天的原生组件不能执行 Ultra 协作。')
        # A warm session never replaces the new task's admission. This performs
        # current installation policy, source/capsule, model and permission checks
        # with a fresh startup authority, without reopening the retained session.
        try:
            context = capture_attempt(self.service, self.user, task, metadata)
            captured = self.service.configuration_execution_host(self.user).resolve(
                task, metadata, dict(run.provider), run.cancel_event)
        except BaseException:
            with self.lock:
                stale = self.owners.get(cid)
            if stale is not None:
                with stale.lifecycle:
                    if stale.parent is None:
                        stale.close(force=True)
            raise
        collaboration_enabled = source_allows(context.snapshot)
        if not collaboration_enabled:
            raise WorkspaceConflict('当前配置禁用了主动多智能体。')
        run.parent_authority = captured
        run.parent_collaboration_enabled = collaboration_enabled
        with self.lock:
            if self.closed:
                raise WorkspaceConflict('协作服务已关闭。')
            owner = self.owners.get(cid)
            if owner and owner.row['state'] == 'closed':
                self.owners.pop(cid)
                owner = None
            if owner:
                from .configuration_native import _same_capture
                try:
                    owner.target.validate_attachment(task, metadata)
                    owner.validate()
                    if (owner.collaboration_enabled != collaboration_enabled
                            or owner.captured.execution_policy != captured.execution_policy
                            or not _same_capture(owner.captured.requirements_snapshot, captured.requirements_snapshot)
                            or owner.captured.env != captured.env):
                        raise WorkspaceConflict('当前执行策略或环境已改变，需要安全替换原生会话。')
                except WorkspaceConflict:
                    self.retire_idle(cid)
                    owner = None
                if owner is not None:
                    run.collaboration = owner
                    return replace(captured, collaboration_factory=owner.captured.collaboration_factory)
            old = self.journal.read(cid)
            if old and old['state'] != 'closed':
                self._recover_parent(cid)
                old = self.journal.read(cid)
            if old and old['state'] != 'closed':
                raise WorkspaceConflict('原协作进程和子任务仍待核实，未重复发送新回合。')
            owner = self._new_owner(run, task, metadata, captured, collaboration_enabled)
            return owner.captured

    def attach_run(self, run, settings, task, metadata, definitions):
        owner = run.collaboration
        try:
            return owner.attach(settings, task, metadata, definitions)
        except WorkspaceConflict:
            # Discovery can change the tool set after admission. Only a known
            # idle owner may be retired, and no turn/model request was sent yet.
            if owner.runtime is None:
                raise
            self.retire_idle(task['conversation_id'])
            with self.lock:
                if self.closed:
                    raise WorkspaceConflict('会话服务已关闭。')
                owner = self._new_owner(run, task, metadata, run.parent_authority,
                                        run.parent_collaboration_enabled)
            return owner.attach(replace(settings, captured_configuration=owner.captured), task, metadata, definitions)

    def snapshot(self, cid, *, child_id=None):
        self.service.n['load_conversation'](self.user, cid)
        with self.lock:
            row, owner = self.journal.read(cid), self.owners.get(cid)
        if row is None:
            if child_id is not None:
                raise WorkspaceConflict('此子任务不属于当前聊天。')
            return dict(revision=0, state='not_started', root_thread_id=None,
                        observation_complete=True, recovery_required=False, children=[], requests=[])
        data = deepcopy(row['data'])
        recovery = row['state'] != 'closed' and (owner is None or row['instance'] != owner.target.owner_instance_id)
        result = dict(revision=row['revision'], state='recovery_required' if recovery else row['state'],
            root_thread_id=data['root_thread_id'], root_turn_id=data['root_turn_id'],
            root_status=data['root_status'], observation_complete=data['observation_complete'],
            recovery_required=recovery, children=list(data['children'].values()),
            requests=data.get('requests', []), message=self._recovery_errors.get(cid, data.get('message')) if recovery else data.get('message'))
        for child in result['children']:
            child['observation_complete'], child['recovery_required'] = result['observation_complete'], recovery
        if child_id is not None:
            identity(child_id)
            child = next((item for item in result['children'] if item['id'] == child_id), None)
            if child is None:
                raise WorkspaceConflict('此子任务不属于当前聊天。')
            result['child'] = child
        return result

    def _owner(self, cid):
        self.service.n['load_conversation'](self.user, cid)
        with self.lock:
            owner = self.owners.get(cid)
            if owner is None:
                raise WorkspaceConflict('协作连接未在当前服务中运行，不能重放原操作。')
            return owner

    def effect(self, cid, operation_id):
        self.service.n['load_conversation'](self.user, cid)
        if not isinstance(operation_id, str) or re.fullmatch('[0-9a-f]{32}', operation_id) is None:
            raise ValueError('协作操作标识无效。')
        return self.journal.effect(cid, operation_id)

    def interrupt(self, cid, data, child_id=None):
        field = 'expected_turn_id' if child_id is not None else 'expected_root_turn_id'
        if (type(data) is not dict or set(data) != {'operation_id', field}
                or not isinstance(data['operation_id'], str)
                or re.fullmatch('[0-9a-f]{32}', data['operation_id']) is None
                or data[field] is not None and (not isinstance(data[field], str) or not data[field])):
            raise ValueError('停止协作操作缺少原回合身份。')
        if child_id is not None:
            identity(child_id)
        result = self._owner(cid).interrupt(data['operation_id'], child_id=child_id,
                                            expected_turn_id=data[field])
        return {**self.snapshot(cid), 'effect': result}

    def answer(self, cid, child_id, data):
        if (type(data) is not dict or set(data) not in (
                {'operation_id', 'request_id', 'turn_id', 'decision'},
                {'operation_id', 'request_id', 'turn_id', 'answers'})
                or any(not isinstance(data[key], str) or re.fullmatch('[0-9a-f]{32}', data[key]) is None
                       for key in ('operation_id', 'request_id'))):
            raise ValueError('协作回答操作身份无效。')
        owner = self._owner(cid)
        request = owner.pending.get(data['request_id'])
        if request is None or request['thread_id'] != child_id:
            raise WorkspaceConflict('回答不属于此子任务。')
        result = owner.answer(data['operation_id'], data['request_id'], data['turn_id'],
                              decision=data.get('decision'), answers=data.get('answers'))
        return {**self.snapshot(cid, child_id=child_id), 'effect': result}

    def close(self):
        with self.lock:
            self.closed = True
            owners = list(self.owners.values())
        for owner in owners:
            owner.close()
        self.journal.close()
