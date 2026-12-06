"""Authenticated, retained native environment assistants with explicit effects."""
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import threading
from uuid import uuid4

from .configuration_bundle import BundleReference
from .environment_assistant_journal import EnvironmentAssistantJournal, operation_id
from . import environment_assistant_projection as projection
from .ledger import LedgerConflictError
from .local_environment_configs import LocalEnvironmentConfigs
from .manager import redact_diagnostic
from .runtime import RuntimeSettings
from .side_conversation_capsule import CAPABILITIES, _FIELDS, _ID, _SHA, _key, _match, native_id, prepare
from .side_conversation_owner import _create_owner
from .side_conversation_runtime import SideConversationRuntime
from .side_conversation_requests import SideConversationRequests
from .skill_roots import SkillRoots
from .transport import TransportTimeoutError


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


class _Entry:
    def __init__(self, owner, row, journal):
        self.user, self.row, self.journal = owner, row, journal
        self.lock, self.commands, self.lifecycle = threading.RLock(), threading.Lock(), threading.Lock()
        self.stop, self.cancel = threading.Event(), threading.Event()
        self.target = self.owner = self.broker = self.runtime = self.worker = None
        self.tool_workers, self.host_approvals = set(), {}
        self.hook_active = {}
        self.current_tool = threading.local()

    def update(self, **changes):
        with self.lock:
            data = {**self.row['data'], **deepcopy(changes)}
            self.row = self.journal.update(self.row['id'], self.row['revision'], data)

    def journal_owner(self, value):
        self.update(owner=value)


