"""One native event pump; parent turns attach and detach without owning children."""
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import replace
import json
import hashlib
import queue
import threading
from uuid import UUID, uuid4

from .collaboration_execution_capsule import CAPABILITIES, _coordinator_grant, prepare
from .configuration import approval_allowed
from . import dynamic_tool_state
from .dynamic_tool_state import tools_equal
from .manager import redact_diagnostic
from .runtime import LocalAgentRuntime
from .skill_roots import SkillRoots
from .owner_capsule_recovery import bind_parent
from .transport import TransportError, TransportTimeoutError
from .workspace import WorkspaceConflict

_TERMINAL = {'completed', 'interrupted', 'failed', 'errored', 'shutdown'}
_APPROVALS = {'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
              'item/permissions/requestApproval'}


def identity(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise WorkspaceConflict('协作线程身份无效。')
    return value


def _same_hook_mcp_authority(left, right):
    if left is None or right is None:
        return left is right
    # This private authority contains captured data only, including any plugin
    # receipt/proofs. Comparing a field subset could reuse a stale parent grant.
    return type(left) is type(right) and vars(left) == vars(right)


def _retained_hook_mcp(row, cid, owner_scope):
    if row is None:
        return {}
    records = row['data'].get('hook_mcp', {})
    if row['cid'] != cid or not isinstance(records, dict):
        raise WorkspaceConflict('原 MCP Hook 未决记录归属无效。')
    result = {}
    for key, value in records.items():
        if (not isinstance(value, dict) or value.get('state') not in {'submitted', 'unknown'}
                or value.get('conversation_id') != cid or value.get('owner_scope') != owner_scope):
            raise WorkspaceConflict('原 MCP Hook 未决记录尚未核实。')
        result[key] = deepcopy(value)
    return result


class RootOwner:
    def __init__(self, registry, target, captured, task, metadata):
        self.registry, self.target, self.cid = registry, target, target.conversation_id
        self.collaboration_enabled = target.collaboration_enabled
        self.lock, self.dispatch, self.lifecycle = threading.RLock(), threading.RLock(), threading.RLock()
        self.stop, self.cancel = threading.Event(), threading.Event()
        self.runtime = self.pump = self.broker = self.parent = None
        self._detached_view, self._detach_force = None, False
        self._started, self._starting = None, False
        self._bound_root, self._root_tools_state = None, None
        self._early, self.workers, self.pending = [], set(), {}
        self._tool_context = threading.local()
        self._parent_task_id = task['id']
        self._hook_mcp_inflight = {}
        from .configuration_hooks import owner_scope
        self._hook_owner_scope = owner_scope(target.owner)
        retained_hooks = _retained_hook_mcp(registry.journal.read(self.cid), self.cid, self._hook_owner_scope)
        self._scan_lock = threading.Lock()
        self._instructions = metadata['instructions']
        self._lease_count = 0
        self.root_id, self.root_turn, self.root_status = task.get('thread_id'), None, 'idle'
        self.children, self.complete = {}, False
        _, scope = SkillRoots(target.service)._owner(target.owner)
        if captured.skills_factory is None:
            raise WorkspaceConflict('父会话缺少已准入的技能资源来源。')
        resource_binding = bind_parent(target._process_lease, reference=target.reference,
            owner_scope=scope, accepted_cwd=target.accepted_cwd, collaboration=self.collaboration_enabled)
        self.row = registry.journal.open(self.cid, target.owner_instance_id,
            dict(root_thread_id=self.root_id, root_turn_id=None, root_status='idle',
                 lease_id=target.lease_id, operation_id=target.operation_id,
                 observation_complete=False, children={}, requests=[], tools={}, message=None,
                 hook_mcp=retained_hooks, parent_capsule_binding=resource_binding))

        def skills_factory(reference, release):
            return captured.skills_factory(reference, release, parent_lease=target._process_lease)

        def environment_factory(reference, release):
            return captured.environment_factory(reference, release, parent_lease=target._process_lease)

        self.captured = replace(captured, skills_factory=skills_factory,
            environment_factory=environment_factory if captured.environment_factory is not None else None)
        if not self.collaboration_enabled:
            # A parent lifetime is not a collaboration grant. In particular,
            # agents.enabled=false must keep the original single-agent capsule.
            return
        self.proof = dict(schema_version=1, contract='root_owner_v1', state='ready',
            owner_scope=scope, conversation_id=self.cid, owner_instance_id=target.owner_instance_id,
            generation=target.generation, lease_id=target.lease_id,
            configuration_fingerprint=target.reference.fingerprint,
            configuration_descriptor_sha256=target.reference.descriptor_sha256,
            accepted_cwd=target.accepted_cwd, root_thread_id=self.root_id, capabilities=list(CAPABILITIES))

        @contextmanager
        def admit_owner():
            with target.lease():
                target.roles.revalidate()
                yield _coordinator_grant(self.proof, target.roles.snapshot, dict(target.roles.payloads),
                                         validate=self.validate)

        def factory(reference, release, *, skills_ack=None, environment_ack=None):
            return prepare(target.service, target.owner, reference=reference,
                candidate_sha256=release['sha256'], accepted_cwd=target.accepted_cwd, admit_owner=admit_owner,
                skills_descriptor_sha256=(skills_ack or {}).get('descriptorSha256'),
                environment_descriptor_sha256=(environment_ack or {}).get('descriptorSha256'),
                owner_lease=target._process_lease)
        self.captured = replace(self.captured, collaboration_factory=factory)

    def validate(self):
        if self.stop.is_set() or self.row['state'] in {'unknown', 'closed', 'cleanup_failed'}:
            raise WorkspaceConflict('原协作连接尚未核实或已关闭，不能再次派发。')
        self.target.validate()

    def _save(self, state=None, **changes):
        with self.lock:
            state = state or self.row['state']
            if (state == 'idle' and (self.parent is not None or self.root_status not in _TERMINAL
                    or not self.complete or self.pending or self.workers
                    or any(node['status'] not in _TERMINAL or node.get('runtime_status') == 'active'
                           or any(tool['status'] in {'running', 'unknown'} for tool in node['tools'].values())
                           for node in self.children.values()))):
                state = 'running'
            data = {**self.row['data'], 'root_thread_id': self.root_id, 'root_turn_id': self.root_turn,
                    'root_status': self.root_status, 'observation_complete': self.complete,
                    'children': deepcopy(self.children), **changes}
            self.row = self.registry.journal.save(self.row, state, data)
            if self.row['state'] != 'closed':
                accepts_followup = (self.parent is None and self.root_status in _TERMINAL and self.complete
                    and self.row['state'] in {'running', 'idle'} and not self.stop.is_set())
                self.target.session_idle(self.row['state'] == 'idle', accepts_followup=accepts_followup)

    def attach(self, settings, task, metadata, definitions):
        with self.lifecycle:
            self.validate()
            if self.parent is not None:
                raise WorkspaceConflict('父任务已有正在运行的观察者。')
            if self.runtime is not None and (self.root_status not in _TERMINAL
                    or not self.collaboration_enabled and not self.reconcile()):
                raise WorkspaceConflict('原生父回合尚未确认空闲，未提交新回合。')
            if not _same_hook_mcp_authority(settings.captured_configuration.hook_mcp_authority,
                    self.captured.hook_mcp_authority):
                raise WorkspaceConflict('父聊天已受理的 Hook 来源已改变。')
            self.target.validate_attachment(task, metadata)
            if metadata['instructions'] != self._instructions:
                raise WorkspaceConflict('协作子任务仍使用原开发指令，请结束协作后再变更。')
            self.target.definitions(definitions)
            self._parent_task_id = task['id']
            if self.runtime is None:
                self.runtime = LocalAgentRuntime(settings)
                self.target.bind_runtime(self.runtime)
                if self.collaboration_enabled:
                    self.broker = self.target.open_broker(cancel_event=self.cancel,
                        request_approval=self._host_approval)
                    if not tools_equal(self.broker.definitions(), definitions):
                        raise WorkspaceConflict('子任务工具与父任务实际清单不一致。')
            else:
                for name in ('code_home', 'cwd', 'model', 'reasoning_effort', 'access_mode', 'base_url', 'api_key'):
                    if getattr(settings, name) != getattr(self.runtime.settings, name):
                        raise WorkspaceConflict('活跃子任务持有原执行配置，请先结束协作再更换。')
            view = ParentView(self, settings, task['id'])
            self._save('running')
            self.parent = view
            return view

    def start(self):
        with self.lifecycle:
            self.validate()
            if self._started is not None:
                return deepcopy(self._started)
            if self._starting:
                raise WorkspaceConflict('原协作启动结果未知，不能重试启动。')
            self._starting = True
            self._save('starting')
            try:
                self._started = self.runtime.start()
                self._save('running')
                self.pump = threading.Thread(target=self._pump, daemon=True, name='890-collaboration-pump')
                self.pump.start()
                return deepcopy(self._started)
            except BaseException:
                self._save('unknown', message='协作启动结果尚未核实，未重复启动。')
                raise

    def bind_root(self, result):
        thread = result.get('thread') if isinstance(result, dict) else None
        if not isinstance(thread, dict):
            raise WorkspaceConflict('父线程回执未能确认。')
        root = identity(thread.get('id'))
        with self.dispatch:
            if self.root_id not in (None, root) or thread.get('parentThreadId') is not None:
                raise WorkspaceConflict('协作来源不是已绑定的父线程。')
            state = (dynamic_tool_state.read_state(result, thread_id=root)
                if self.runtime.settings.captured_configuration.dynamic_tools_resume else None)
            self.root_id = root
            self._save()
            self._bound_root, self._root_tools_state = root, state
            early, self._early = self._early, []
            for event in early:
                self._event(event)
        return result

    def _read(self, thread_id):
        return self.runtime._rpc().request('thread/read',
            {'threadId': thread_id, 'includeTurns': True}, timeout=10)['thread']

    def _verify(self, thread_id, *, chain=()):
        thread_id = identity(thread_id)
        if thread_id == self.root_id:
            return None
        if thread_id in chain or len(chain) >= 32 or len(self.children) >= 512 and thread_id not in self.children:
            raise WorkspaceConflict('协作父子关系无法确认。')
        thread = self._read(thread_id)
        parent = identity(thread.get('parentThreadId'))
        spawned = (thread.get('source', {}).get('subAgent') or {}).get('thread_spawn') or {}
        if thread.get('id') != thread_id or spawned.get('parent_thread_id') != parent:
            raise WorkspaceConflict('协作线程缺少一致的原生父级来源。')
        if parent != self.root_id:
            self._verify(parent, chain=(*chain, thread_id))
        old = self.children.get(thread_id)
        if old and old['parent_id'] != parent:
            raise WorkspaceConflict('协作线程的父级已改变。')
        if thread.get('canAcceptDirectInput') not in (None, False):
            raise WorkspaceConflict('此线程不符合受管协作子任务的输入边界。')
        turns = thread.get('turns') or []
        last = turns[-1] if turns else {}
        node = {**(old or dict(text='', items=[], tools={})), 'id': thread_id, 'parent_id': parent,
            'turn_id': last.get('id'), 'status': last.get('status') or (thread.get('status') or {}).get('type') or 'unknown',
            'runtime_status': (thread.get('status') or {}).get('type'),
            'can_accept_direct_input': thread.get('canAcceptDirectInput'),
            'root_turn_id': (old or {}).get('root_turn_id'),
            'name': thread.get('name') or thread.get('agentNickname') or spawned.get('agent_nickname'),
            'role': thread.get('agentRole'), 'updated_at': thread.get('updatedAt'),
            'created_at': thread.get('createdAt'), 'model': thread.get('model'),
            'reasoning_effort': thread.get('reasoningEffort'), 'objective': thread.get('preview'),
            'agent_path': spawned.get('agent_path') or (old or {}).get('agent_path'),
            'status_summary': None}
        # Persisted cold summaries never confer a live writer.
        with self.lock:
            self.children[thread_id] = node
        return node

    def _observe_spawn(self, parent_id, turn_id, item):
        node = self._verify(item['agentThreadId'])
        if node['parent_id'] != parent_id:
            raise WorkspaceConflict('子任务启动事件与真实父级来源不一致。')
        root_turn = turn_id if parent_id == self.root_id else self.children[parent_id].get('root_turn_id')
        if node.get('root_turn_id') not in (None, root_turn) and root_turn is not None:
            raise WorkspaceConflict('子任务启动事件的父回合归属发生变化。')
        if root_turn is not None:
            node['root_turn_id'] = root_turn
        if isinstance(item.get('agentPath'), str):
            node['agent_path'] = item['agentPath']
        self.complete = False

    def reconcile(self):
        if self.root_id is None:
            return False
        if not self.collaboration_enabled:
            # No child capability was admitted. The event pump owns root events;
            # completed async Hook results remain in the native session mailbox.
            result = self.runtime._rpc().request('thread/read',
                {'threadId': self.root_id, 'includeTurns': False}, timeout=10)
            thread = result.get('thread') or {}
            if thread.get('id') != self.root_id or thread.get('parentThreadId') is not None or self.children:
                raise WorkspaceConflict('保留会话的原生父线程身份不一致。')
            self.complete = (thread.get('status') or {}).get('type') == 'idle'
            self._save()
            return self.complete
        with self._scan_lock:
            self.complete = False
            cursor, cursors = None, set()
            for _ in range(16):
                params = dict(ancestorThreadId=self.root_id, limit=64,
                    sourceKinds=['subAgent', 'subAgentReview', 'subAgentCompact',
                                 'subAgentThreadSpawn', 'subAgentOther'])
                if cursor is not None:
                    params['cursor'] = cursor
                result = self.runtime._rpc().request('thread/list', params, timeout=10)
                if not isinstance(result.get('data'), list):
                    raise WorkspaceConflict('协作列表回执未能确认。')
                for thread in result['data']:
                    self._verify(thread.get('id'))
                cursor = result.get('nextCursor')
                if cursor is None:
                    # Retained children absent from a page are not silently dropped.
                    for child in list(self.children):
                        self._verify(child)
                    self.complete = True
                    self._save()
                    return True
                if not isinstance(cursor, str) or cursor in cursors:
                    break
                cursors.add(cursor)
            self._save(message='协作发现尚未完成，保留已观察到的子任务。')
            return False

    def _pump(self):
        try:
            while not self.stop.is_set():
                try:
                    event = self.runtime.next_event(timeout=.2)
                except TransportTimeoutError:
                    continue
                with self.dispatch:
                    self._event(event)
        except Exception:
            if not self.stop.is_set():
                with self.dispatch:
                    self._save('unknown', message='协作连接结果未知，未自动继续或重发。')
                with self.lock:
                    if self.parent:
                        self.parent.events.put(TransportError('协作连接中断，原子任务状态仍待核实。'))

    def _event(self, event):
        params, method = event.get('params') or {}, event.get('method', '')
        thread_id = params.get('threadId') or (params.get('thread') or {}).get('id')
        if self.root_id is None:
            if len(self._early) >= 1024:
                raise WorkspaceConflict('父线程身份尚未确认，事件暂存已达上限。')
            self._early.append(event)
            return
        if thread_id is not None and thread_id != self.root_id:
            if not self.collaboration_enabled:
                raise WorkspaceConflict('普通会话收到未受理的子线程事件。')
            if thread_id not in self.children:
                self._verify(thread_id)
            self._child_event(thread_id, event)
        else:
            if method == 'turn/started':
                self.root_turn = (params.get('turn') or {}).get('id') or params.get('turnId')
                self.root_status = 'inProgress'
            elif method == 'turn/completed':
                turn = params.get('turn') or {}
                if self.root_turn in (None, turn.get('id')):
                    self.root_turn, self.root_status = turn.get('id'), turn.get('status', 'unknown')
            with self.lock:
                if self.parent:
                    self.parent.events.put(event)
            item = params.get('item') or {}
            if (not self.collaboration_enabled
                    and (item.get('type') == 'subAgentActivity' or item.get('type') == 'collabAgentToolCall')):
                raise WorkspaceConflict('普通会话收到未受理的协作能力事件。')
            if (item.get('type') == 'subAgentActivity' and item.get('kind') == 'started'
                    and item.get('agentThreadId')):
                self._observe_spawn(self.root_id, params.get('turnId'), item)
            elif item.get('type') == 'collabAgentToolCall' and item.get('tool') == 'spawnAgent':
                self.complete = False
            if method == 'turn/completed':
                self.reconcile()
            elif method in ('turn/started', 'thread/status/changed', 'item/started', 'item/completed'):
                self._save()
        if method == 'serverRequest/resolved':
            request_id = params.get('requestId')
            with self.lock:
                for key, request in list(self.pending.items()):
                    if request.get('native_id') == request_id:
                        del self.pending[key]
                self._save(requests=self._public_requests())
        if method in {'turn/completed', 'thread/status/changed'} and self.parent is None:
            # Cleanup runs outside the pump to avoid joining itself while a new
            # observer is attaching. The lifecycle lock serializes that handoff.
            threading.Thread(target=self._retire_idle, daemon=True, name='890-collaboration-retire').start()

    def _public_requests(self):
        return [{key: value for key, value in request.items() if key not in {'native_id', 'event', 'decision'}}
                for request in self.pending.values()]

    def _child_event(self, child_id, event):
        params, method = event.get('params') or {}, event['method']
        node = self.children[child_id]
        turn_id = params.get('turnId') or (params.get('turn') or {}).get('id')
        if method == 'turn/started':
            node.update(turn_id=turn_id, status='inProgress')
        if turn_id is not None and node['turn_id'] not in (None, turn_id):
            self._verify(child_id)
            node = self.children[child_id]
            if node['turn_id'] != turn_id:
                if event.get('id') is not None:
                    self.runtime.reject_request(event['id'])
                return
        if method == 'turn/completed':
            node.update(turn_id=turn_id, status=(params.get('turn') or {}).get('status', 'unknown'))
            for key, request in list(self.pending.items()):
                if request['thread_id'] == child_id and request['turn_id'] == turn_id:
                    if request.get('host'):
                        request['decision'] = 'decline'
                        request['event'].set()
                    self.pending.pop(key)
        elif method == 'thread/status/changed':
            node['runtime_status'] = (params.get('status') or {}).get('type')
        elif method == 'item/agentMessage/delta':
            node['text'] = (node['text'] + redact_diagnostic(params.get('delta', '')))[-262144:]
        elif method in {'item/started', 'item/completed'}:
            item = redact_diagnostic(deepcopy(params.get('item') or {}))
            # Persist visible output only. Never expose model reasoning items.
            if item.get('type') in {'agentMessage', 'plan', 'commandExecution', 'fileChange', 'mcpToolCall',
                                   'webSearch', 'subAgentActivity', 'collabAgentToolCall'}:
                node['items'] = [old for old in node['items'] if old.get('id') != item.get('id')]
                node['items'].append(item)
                node['items'] = node['items'][-256:]
            if item.get('type') == 'subAgentActivity' and item.get('kind') == 'started':
                self._observe_spawn(child_id, turn_id, item)
        elif method == 'item/tool/call':
            self._tool(child_id, turn_id, event)
        elif method in _APPROVALS or method == 'item/tool/requestUserInput':
            if method in _APPROVALS and not approval_allowed(self.target.operation_authority):
                self.runtime.answer_approval(event['id'], 'decline')
            else:
                key = uuid4().hex
                self.pending[key] = dict(id=key, thread_id=child_id, turn_id=turn_id,
                    native_id=event['id'], kind='question' if method.endswith('requestUserInput') else 'approval',
                    questions=deepcopy(params.get('questions', [])), status='pending',
                    payload=redact_diagnostic({k: params[k] for k in ('reason', 'command', 'cwd', 'permissions') if k in params}))
        elif event.get('id') is not None:
            self.runtime.reject_request(event['id'])
        self._save(requests=self._public_requests())

    def _tool(self, child_id, turn_id, event):
        params = event['params']
        arguments = params.get('arguments')
        if isinstance(arguments, str):
            arguments = json.loads(arguments)
        name = params.get('tool')
        if not isinstance(name, str) or not isinstance(arguments, dict):
            self.runtime.reject_request(event['id'])
            return
        key = child_id + ':' + str(turn_id) + ':' + str(params.get('callId', event['id']))
        arguments_digest = hashlib.sha256(json.dumps(arguments, sort_keys=True,
            ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
        uncertain = any(tool['name'] == name and tool.get('arguments_digest') == arguments_digest
                        and tool['status'] in {'running', 'unknown'}
                        for node in self.children.values() for tool in node['tools'].values())
        fresh, old = self.registry.journal.submit(self.cid, key,
            dict(kind='tool', child=child_id, turn=turn_id, name=name, arguments=arguments))
        if not fresh:
            result = old.get('result') or {'success': False, 'message': '原工具调用结果未知，未重复执行。'}
            self._tool_result(event['id'], result)
            return
        if uncertain:
            result = {'success': False, 'message': '相同工具操作结果尚未核实，未重复执行。'}
            self.registry.journal.settle(self.cid, key, result)
            self._tool_result(event['id'], result)
            return
        node = self.children[child_id]
        node['tools'][key] = dict(name=name, status='running', arguments_digest=arguments_digest)
        def call():
            self._tool_context.binding = child_id, turn_id
            try:
                self.target.validate()
                result = self.broker.call(name, arguments)
                if not isinstance(result, dict):
                    result = {'result': result}
                self.registry.journal.settle(self.cid, key, result)
                status = 'unknown' if (result.get('error') or {}).get('outcome_unknown') else (
                    'failed' if result.get('success') is False else 'completed')
                with self.lock:
                    node['tools'][key] = dict(name=name, status=status, arguments_digest=arguments_digest,
                                             result=redact_diagnostic(result))
                self._tool_result(event['id'], result)
            except Exception:
                with self.lock:
                    node['tools'][key] = dict(name=name, status='unknown', arguments_digest=arguments_digest)
            finally:
                with self.lock:
                    self.workers.discard(threading.current_thread())
                    self._save()
        worker = threading.Thread(target=call, daemon=True, name='890-collaboration-tool')
        self.workers.add(worker)
        worker.start()

    def _tool_result(self, request_id, result):
        content = result.get('contentItems') or [dict(type='inputText', text=item['text'])
            for item in result.get('content', []) if item.get('type') == 'text' and isinstance(item.get('text'), str)]
        content = content or [dict(type='inputText', text=json.dumps(result, ensure_ascii=False))]
        self.runtime.complete_tool_call(request_id, content, success=result.get('success', True) is not False)

    def _host_approval(self, kind, payload):
        binding = getattr(self._tool_context, 'binding', None)
        if binding is None:
            # Initial catalog discovery belongs to the actual still-running
            # parent task. It never borrows a completed parent's approval state.
            manager = self.target.service.manager(self.target.owner)
            with manager._lock:
                run = manager._active.get(self._parent_task_id)
                if run is None or run.finished:
                    return False
            return manager._host_approval(run, kind, payload)
        child_id, turn_id = binding
        key, answered = uuid4().hex, threading.Event()
        with self.lock:
            self.pending[key] = dict(id=key, thread_id=child_id, turn_id=turn_id,
                kind='approval', host=True, status='pending', payload=redact_diagnostic(deepcopy(payload)),
                event=answered, decision=None)
            self._save(requests=self._public_requests())
        try:
            while not answered.wait(.2):
                with self.lock:
                    if (self.cancel.is_set() or key not in self.pending
                            or self.children[child_id]['turn_id'] != turn_id
                            or self.children[child_id]['status'] in _TERMINAL):
                        return False
                self.target.validate()
            with self.lock:
                return self.pending.get(key, {}).get('decision') == 'accept'
        finally:
            with self.lock:
                self.pending.pop(key, None)
                self._save(requests=self._public_requests())

    def answer(self, operation_id, request_id, turn_id, *, decision=None, answers=None):
        with self.lock:
            request = self.pending.get(request_id)
            if request is None or request['turn_id'] != turn_id or request['status'] != 'pending':
                raise WorkspaceConflict('子任务问题或审批已变化。')
            self.validate()
            if request['kind'] == 'approval':
                if decision not in {'accept', 'decline'} or answers is not None:
                    raise ValueError('审批选择无效。')
            elif decision is not None or not isinstance(answers, dict):
                raise ValueError('子任务回答无效。')
            fresh, old = self.registry.journal.submit(self.cid, operation_id,
                dict(kind='answer', request_id=request_id, turn_id=turn_id, decision=decision, answers=answers))
            if not fresh:
                return old
            request['status'] = 'submitted'
            self._save(requests=self._public_requests())
        if request.get('host'):
            request['decision'] = decision
            request['event'].set()
        elif request['kind'] == 'approval':
            self.runtime.answer_approval(request['native_id'], decision)
        else:
            self.runtime.answer_question(request['native_id'], answers)
        return self.registry.journal.settle(self.cid, operation_id, {'accepted': True})

    def interrupt(self, operation_id, *, child_id=None, expected_turn_id):
        self.validate()
        fresh, old = self.registry.journal.submit(self.cid, operation_id,
            dict(kind='interrupt', child_id=child_id, expected_turn_id=expected_turn_id))
        if not fresh:
            return old
        results = {}
        if child_id is not None:
            if child_id not in self.children:
                raise WorkspaceConflict('子任务不属于此协作会话。')
            node = self._verify(child_id)
            if node['turn_id'] != expected_turn_id or node['status'] != 'inProgress':
                raise WorkspaceConflict('子任务当前回合已变化，未停止其他回合。')
            self.runtime.interrupt(child_id, expected_turn_id)
            results[child_id] = 'accepted'
        else:
            # A stale parent control must not cascade to a new child turn.
            if expected_turn_id is not None:
                root = self._read(self.root_id)
                active = next((turn for turn in reversed(root.get('turns') or [])
                               if turn.get('status') == 'inProgress'), None)
                if not active or active['id'] != expected_turn_id:
                    raise WorkspaceConflict('父任务当前回合已变化，未执行停止级联。')
                self.runtime.interrupt(self.root_id, expected_turn_id)
                results[self.root_id] = 'accepted'
            self.reconcile()
            for identity_, node in list(self.children.items()):
                if node['status'] == 'inProgress' and node['turn_id']:
                    try:
                        self.runtime.interrupt(identity_, node['turn_id'])
                        results[identity_] = 'accepted'
                    except Exception:
                        results[identity_] = 'unknown'
        # Accepted RPC is recorded separately; only real turn events change status.
        return self.registry.journal.settle(self.cid, operation_id, {'outcomes': results})

    def detach(self, view, *, cancelled=False):
        with self.lifecycle:
            if self.parent is not view:
                if self._detached_view is view:
                    if self.parent is not None:
                        raise WorkspaceConflict('原观察者不能关闭后来的父回合。')
                    self.close(force=self._detach_force or cancelled)
                    self._detached_view = None
                return
            self.parent = None
            self._detached_view = view
            self._detach_force = cancelled or self.row['state'] in {'unknown', 'cleanup_failed'} or self.root_status not in _TERMINAL
            try:
                if self._started is None and not self._starting:
                    self.close()
                elif self._detach_force:
                    self.close(force=True)
                else:
                    self.reconcile()
                    self._retire_idle()
            except Exception:
                if self.row['state'] != 'cleanup_failed':
                    self._save('cleanup_failed', message='父观察者退场尚未完成，保留原观察者以重试清理。')
                raise
            self._detached_view = None

    def abandon_unattached(self):
        with self.lifecycle:
            if self.parent is None and self._started is None and not self._starting:
                self.close()

    def _native_quiescent(self):
        # Called only under lifecycle, after the original complete reconciliation.
        # A terminal turn/status does not prove its trigger-turn mailbox is empty.
        session = self.runtime._rpc()
        if not self.collaboration_enabled:
            if getattr(session, 'returncode', None) is not None:
                raise WorkspaceConflict('保留会话的原生进程已退出。')
            return self.reconcile()
        ack = (getattr(session, 'initialize_result', None) or {}).get('workbenchCollaboration')
        scope = {'ownerInstanceId': self.target.owner_instance_id,
                 'generation': self.target.generation, 'leaseId': self.target.lease_id}
        if (type(ack) is not dict or set(ack) != {'version', 'enabled', 'capabilityId',
                'descriptorSha256', *scope} or type(ack.get('version')) is not int
                or ack['version'] != 1 or ack.get('enabled') is not True
                or type(ack.get('generation')) is not int
                or any(ack.get(key) != value for key, value in scope.items())
                or not all(isinstance(ack.get(key), str) and ack[key]
                           for key in ('capabilityId', 'descriptorSha256'))
                or getattr(session, 'returncode', None) is not None):
            raise WorkspaceConflict('协作队列的原生连接身份尚未确认。')
        result = session.request('thread/read', {'threadId': self.root_id, 'includeTurns': False}, timeout=10)
        thread = result.get('thread') if isinstance(result, dict) else None
        state = result.get('workbenchCollaborationQuiescence') if isinstance(result, dict) else None
        expected = {key: ack[key] for key in ('version', 'capabilityId', 'descriptorSha256', *scope)}
        expected['rootThreadId'] = self.root_id
        if (type(thread) is not dict or thread.get('id') != self.root_id
                or thread.get('parentThreadId') is not None or type(state) is not dict
                or set(state) != {*expected, 'quiescent'}
                or type(state.get('version')) is not int or type(state.get('generation')) is not int
                or any(state.get(key) != value for key, value in expected.items())
                or type(state.get('quiescent')) is not bool):
            raise WorkspaceConflict('协作队列状态尚未核实，继续保留原执行资源。')
        return state['quiescent']

    def _confirmed_native_quiescence(self):
        try:
            return self._native_quiescent()
        except Exception:
            self.complete = False
            self._save('unknown', message='协作队列状态尚未核实，保留原执行资源，未自动继续或重发。')
            return False

    def _hook_mcp_key(self, reservation):
        return hashlib.sha256(json.dumps([self.target.owner_instance_id, self.target.generation,
            reservation['operation_id'], reservation['event_run_id'], reservation['handler_key']],
            separators=(',', ':')).encode()).hexdigest()

    def _reserve_parent_hook_mcp(self, view, reservation, reserve, request_id=None):
        key = self._hook_mcp_key(reservation)
        with self.lock:
            view._check_hook_mcp(reservation['thread_id'], reservation['operation_id'])
            if reservation['owner_scope'] != self._hook_owner_scope:
                raise WorkspaceConflict('MCP Hook 用户归属与父会话不一致。')
            records = deepcopy(self.row['data'].get('hook_mcp', {}))
            if key in records:
                raise WorkspaceConflict('原 MCP Hook 操作已登记，未重复提交。')
            for prior_key, value in records.items():
                if not all(value[field] == reservation[field] for field in ('server', 'tool', 'input_sha256')):
                    continue
                active = self._hook_mcp_inflight.get(prior_key)
                live = (value['state'] == 'submitted' and active is not None and len(active) == 3 and active[0] is view
                        and active[1] in self.workers and value['operation_id'] == reservation['operation_id']
                        and self.runtime.hook_mcp_claim_live(active[2], thread_id=value['thread_id'],
                            operation_id=value['operation_id'], observer=view._hook_observer,
                            event_run_id=value['event_run_id'], handler_key=value['handler_key']))
                if not live:
                    raise WorkspaceConflict('原 MCP Hook 结果尚未核实，未重复提交。')
            records[key] = {**reservation, 'state': 'submitted', 'conversation_id': self.cid,
                'parent_task_id': view.task_id, 'owner_instance_id': self.target.owner_instance_id,
                'generation': self.target.generation, 'lease_id': self.target.lease_id}
            self._save(hook_mcp=records)
            self._hook_mcp_inflight[key] = (view, threading.current_thread(), request_id)
        try:
            reserve(reservation)
        except Exception:
            # Neither journal returning successfully means transport was never entered.
            self._finish_parent_hook_mcp(view, {**reservation, 'known_unsent': True}, 'failed', lambda *_: None)
            raise

    def _finish_parent_hook_mcp(self, view, reservation, state, finish):
        key = self._hook_mcp_key(reservation)
        if state not in {'completed', 'failed', 'unknown'}:
            raise ValueError('Invalid MCP Hook result state')
        try:
            with self.lock:
                records = deepcopy(self.row['data'].get('hook_mcp', {}))
                if key not in records:
                    raise WorkspaceConflict('原 MCP Hook 登记缺失，不能替换结果。')
                if state == 'completed' and (view._hook_retired or view.closed or self.parent is not view):
                    state = 'unknown'
                settled = state == 'completed' or state == 'failed' and reservation.get('known_unsent') is True
                if not settled:
                    state = 'unknown'
                    records[key]['state'] = state
                    self._save(hook_mcp=records)
            # Keep the owner fence until the task's terminal outcome is durable.
            # Never hold the owner lock while acquiring the manager ledger lock.
            finish(reservation, state)
            if settled:
                with self.lock:
                    records = deepcopy(self.row['data'].get('hook_mcp', {}))
                    records.pop(key)
                    self._save(hook_mcp=records)
        finally:
            with self.lock:
                self._hook_mcp_inflight.pop(key, None)

    def _retire_idle(self):
        with self.lifecycle:
            if self.stop.is_set() or self.row['state'] in {'unknown', 'cleanup_failed'}:
                return False
            if (self.parent is None and self.root_status in _TERMINAL and self.complete
                    and not self.pending and not self.workers
                    and all(node['status'] in _TERMINAL and node.get('runtime_status') != 'active'
                            and not any(tool['status'] in {'running', 'unknown'} for tool in node['tools'].values())
                            for node in self.children.values())):
                # A previous complete listing is not proof that no new child
                # was discovered since the parent detached.
                self.reconcile()
                if (self.parent is None and self.complete and not self.pending and not self.workers
                        and all(node['status'] in _TERMINAL and node.get('runtime_status') != 'active'
                                and not any(tool['status'] in {'running', 'unknown'}
                                            for tool in node['tools'].values())
                                for node in self.children.values())
                        and self._confirmed_native_quiescence()):
                    self._save('idle')
                    return True
            return False

    def close(self, *, force=False):
        with self.lifecycle:
            if self.row['state'] == 'closed':
                return
            self.stop.set()
            self.cancel.set()
            if force and self.runtime is not None:
                self.runtime._startup_cancel.set()
            try:
                self.target.close_runtime()
                if self.pump and self.pump is not threading.current_thread():
                    self.pump.join(timeout=2)
                    if self.pump.is_alive():
                        raise WorkspaceConflict('协作事件线程尚未退出。')
                if self.workers:
                    raise WorkspaceConflict('协作工具仍在退出，继续保留资源。')
                if self.broker:
                    self.broker.close()
                self.target.close()
            except Exception:
                self._save('cleanup_failed', message='协作资源尚未完全关闭，继续保留占用。')
                raise
            for node in self.children.values():
                if node['status'] not in _TERMINAL:
                    node['status'] = 'unknown'
            self._save('closed')


class ParentView:
    def __init__(self, owner, settings, task_id):
        self.owner, self.settings, self.task_id = owner, settings, task_id
        self.events, self.closed = queue.Queue(), False
        self._thread_ready = False
        self._hook_observer, self._hook_operation = object(), None
        self._hook_retired, self._hook_cancel = False, threading.Event()

    def __getattr__(self, name):
        return getattr(self.owner.runtime, name)

    def _check_hook_mcp(self, thread_id, operation_id):
        if (self.closed or self._hook_retired or self.owner.parent is not self or not self._thread_ready
                or thread_id != self.owner.root_id or operation_id != self._hook_operation):
            raise WorkspaceConflict('父 MCP Hook 观察者已退场或执行归属不一致。')

    def _validate_hook_mcp(self, thread_id, operation_id):
        self.owner.validate()
        with self.owner.lock:
            self._check_hook_mcp(thread_id, operation_id)

    def bind_hook_mcp(self, broker, *, thread_id, operation_id):
        if not isinstance(operation_id, str) or not operation_id:
            raise WorkspaceConflict('父 MCP Hook 缺少实际执行标识。')
        with self.owner.lock:
            if self._hook_operation is not None:
                raise WorkspaceConflict('此父 MCP Hook 观察者已经绑定，不能重复授权。')
            self._hook_operation = operation_id
            self._check_hook_mcp(thread_id, operation_id)
        captured = self.settings.captured_configuration
        if not _same_hook_mcp_authority(captured.hook_mcp_authority, self.owner.captured.hook_mcp_authority):
            raise WorkspaceConflict('父 MCP Hook 当前来源与保留会话不一致。')
        return self.owner.runtime.bind_hook_mcp(broker, thread_id=thread_id, operation_id=operation_id,
            observer=self._hook_observer, captured=captured,
            validate=lambda: self._validate_hook_mcp(thread_id, operation_id))

    def execute_hook_mcp(self, request_id, *, thread_id, operation_id, turn_id, cancel_event, validate, reserve, finish):
        from .hook_mcp import HookCancellation
        self._validate_hook_mcp(thread_id, operation_id)
        worker = threading.current_thread()
        with self.owner.lock:
            self._check_hook_mcp(thread_id, operation_id)
            self.owner.workers.add(worker)
        def validate_parent():
            validate()
            self._validate_hook_mcp(thread_id, operation_id)
        try:
            return self.owner.runtime.execute_hook_mcp(request_id, thread_id=thread_id, operation_id=operation_id,
                turn_id=turn_id, observer=self._hook_observer,
                cancel_event=HookCancellation(cancel_event, self._hook_cancel), validate=validate_parent,
                reserve=lambda row: self.owner._reserve_parent_hook_mcp(self, row, reserve, request_id),
                finish=lambda row, state: self.owner._finish_parent_hook_mcp(self, row, state, finish))
        finally:
            with self.owner.lock:
                self.owner.workers.discard(worker)
                for key, active in tuple(self.owner._hook_mcp_inflight.items()):
                    if active[:2] == (self, worker):
                        self.owner._hook_mcp_inflight.pop(key, None)
            if self._hook_retired:
                self.owner._retire_idle()

    def complete_hook_mcp(self, request_id, result=None):
        # Manager calls this under its own lock. Do not acquire owner locks here:
        # close/replacement revokes the runtime binding before changing the parent.
        if self.closed or self._hook_retired or self.owner.parent is not self or self._hook_operation is None:
            return False
        return self.owner.runtime.complete_hook_mcp(request_id, result, thread_id=self.owner.root_id,
            operation_id=self._hook_operation, observer=self._hook_observer)

    def start(self):
        return self.owner.start()

    def start_thread(self, **kwargs):
        with self.owner.dispatch:
            self.owner.validate()
            if self.closed or self.owner.root_id is not None:
                raise WorkspaceConflict('原父线程已经存在或观察者已关闭，未创建另一线程。')
            result = self.owner.bind_root(self.owner.runtime.start_thread(**kwargs))
            self._thread_ready = True
            return result

    def resume_thread(self, thread_id, **kwargs):
        with self.owner.dispatch:
            self._thread_ready = False
            self.owner.validate()
            if self.closed or self.owner.root_id not in (None, thread_id):
                raise WorkspaceConflict('父线程与保留的协作来源不一致。')
            prior = None
            if (self.owner._bound_root == thread_id
                    and self.owner.runtime.settings.captured_configuration.dynamic_tools_resume):
                prior = dynamic_tool_state.read_state({'thread': {'id': thread_id},
                    'dynamicToolsState': self.owner._root_tools_state}, thread_id=thread_id)
                tools = kwargs.get('dynamic_tools', dynamic_tool_state.UNSET)
                expected = kwargs.get('expected_tools_state', dynamic_tool_state.UNSET)
                if ((tools is dynamic_tool_state.UNSET) != (expected is dynamic_tool_state.UNSET)):
                    raise ValueError('工具清单更新必须携带此前已确认的清单版本。')
                if tools is not dynamic_tool_state.UNSET:
                    expected = dynamic_tool_state.normalize_expected_state(expected)
                    if (not tools_equal(tools, prior['tools'])
                            or expected != {key: prior[key] for key in ('revision', 'digest')}):
                        raise dynamic_tool_state.ToolsStateError()
                    # A retained root is already loaded. Native CAS overrides
                    # are cold-resume only; verify its unchanged receipt instead.
                    del kwargs['dynamic_tools'], kwargs['expected_tools_state']
            result = self.owner.runtime.resume_thread(thread_id, **kwargs)
            if prior is not None:
                actual = dynamic_tool_state.read_state(result, thread_id=thread_id,
                    expected_tools=prior['tools'])
                if any(actual[key] != prior[key] for key in ('revision', 'digest')):
                    raise dynamic_tool_state.ToolsStateError()
            result = self.owner.bind_root(result)
            self._thread_ready = True
            return result

    def start_turn(self, thread_id, *args, **kwargs):
        with self.owner.dispatch:
            self.owner.validate()
            if self.closed or not self._thread_ready or thread_id != self.owner.root_id:
                raise WorkspaceConflict('此观察者不能向子任务直接发送输入。')
            result = self.owner.runtime.start_turn(thread_id, *args, **kwargs)
            with self.owner.lock:
                turn_id = result['turn']['id']
                if self.owner.root_turn != turn_id or self.owner.root_status not in _TERMINAL:
                    self.owner.root_turn = turn_id
                    self.owner.root_status = result['turn'].get('status', 'inProgress')
                self.owner._save()
            return result

    def next_event(self, timeout=None):
        try:
            value = self.events.get(timeout=timeout)
        except queue.Empty:
            raise TransportTimeoutError('No parent event is ready.') from None
        if isinstance(value, BaseException):
            raise value
        return value

    def interrupt(self, thread_id, turn_id):
        if thread_id != self.owner.root_id:
            raise WorkspaceConflict('父观察者不能替代任意子任务控制。')
        return self.owner.interrupt(uuid4().hex, expected_turn_id=turn_id)

    def close(self, *, cancelled=False):
        if not self.closed:
            self._hook_retired = True
            self._hook_cancel.set()
            if self._hook_operation is not None:
                self.owner.runtime.retire_hook_mcp(thread_id=self.owner.root_id,
                    operation_id=self._hook_operation, observer=self._hook_observer)
            self.owner.detach(self, cancelled=cancelled)
            self.closed = True
