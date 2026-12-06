"""One retained native user-side owner; opens without requesting a model turn."""
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
import threading

from .configuration_bundle import BundleReference
from . import environment_assistant_projection as projection
from .ledger import LedgerConflictError
from .owner_execution import admit, attached_origin
from .runtime import RuntimeSettings
from .side_conversation_capsule import ATTACHED_CAPABILITIES, CAPABILITIES, PURPOSE_CONTRACTS, prepare
from .side_conversation_policy import ATTACHED_SIDE_PURPOSES
from .side_conversation_owner import _create_owner
from .side_conversation_requests import SideConversationRequests
from .side_conversation_runtime import SideConversationRuntime
from .skill_roots import SkillRoots
from .transport import TransportTimeoutError


class UserSideChatExecution(SideConversationRequests):
    def __init__(self, service, *, owner, identity, source_scope, journal, row, instance,
                 on_event, on_state, runtime_factory=None):
        if (row['id'] != identity or row['instance'] != instance or row['retired']
                or row['data']['owner']['phase'] != 'prepared'
                or row['data']['source_scope'] != source_scope):
            raise LedgerConflictError('原侧边聊天必须查询或回收，不能重新启动。')
        self.service, self.user, self.identity = service, owner, identity
        self.source_scope = deepcopy(source_scope)
        self.journal, self.row = journal, row
        self.on_event, self.on_state = on_event, on_state
        self.purpose = row['data'].get('purpose', 'user_side_chat')
        if self.purpose in ATTACHED_SIDE_PURPOSES:
            from .attached_side_runtime import AttachedSideRuntime
            self.runtime_factory = runtime_factory or AttachedSideRuntime
        elif self.purpose == 'user_side_chat':
            self.runtime_factory = runtime_factory or SideConversationRuntime
        else:
            raise LedgerConflictError('侧边聊天执行类型无效。')
        self.lock, self.commands, self.lifecycle = threading.RLock(), threading.Lock(), threading.Lock()
        self.stop, self.cancel = threading.Event(), threading.Event()
        self.target = self.owner = self.broker = self.runtime = self.worker = None
        self.tool_workers, self.host_approvals, self.hook_active = set(), {}, {}
        self.mcp_questions = {}
        self.current_tool = threading.local()
        self.restored_messages = None
        self.metadata_only = None

    def update(self, **changes):
        with self.lock:
            data = {**self.row['data'], **deepcopy(changes)}
            self.row = self.journal.update(self.identity, self.row['revision'], data)
            value = self.snapshot()
        self.on_state(value)

    def journal_owner(self, value):
        self.update(owner=value)

    def snapshot(self):
        with self.lock:
            data = self.row['data']
            return {**deepcopy(data['owner']), 'projection': deepcopy(data['projection']),
                    'message': data.get('message')}

    def _continuation(self):
        with self.lock:
            return projection.continuation(self.row['data']['owner'], self.row['data']['projection'],
                                           tool_work_pending=bool(self.tool_workers))

    def prepare(self, *, metadata_only=None, delete_plan=None):
        with self.commands:
            if (metadata_only == 'delete') != (delete_plan is not None):
                raise LedgerConflictError('删除侧聊需要已验证的范围。')
            if metadata_only is not None and (self.purpose != 'attached_side_resume' or metadata_only not in ('rename','archive','restore','delete')):
                raise LedgerConflictError('当前侧聊执行类型不支持此目录操作。')
            if self.owner is not None or self.row['data']['owner']['phase'] != 'prepared':
                if self.metadata_only != metadata_only or delete_plan is not None and delete_plan != self.row['data'].get('proof',{}).get('attachment',{}).get('delete_plan'):
                    raise LedgerConflictError('侧聊执行用途不一致。')
                return self.snapshot()
            self.metadata_only = metadata_only
            try:
                with self.lifecycle:
                    if self.stop.is_set():
                        return self.snapshot()
                    purpose = self.purpose
                    origin = self.row['data'].get('origin') if purpose == 'attached_side_resume' else None
                    self.target = admit(self.service, self.user, self.source_scope['conversation_id'], self.identity,
                        self.source_scope['scope_revision'], config_path=None, kind=purpose,
                        **({'origin': origin, 'generation': self.row['data']['generation']} if origin is not None else {}))
                    target = self.target
                    record = target.record
                    authority = self.service.configuration_execution_host(self.user).owner_execution_authority(
                        record, target, self.cancel)
                    self.broker = target.open_broker(cancel_event=self.cancel,
                        request_approval=lambda kind,payload: self._host_approval(self,kind,payload),
                        resolve_tool=lambda *args,**kwargs: self._resolve_tool(self,*args,**kwargs),
                        remote_task_id=lambda remote_id: self._remote_task(self,remote_id))
                    reference = BundleReference(**record['reference'])
                    _, scope = SkillRoots(self.service)._owner(self.user)
                    proof = dict(schema_version=1, contract=PURPOSE_CONTRACTS[purpose], state='ready',
                        owner_scope=scope, conversation_id=self.source_scope['conversation_id'], operation_id=self.identity,
                        owner_instance_id=target.owner_instance_id, generation=target.generation, lease_id=target.lease_id,
                        configuration_fingerprint=reference.fingerprint, configuration_descriptor_sha256=reference.descriptor_sha256,
                        accepted_cwd=target.accepted_cwd, source_thread_id=target.source_thread_id,
                        capabilities=list(ATTACHED_CAPABILITIES if purpose in ATTACHED_SIDE_PURPOSES else CAPABILITIES))
                    runtime_options = {}
                    if purpose == 'attached_side_create':
                        origin = attached_origin(target.validate())
                        def confirm(result):
                            target.validate()
                            self.journal.bind_attachment(self.identity, host_id='local',
                                parent_thread_id=target.source_thread_id, fork_response=result)
                        runtime_options['confirm_attachment'] = confirm
                    elif purpose == 'attached_side_resume':
                        binding = self.journal.attachment(self.identity, host_id='local',
                            conversation_id=self.source_scope['conversation_id'], parent_thread_id=target.source_thread_id)
                        if binding['reference'] != reference.as_dict() or binding['owner_scope'] != scope:
                            raise LedgerConflictError('侧聊绑定与当前的配置或用户不一致。')
                        proof['attachment'] = runtime_options['attachment'] = {
                            'child_id':binding['child_thread_id'], 'rollout_path':binding['rollout_path']}
                        if delete_plan is not None:
                            from .attached_side_delete import AttachedSideDeleteScopeError, expected_delete_receipt, inspect_delete
                            expected_delete_receipt(binding, delete_plan)
                            if inspect_delete(binding, archived=delete_plan['members'][0]['archived']) != delete_plan:
                                raise AttachedSideDeleteScopeError('侧聊或其子任务自确认后已改变。')
                            proof['attachment']['delete_plan'] = deepcopy(delete_plan)
                    self.update(proof=proof, reference=record['reference'],
                                **({'origin':origin} if purpose == 'attached_side_create' else {}))

                    def runtime_factory(admit_owner):
                        def capsule(ref, release, *, skills_ack=None, environment_ack=None):
                            return prepare(self.service, self.user, reference=ref, candidate_sha256=release['sha256'],
                                accepted_cwd=target.accepted_cwd, admit_owner=admit_owner,
                                skills_descriptor_sha256=(skills_ack or {}).get('descriptorSha256'),
                                environment_descriptor_sha256=(environment_ack or {}).get('descriptorSha256'),
                                owner_lease=target._process_lease, purpose=purpose)
                        selected = capsule
                        if purpose in ATTACHED_SIDE_PURPOSES:
                            from .configuration_launcher import _AttachedSideFactory
                            selected = _AttachedSideFactory(capsule)
                        captured = replace(authority, side_conversation_factory=selected, memory_factory=None)
                        self.runtime = self.runtime_factory(RuntimeSettings(exe=self.service.manager(self.user).runtime_exe,
                            code_home=Path(record['reference']['code_home']), cwd=Path(record['runtime_base']),
                            model=record['selection']['model'], reasoning_effort=record['selection']['reasoning_effort'],
                            base_url='', api_key='', tool_access='native_tools', captured_configuration=captured),
                            accepted_cwd=target.accepted_cwd, purpose=purpose, **runtime_options)
                        target.bind_runtime(self.runtime)
                        return self.runtime

                    self.owner = _create_owner(purpose=purpose, proof=proof, reference=reference, owner_scope=scope,
                        accepted_cwd=target.accepted_cwd, config_path=None, refresh_config=None,
                        runtime_factory=runtime_factory, journal=self.journal_owner, admit_lifecycle=target.lease,
                        route_request=lambda owner,event: self._request(self,owner,event),
                        pending_continuation=lambda child,turn: self._continuation(), cancelled=self.stop.is_set,
                        bind_hooks=lambda owner,runtime,child: self._bind_hook_mcp(self,owner,runtime,child))
                    # Metadata owners only verify the inherited native tool list. Their
                    # private operation has no caller to approve an MCP connection.
                    expected = target.validate()['source']['definitions'] if metadata_only is not None else self.broker.definitions()
                    self.owner.prepare(expected_tools=expected,
                        **({'restore_only':metadata_only == 'restore', 'metadata_only':True} if metadata_only is not None else {}))
                    if purpose == 'attached_side_resume' and metadata_only is None:
                        self.restored_messages = self.runtime.read_side_messages()
            except Exception:
                self.update(message='打开结果尚未确认，未重复创建；请查询原侧边聊天或关闭。')
                raise
            finally:
                if self.owner is not None and self.runtime is not None and not self.stop.is_set() and metadata_only is None:
                    self.worker = threading.Thread(target=self._poll, daemon=True,
                        name='890-user-side-events-' + self.identity[:8])
                    self.worker.start()
            return self.snapshot()

    def delete_attached(self, *, on_dispatch):
        with self.commands:
            if (self.stop.is_set() or self.target is None or self.owner is None or self.metadata_only != 'delete'
                    or not callable(on_dispatch)):
                raise LedgerConflictError('侧聊删除尚未准备好。')
            def dispatch():
                self.target.validate()
                with self.lock:
                    if self.row['retired'] or self.tool_workers or self.host_approvals or self.hook_active:
                        raise LedgerConflictError('侧聊中仍有待处理的操作。')
                on_dispatch()
            return self.owner.delete_attached(on_dispatch=dispatch)

    def modify_attached(self, data, *, on_dispatch):
        from .attached_side_actions import _normalize
        data = _normalize(data)
        action = 'rename' if 'title' in data else 'archive' if data['archived'] else 'restore'
        with self.commands:
            if (self.stop.is_set() or self.target is None or self.owner is None or self.purpose not in ATTACHED_SIDE_PURPOSES
                    or (self.metadata_only is not None and self.metadata_only != action)
                    or (action == 'restore' and self.metadata_only != 'restore')):
                raise LedgerConflictError('侧聊执行尚未准备好处理此操作。')
            def dispatch():
                with self.lock:
                    if self.row['retired'] or self.tool_workers or self.host_approvals or self.hook_active:
                        raise LedgerConflictError('侧聊中仍有待处理的操作。')
                on_dispatch()
            return self.owner.modify_attached(action, title=data.get('title'), on_dispatch=dispatch)

    def _poll(self):
        try:
            while not self.stop.is_set():
                try:
                    event = self.owner.poll(timeout=.2)
                except TransportTimeoutError:
                    continue
                if event is not None:
                    with self.lock:
                        self.update(projection=projection.project(self.row['data']['projection'], event))
                    self.on_event(event)
                    self.owner.settle()
        except Exception:
            if not self.stop.is_set():
                with self.lock:
                    state = {**self.row['data']['owner'], 'state': 'unknown'}
                self.update(owner=state, message='原侧边聊天的运行状态尚未确认，未重新启动。')

    def submit_queued(self, task, meta, items, message_id, before_dispatch):
        from .queued_side_chat import same_configuration
        with self.commands:
            if self.stop.is_set() or self.target is None or self.owner is None or self.metadata_only is not None:
                raise LedgerConflictError('侧边聊天尚未准备完成。')
            current = self.target.validate()
            source = current['source']
            if (self.purpose != 'attached_side_create'
                    or self.source_scope['conversation_id'] != task['conversation_id']
                    or current['workspace']['cwd'] != task['workdir']
                    or not same_configuration(meta['captured_configuration'], source['record'])):
                raise LedgerConflictError('该侧聊与排队消息原先捕获的工作目录或配置不一致。')
            return self.owner.submit_initial(meta['input'], queued=(items,message_id), before_dispatch=before_dispatch)

    def submit(self, text):
        with self.commands:
            if self.stop.is_set() or self.target is None or self.owner is None or self.metadata_only is not None:
                raise LedgerConflictError('侧边聊天尚未准备完成。')
            self.target.validate()
            if self.snapshot()['state'] == 'unknown':
                raise LedgerConflictError('原侧边聊天结果尚未确认，未重复发送。')
            if self.cancel.is_set() and not self.tool_workers:
                self.cancel.clear()
            state = self.owner.snapshot()
            if state['state'] == 'ready' and state['phase'] == 'boundary_confirmed':
                return self.owner.submit_initial(text)
            return self.owner.follow_up(text)

    def cancel_turn(self):
        with self.commands:
            if self.target is None or self.owner is None:
                return self.snapshot()
            self.target.validate()
            state = self.owner.snapshot()
            if state['phase'] != 'turn_running' or not state['turn_id']:
                return self.snapshot()
            self.cancel.set()
            self.runtime.interrupt(state['child_id'], state['turn_id'])
            return self.snapshot()

    def respond(self, request):
        # prepare holds commands until the inherited tool catalog is verified.
        # Its one host-only connection approval must be answerable meanwhile.
        with self.lock:
            if self.row['data']['owner']['phase'] == 'prepared':
                if (request.get('response_id') not in self.host_approvals or self.stop.is_set()
                        or self.target is None or self.metadata_only is not None):
                    raise LedgerConflictError('此问题或批准请求已结束。')
                self.target.validate()
                self._answer(self, request)
                return self.snapshot()
        with self.commands:
            self.target.validate()
            self._validate_answer(self, request)
            self._answer(self, request)
            return self.snapshot()

    def cancel_prepare(self):
        self.stop.set()
        self.cancel.set()

    def discard(self):
        with self.commands:
            if self.row['retired']:
                return self.snapshot()
            self.stop.set(); self.cancel.set()
            try:
                with self.lifecycle:
                    if self.owner is not None:
                        self.owner.discard()
                    elif self.runtime is not None:
                        self.runtime.close()
                    if self.target is not None:
                        self.target.close_runtime()
                if self.worker is not None and self.worker is not threading.current_thread():
                    self.worker.join(timeout=1)
                    if self.worker.is_alive():
                        raise RuntimeError('侧边聊天事件处理尚未结束。')
                if self.tool_workers:
                    raise RuntimeError('侧边聊天工具仍在结束。')
                if self.broker is not None:
                    self.broker.close()
                if self.target is not None:
                    self.target.close()
            except Exception:
                with self.lock:
                    state = {**self.row['data']['owner'], 'state': 'cleanup_failed'}
                self.update(owner=state, message='侧边聊天尚未完全关闭，请重试关闭。')
                raise
            with self.lock:
                data = {**self.row['data'], 'owner': {**self.row['data']['owner'], 'state': 'discarded', 'phase': 'retired'}, 'message': None}
                self.row = self.journal.update(self.identity, self.row['revision'], data, retired=True)
            self.on_state(self.snapshot())
            return self.snapshot()