class EnvironmentAssistants(SideConversationRequests):
    def __init__(self, service, terminals, *, runtime_factory=SideConversationRuntime):
        self.service, self.terminals = service, terminals
        self.configs = LocalEnvironmentConfigs(terminals)
        self.runtime_factory = runtime_factory
        self.instance = uuid4().hex
        self.lock, self.closed, self.released = threading.RLock(), False, False
        self.journals, self.entries = {}, {}

    def _journal(self, user):
        with self.lock:
            if self.closed:
                raise RuntimeError('项目配置助手已关闭。')
            if user not in self.journals:
                self.journals[user] = EnvironmentAssistantJournal(self.service.directory(user))
            return self.journals[user]

    @contextmanager
    def _scope(self, user, cid, request=None):
        with self.terminals._admit(user, cid) as scope:
            with self.configs.actions._metadata(user, cid, scope) as (metadata, revision):
                if request is not None and request['scope_revision'] != revision:
                    raise LedgerConflictError('项目目录已变化，请重新打开配置助手。')
                path = (self.configs._selected_path(metadata, request['config_path']) if request is not None
                        else self.configs._new_path(metadata))
                # Native target source dedupes by the actual workspace, independently
                # of the current conversation and transient terminal registry instance.
                key = _digest({'root': scope['root'], 'identity': scope['root_identity']})
                yield scope, metadata, revision, str(path), key

    def capability(self, user, cid):
        from .owner_execution import capability
        with self._scope(user, cid) as (_, _, revision, path, key):
            row = self._journal(user).current(key)
        support = capability(self.service, user, cid)
        return {**support, 'scope_revision': revision, 'config_path': path,
                'session': self._public(user, row) if row else None}

    def create(self, user, cid, data):
        if type(data) is not dict or set(data) != {'operation_id', 'scope_revision', 'config_path'}:
            raise ValueError('助手仅接受操作标识、当前工作区版本和配置路径。')
        identity = operation_id(data['operation_id'])
        with self._scope(user, cid, data) as (scope, _, revision, path, key):
            journal = self._journal(user)
            if journal.current(key) is None:
                from .owner_execution import capability
                support = capability(self.service, user, cid)
                if support.get('available') is not True:
                    raise LedgerConflictError(support.get('reason') or '此聊天暂不支持项目配置助手。')
            row, created = journal.reserve(identity, scope_key=key, instance=self.instance,
                request={'conversation_id': cid, **data}, initial=dict(conversation_id=cid,
                    scope=scope, scope_revision=revision, config_path=path,
                    owner=dict(state='prepared', phase='prepared', child_id=None, turn_id=None, selection=None),
                    projection=projection.initial(), message=None, tools={}, proof=None))
            if created:
                entry = _Entry(user, row, journal)
                with self.lock:
                    if self.closed:
                        raise RuntimeError('项目配置助手已关闭。')
                    self.entries[(user, identity)] = entry
                    entry.worker = threading.Thread(target=self._run, args=(entry,), daemon=True,
                                                    name='890-environment-' + identity[:8])
                    entry.worker.start()
        return {**self._public(user, row), 'request_id': identity}

    def _row(self, user, cid, identity, *, cleanup=False):
        row = self._journal(user).read(operation_id(identity))
        if cleanup and cid == row['data']['conversation_id']:
            # Cleanup of one's own retained process must remain possible after
            # archive/move; this path never authorizes another tool or model turn.
            return row
        with self._scope(user, cid) as (_, _, _, _, key):
            if key != row['scope_key']:
                raise LedgerConflictError('此助手不属于当前项目目录。')
        return row

    def get(self, user, cid, identity):
        return self._public(user, self._row(user, cid, identity, cleanup=True))

    def _public(self, user, row):
        data, state = row['data'], row['data']['owner']
        with self.lock:
            entry = self.entries.get((user, row['id']))
        value = deepcopy(data['projection'])
        for request in value['requests']:
            request.pop('native_id', None)
            request['can_answer'] = bool(entry and not entry.stop.is_set() and not entry.cancel.is_set()
                                         and request.get('status') == 'pending')
        recovery = row['instance'] != self.instance and not row['retired']
        selection = deepcopy(state.get('selection'))
        if selection:
            selection['scope_revision'] = data['scope_revision']
        return dict(id=row['id'], revision=row['revision'], conversation_id=data['conversation_id'],
            state='recovery_required' if recovery else state['state'], phase=state['phase'],
            config_path=data['config_path'], turn_id=state.get('turn_id'), projection=value,
            selection=selection, message=data.get('message'),
            can_send=bool(entry and state['state'] in ('completed', 'failed', 'interrupted')
                          and state['phase'] == 'turn_terminal' and not entry.stop.is_set()
                          and self._continuation(entry) is False),
            can_stop=bool(entry and state['phase'] == 'turn_running' and state.get('turn_id')
                          and not entry.cancel.is_set()))

    def _continuation(self, entry):
        with entry.lock:
            data = entry.row['data']
            return projection.continuation(data['owner'], data['projection'],
                tool_work_pending=bool(entry.tool_workers) or any(
                    item['state'] in ('submitted', 'unknown') for item in data['tools'].values()))

    def _refresh(self, entry, path):
        entry.target.validate()
        data = entry.row['data']
        with self._scope(entry.user, data['conversation_id'], {
                'scope_revision': data['scope_revision'], 'config_path': path}) as (_, metadata, _, _, _):
            return metadata.read(path)['environment']

    def _run(self, entry):
        from .owner_execution import admit
        data, identity = entry.row['data'], entry.row['id']
        try:
            with entry.lifecycle:
                if entry.stop.is_set():
                    return
                entry.target = admit(self.service, entry.user, data['conversation_id'], identity,
                    data['scope_revision'], data['config_path'], kind='environment_assistant')
                target = entry.target
                record = target.record
                authority = self.service.configuration_execution_host(entry.user).owner_execution_authority(record, target, entry.cancel)
                entry.broker = target.open_broker(cancel_event=entry.cancel,
                    request_approval=lambda kind, payload: self._host_approval(entry, kind, payload),
                    resolve_tool=lambda *args, **kwargs: self._resolve_tool(entry, *args, **kwargs),
                    remote_task_id=lambda remote_id: self._remote_task(entry, remote_id))
                definitions = entry.broker.definitions()
                reference = BundleReference(**record['reference'])
                _, scope = SkillRoots(self.service)._owner(entry.user)
                proof = dict(schema_version=1, contract='side_conversation_owner_v1', state='ready',
                    owner_scope=scope, conversation_id=data['conversation_id'], operation_id=identity,
                    owner_instance_id=target.owner_instance_id, generation=target.generation, lease_id=target.lease_id,
                    configuration_fingerprint=reference.fingerprint,
                    configuration_descriptor_sha256=reference.descriptor_sha256,
                    accepted_cwd=target.accepted_cwd, source_thread_id=target.source_thread_id, capabilities=list(CAPABILITIES))
                entry.update(proof=proof)

                def runtime_factory(admit_owner):
                    def capsule(ref, release, *, skills_ack=None, environment_ack=None):
                        return prepare(self.service, entry.user, reference=ref, candidate_sha256=release['sha256'],
                            accepted_cwd=target.accepted_cwd, admit_owner=admit_owner,
                            skills_descriptor_sha256=(skills_ack or {}).get('descriptorSha256'),
                            environment_descriptor_sha256=(environment_ack or {}).get('descriptorSha256'),
                            owner_lease=target._process_lease)
                    captured = replace(authority, side_conversation_factory=capsule, memory_factory=None)
                    entry.runtime = self.runtime_factory(RuntimeSettings(exe=self.service.manager(entry.user).runtime_exe,
                        code_home=Path(record['reference']['code_home']), cwd=Path(record['runtime_base']),
                        model=record['selection']['model'], reasoning_effort=record['selection']['reasoning_effort'],
                        base_url='', api_key='', tool_access='native_tools', captured_configuration=captured),
                        accepted_cwd=target.accepted_cwd)
                    target.bind_runtime(entry.runtime)
                    return entry.runtime

                entry.owner = _create_owner(proof=proof, reference=reference, owner_scope=scope,
                    accepted_cwd=target.accepted_cwd, config_path=data['config_path'],
                    runtime_factory=runtime_factory, journal=entry.journal_owner, admit_lifecycle=target.lease,
                    route_request=lambda owner, event: self._request(entry, owner, event),
                    refresh_config=lambda path: self._refresh(entry, path),
                    pending_continuation=lambda child, turn: self._continuation(entry), cancelled=entry.stop.is_set,
                    bind_hooks=lambda owner, runtime, child: self._bind_hook_mcp(entry, owner, runtime, child))
                try:
                    entry.owner.start(expected_tools=definitions)
                except Exception:
                    entry.update(message='助手启动结果尚未确认，未重新提交。可查询原操作或关闭助手。')
            while not entry.stop.is_set():
                try:
                    event = entry.owner.poll(timeout=.2)
                except TransportTimeoutError:
                    continue
                if event is not None:
                    with entry.lock:
                        entry.update(projection=projection.project(entry.row['data']['projection'], event))
                    entry.owner.settle()
        except Exception:
            with entry.lock:
                if not entry.stop.is_set():
                    entry.update(owner={**entry.row['data']['owner'], 'state': 'unknown'},
                                 message='助手连接或执行结果尚未确认，未自动重试；请查看原操作或关闭助手。')
        # A complete turn retains runtime, broker and target. Explicit discard
        # or service shutdown owns cleanup, including a failed startup.




            # No external effect or file write remains to retain an ordinary
            # worker lifetime. Closed owners reject completion above.








    def _effect(self, user, cid, identity, data, kind):
        required = {'request_id', 'expected_revision'}
        variants = {'messages': [{'message'}], 'cancel': [{'expected_turn_id'}],
                    'answers': [{'response_id', 'decision'}, {'response_id', 'answers'}], 'discard': [set()]}
        if (type(data) is not dict or not any(set(data) == required | option for option in variants[kind])
                or type(data['expected_revision']) is not int or data['expected_revision'] < 0):
            raise ValueError('助手操作字段无效。')
        operation_id(data['request_id'])
        row = self._row(user, cid, identity, cleanup=kind == 'discard')
        with self.lock:
            entry = self.entries.get((user, identity))
        if entry is None:
            if kind == 'discard' and row['instance'] != self.instance:
                return self._recover_discard(user, row['id'], data)
            raise LedgerConflictError('临时助手未在当前服务中运行；需要核实原进程清理，不能重复发起。')
        with entry.commands:
            old, fresh = entry.journal.reserve_effect(identity, data['request_id'], {'kind': kind, **data})
            if not fresh and not (kind == 'discard' and old['state'] == 'submitted'):
                result = old.get('result') or {}
                return {**self._public(user, entry.journal.read(identity)), 'request_id': data['request_id'],
                        'effect_state': 'rejected' if result.get('rejected') else old['state']}
            try:
                # Cleanup can safely repeat the same request after a lost ACK;
                # it never submits another turn or tool.
                # Streamed text advances the global display revision. Stops and
                # answers are instead bound to their exact live turn/request;
                # closing names the retained assistant itself.
                if fresh and (data['expected_revision'] > entry.row['revision'] or
                              kind == 'messages' and entry.row['revision'] != data['expected_revision']):
                    raise LedgerConflictError('助手状态已变化，操作尚未发送，请重新读取后操作。')
                if kind != 'discard':
                    entry.target.validate()
                if kind == 'messages':
                    text = data['message']
                    if not isinstance(text, str) or not text.strip() or len(text) > 16000:
                        raise ValueError('请输入不超过 16000 字的消息。')
                    if not self._public(user, entry.row)['can_send']:
                        raise LedgerConflictError('请等待当前回合结束后再发送。')
                elif kind == 'cancel':
                    state = entry.owner.snapshot()
                    if state['phase'] != 'turn_running' or state['turn_id'] != data['expected_turn_id']:
                        raise LedgerConflictError('助手当前回合已变化，未停止其他回合。')
                elif kind == 'answers':
                    self._validate_answer(entry, data)
            except Exception as error:
                # Validation has not dispatched an effect. Persist that fact so
                # reconnects can release this submit ID without guessing.
                entry.journal.finish_effect(identity, data['request_id'], {'rejected': str(error)})
                return {**self._public(user, entry.row), 'request_id': data['request_id'],
                        'effect_state': 'rejected', 'message': redact_diagnostic(str(error))}
            if kind == 'discard':
                self._discard(entry)
            else:
                if kind == 'messages':
                    if entry.cancel.is_set() and not entry.tool_workers:
                        entry.cancel.clear()
                    with entry.lock:
                        value = deepcopy(entry.row['data']['projection'])
                        value['messages'].append(dict(id=data['request_id'], role='user', text=text, status='submitted'))
                        entry.update(projection=value)
                    entry.owner.follow_up(text)
                elif kind == 'cancel':
                    entry.cancel.set()
                    entry.runtime.interrupt(state['child_id'], state['turn_id'])
                else:
                    self._answer(entry, data)
            entry.journal.finish_effect(identity, data['request_id'], {'state': entry.row['data']['owner']['state']})
            return {**self._public(user, entry.row), 'request_id': data['request_id'],
                    'effect_state': 'acknowledged'}

    def _recover_discard(self, user, identity, data):
        # The two SQLite commits are deliberately ordered. A submitted effect
        # re-enters after any crash; it never creates an owner or sends a turn.
        from .owner_process_lease import store
        with self.lock:
            journal = self._journal(user)
            row = journal.read(identity)
            old, fresh = journal.reserve_effect(identity, data['request_id'], {'kind': 'discard', **data})
            if not fresh and old['state'] == 'acknowledged':
                return {**self._public(user, row), 'request_id': data['request_id'],
                        'effect_state': 'rejected' if (old.get('result') or {}).get('rejected') else 'acknowledged'}
            if data['expected_revision'] > row['revision']:
                raise LedgerConflictError('助手状态已变化，请先查询原操作。')
            if not row['retired']:
                proof = row['data'].get('proof')
                directory, scope = SkillRoots(self.service)._owner(user)
                if (type(proof) is not dict or set(proof) != _FIELDS
                        or type(proof['schema_version']) is not int or proof['schema_version'] != 1
                        or proof['contract'] != 'side_conversation_owner_v1' or proof['state'] != 'ready'
                        or proof['owner_scope'] != scope or not _match(_SHA, scope)
                        or proof['conversation_id'] != row['data']['conversation_id'] or proof['operation_id'] != identity
                        or any(not _match(_ID, proof[k]) for k in ('operation_id', 'owner_instance_id', 'lease_id'))
                        or type(proof['generation']) is not int or not 1 <= proof['generation'] <= 2**53 - 1
                        or any(not _match(_SHA, proof[k]) for k in ('configuration_fingerprint', 'configuration_descriptor_sha256'))
                        or _key(proof['accepted_cwd']) != _key(row['data']['scope']['root'])
                        or not native_id(proof['source_thread_id']) or proof['capabilities'] != list(CAPABILITIES)):
                    raise LedgerConflictError('缺少完整的原助手归属证明，继续保留占用。')
                release_owner = getattr(self.service.manager(user), 'release_recovered_owner', None)
                if not callable(release_owner):
                    raise LedgerConflictError('当前运行组件无法核对原助手归属，请保留原会话。')
                store(directory).release_recovered(proof['lease_id'], conversation_id=proof['conversation_id'],
                    operation_id=identity, owner_instance_id=proof['owner_instance_id'], proof=proof)
                release_owner(proof['conversation_id'], identity, proof['lease_id'])
                state = {**row['data'], 'owner': {**row['data']['owner'], 'state': 'discarded', 'phase': 'retired'},
                         'message': None}
                row = journal.update(identity, row['revision'], state, retired=True)
            elif row['data']['owner']['state'] != 'discarded' or row['data']['owner']['phase'] != 'retired':
                raise LedgerConflictError('原助手关闭结果尚未确认。')
            # If retirement committed before a lost ACK, do not touch any newer
            # owner's fence. Only finish the original durable receipt.
            journal.finish_effect(identity, data['request_id'], {'state': 'discarded'})
            return {**self._public(user, row), 'request_id': data['request_id'], 'effect_state': 'acknowledged'}



    def messages(self, user, cid, identity, data):
        return self._effect(user, cid, identity, data, 'messages')

    def answers(self, user, cid, identity, data):
        return self._effect(user, cid, identity, data, 'answers')

    def cancel(self, user, cid, identity, data):
        return self._effect(user, cid, identity, data, 'cancel')

    def discard(self, user, cid, identity, data):
        return self._effect(user, cid, identity, data, 'discard')

    def _discard(self, entry):
        if entry.row['retired']:
            return
        entry.stop.set()
        entry.cancel.set()
        try:
            # Native close must precede target release. Broker workers may own
            # independent effects, so completion also requires their real exit.
            with entry.lifecycle:
                if entry.owner is not None:
                    entry.owner.discard()
                elif entry.runtime is not None:
                    entry.runtime.close()
                if entry.target is not None:
                    entry.target.close_runtime()
            if entry.worker and entry.worker is not threading.current_thread():
                entry.worker.join(timeout=1)
                if entry.worker.is_alive():
                    raise RuntimeError('助手启动或事件线程尚未退出。')
            if entry.tool_workers:
                raise RuntimeError('助手工具仍在结束，请稍后重试关闭。')
            if entry.broker:
                entry.broker.close()
            if entry.target:
                entry.target.close()
        except Exception:
            entry.update(owner={**entry.row['data']['owner'], 'state': 'cleanup_failed'},
                         message='助手资源尚未完全释放，请重试关闭；不会重新发送任务。')
            raise
        with entry.lock:
            data = {**entry.row['data'], 'owner': {**entry.row['data']['owner'], 'state': 'discarded', 'phase': 'retired'},
                    'message': None}
            entry.row = entry.journal.update(entry.row['id'], entry.row['revision'], data, retired=True)

    def close(self):
        with self.lock:
            if self.released:
                return
            self.closed = True
            entries = list(self.entries.values())
        failure = None
        for entry in entries:
            try:
                with entry.commands:
                    self._discard(entry)
            except Exception as error:
                failure = error
        if failure is not None:
            raise failure
        for journal in self.journals.values():
            journal.close()
        self.released = True
