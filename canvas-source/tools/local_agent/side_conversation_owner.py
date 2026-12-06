"""One retained ephemeral assistant, with durable effect reservations.

Trusted integration supplies a durable journal, live lifecycle/resource admission,
and the normal broker. This module does not expose HTTP, grant workspace access,
or invent a running coordinator. Product wiring remains a separate gate.
"""
from contextlib import contextmanager, nullcontext
from copy import deepcopy
import threading

from .side_conversation_capsule import SideConversationError, _owner_grant, validate_proof, _key, native_id
from .side_conversation_policy import ATTACHED_SIDE_PURPOSES, USER_SIDE_PURPOSES, environment_prompt

_TOKEN = object()
_REQUESTS = {'item/tool/call', 'item/tool/requestUserInput',
             'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
             'item/permissions/requestApproval'}


class SideConversationOwner:
    def __init__(self, token, *, proof, reference, owner_scope, accepted_cwd, config_path,
                 runtime_factory, journal, admit_lifecycle, route_request, refresh_config, pending_continuation,
                 cancelled=lambda: False, bind_hooks=None, purpose='environment_assistant'):
        if token is not _TOKEN or not all(callable(item) for item in
                (runtime_factory, journal, admit_lifecycle, route_request, pending_continuation)):
            raise SideConversationError()
        self._proof = validate_proof(proof, reference=reference,
                                    owner_scope=owner_scope, accepted_cwd=accepted_cwd, purpose=purpose)
        self._purpose = purpose
        if (purpose in USER_SIDE_PURPOSES and (config_path is not None or refresh_config is not None)
                or purpose == 'environment_assistant' and not callable(refresh_config)):
            raise SideConversationError()
        # The caller has already admitted the exact discovered/suggested config path.
        self._config_path = str(config_path) if purpose == 'environment_assistant' else None
        if self._config_path is not None:
            _key(self._config_path)
        self._runtime_factory, self._journal = runtime_factory, journal
        self._admit_lifecycle, self._route_request, self._refresh = admit_lifecycle, route_request, refresh_config
        self._pending_continuation = pending_continuation
        if bind_hooks is not None and not callable(bind_hooks):
            raise SideConversationError()
        self._bind_hooks, self._hook_bound, self._hook_observer = bind_hooks, False, object()
        self._cancelled = cancelled
        self._runtime, self._lock = None, threading.RLock()
        self._pending, self._completed, self._responded = {}, set(), set()
        self._terminal_status = {}
        self._record = dict(version=1, operation_id=proof['operation_id'], source_thread_id=proof['source_thread_id'],
            owner_instance_id=proof['owner_instance_id'], generation=proof['generation'], lease_id=proof['lease_id'],
            config_path=self._config_path, state='prepared', phase='prepared', child_id=None, turn_id=None,
            selection=None, error=None)
        self._save()

    def _save(self):
        # Must durably commit or raise. Every model/native effect is reserved before dispatch.
        self._journal(deepcopy(self._record))

    def _set(self, **changes):
        updated = {**self._record, **changes}
        self._journal(deepcopy(updated))
        self._record = updated

    def snapshot(self):
        with self._lock:
            return deepcopy(self._record)

    def _check_cancelled(self):
        if self._cancelled():
            raise InterruptedError('项目配置助手已要求关闭。')

    @contextmanager
    def admit_owner(self):
        with self._admit_lifecycle():
            def validate():
                if self._record['phase'] != 'launch_submitted' or self._runtime is None:
                    raise SideConversationError()
            validate()
            yield _owner_grant(self._proof, validate=validate)

    def start(self, *, expected_tools, initial_text=None):
        with self._lock:
            if self._record['phase'] != 'prepared':
                return self.snapshot()  # Duplicate clicks reveal retained ownership; no new effect.
            if self._purpose in USER_SIDE_PURPOSES:
                if not isinstance(initial_text, str) or not initial_text.strip():
                    raise SideConversationError()
                prompt = initial_text
            else:
                if initial_text is not None:
                    raise SideConversationError()
                prompt = environment_prompt(self._config_path)
            self._prepare(expected_tools)
            try:
                self._submit(prompt)
            except Exception:
                self._set(state='unknown', error='assistant_start_unconfirmed')
                raise
            return self.snapshot()

    def _prepare(self, expected_tools, *, restore_only=False, metadata_only=False):
        self._check_cancelled()
        self._runtime = self._runtime_factory(self.admit_owner)
        try:
            self._set(state='starting', phase='launch_submitted')
            self._check_cancelled()
            self._runtime.start()
            if self._purpose == 'attached_side_resume':
                if 'delete_plan' in self._proof['attachment']:
                    if not metadata_only or restore_only:
                        raise SideConversationError()
                    self._set(phase='delete_binding_ready', state='ready')
                    return
                if restore_only:
                    self._set(phase='archived_binding_ready', state='ready')
                    return
                self._set(phase='resume_submitted')
                self._check_cancelled()
                result = self._runtime.resume_side(expected_tools)
                child = self._proof['attachment']['child_id']
                if result['thread']['id'] != child:
                    raise SideConversationError()
                if self._bind_hooks is not None and not metadata_only:
                    self._hook_bound = bool(self._bind_hooks(self, self._runtime, child))
                self._set(phase='boundary_confirmed', state='ready', child_id=child)
                return
            self._set(phase='fork_submitted')
            self._check_cancelled()
            result = self._runtime.fork_side()
            self._set(phase='child_bound', child_id=result['thread']['id'])
            self._check_cancelled()
            self._runtime.confirm_tools(expected_tools)
            if self._bind_hooks is not None:
                self._hook_bound = bool(self._bind_hooks(self, self._runtime, self._record['child_id']))
            self._set(phase='boundary_submitted')
            self._check_cancelled()
            self._runtime.inject_boundary()
            self._set(phase='boundary_confirmed',
                state='ready' if self._purpose in USER_SIDE_PURPOSES else 'starting')
        except Exception:
            # Reservation survives lost ACK; explicit discard owns all cleanup.
            self._set(state='unknown', error='assistant_start_unconfirmed')
            raise

    def prepare(self, *, expected_tools, restore_only=False, metadata_only=False):
        """Open a user side now; its first turn remains unrequested."""
        with self._lock:
            if self._purpose not in USER_SIDE_PURPOSES or ((restore_only or metadata_only) and self._purpose != 'attached_side_resume'):
                raise SideConversationError()
            if self._record['phase'] != 'prepared':
                return self.snapshot()
            self._prepare(expected_tools, restore_only=restore_only, metadata_only=metadata_only)
            return self.snapshot()

    def delete_attached(self, *, on_dispatch):
        with self._lock, self._admit_lifecycle():
            if self._runtime is None or self._record['phase'] != 'delete_binding_ready' or not callable(on_dispatch):
                raise SideConversationError()
            self._check_cancelled()
            def dispatch():
                self._check_cancelled()
                on_dispatch()
                self._set(state='closing', phase='delete_submitted')
            receipt = self._runtime.delete_side(on_dispatch=dispatch)
            self._set(state='closing', phase='delete_complete')
            return receipt

    def modify_attached(self, action, *, title, on_dispatch):
        with self._lock, self._admit_lifecycle():
            state = self._record
            if (self._purpose not in ATTACHED_SIDE_PURPOSES or self._runtime is None
                    or action not in ('rename', 'archive', 'restore') or not callable(on_dispatch)):
                raise SideConversationError()
            if action == 'restore':
                if self._purpose != 'attached_side_resume' or state['phase'] != 'archived_binding_ready':
                    raise SideConversationError()
            else:
                terminal = state['phase'] == 'turn_terminal' and state['state'] in ('completed','failed','interrupted')
                if (not (self._user_ready() or terminal) or set(self._pending) - self._responded
                        or terminal and self._pending_continuation(state['child_id'],state['turn_id']) is not False):
                    raise SideConversationError()
            self._check_cancelled()
            dispatched = False
            def dispatch():
                nonlocal dispatched
                on_dispatch()
                dispatched = True
            try:
                if action == 'rename':
                    return self._runtime.rename_side(title, on_dispatch=dispatch)
                change = self._runtime.archive_side if action == 'archive' else self._runtime.unarchive_side
                result = change(on_dispatch=dispatch)
                self._set(state='closing', phase='metadata_complete')
                return result
            except Exception:
                if dispatched:
                    self._set(state='unknown', phase='metadata_unconfirmed', error='side_metadata_unconfirmed')
                raise

    def _user_ready(self):
        return (self._purpose in USER_SIDE_PURPOSES and self._record['state'] == 'ready'
            and self._record['phase'] == 'boundary_confirmed' and self._record['child_id'] is not None
            and self._record['turn_id'] is None)

    def submit_initial(self, text, *, queued=None, before_dispatch=None):
        with self._lock:
            if not self._user_ready() or not isinstance(text, str) or (queued is None and not text.strip()):
                raise SideConversationError()
            try:
                self._submit(text, queued=queued, before_dispatch=before_dispatch)
            except Exception:
                if queued is None or self._record['phase'] != 'boundary_confirmed':
                    self._set(state='unknown', error='assistant_turn_unconfirmed')
                raise
            return self.snapshot()

    def _submit(self, text, *, queued=None, before_dispatch=None):
        with self._admit_lifecycle() if self._purpose in USER_SIDE_PURPOSES else nullcontext():
            self._check_cancelled()
            if before_dispatch is not None:
                before_dispatch()
            self._set(state='running', phase='turn_submitted', turn_id=None, error=None)
            result = self._runtime.start_side_turn(text) if queued is None else self._runtime.start_queued_side_turn(*queued)
            turn = result.get('turn') if isinstance(result, dict) else None
            if not isinstance(turn, dict) or not isinstance(turn.get('id'), str) or not turn['id']:
                raise SideConversationError()
            self._set(phase='turn_running', turn_id=turn['id'])

    def follow_up(self, text):
        with self._lock:
            if self._record['state'] not in ('completed', 'failed', 'interrupted') or self._record['phase'] != 'turn_terminal':
                raise SideConversationError()
            if self._pending_continuation(self._record['child_id'], self._record['turn_id']) is not False:
                raise SideConversationError()
            if not isinstance(text, str) or not text.strip():
                raise SideConversationError()
            try:
                self._submit(text)
            except Exception:
                self._set(state='unknown', error='assistant_turn_unconfirmed')
                raise
            return self.snapshot()

    def _poll_builtin(self, event):
        from .builtin_browser_hooks import cleanup_lock
        runtime = self._runtime
        budget = runtime.builtin_hook_budget(event['id'])
        with cleanup_lock(self._lock, budget[1]):
            params = event['params']
            if (self._runtime is not runtime or not (self._user_ready() or
                    self._record['state'] == 'running' and self._record['phase'] == 'turn_running') or not self._hook_bound
                    or params.get('threadId') != self._record['child_id']
                    or params.get('turnId') != self._record['turn_id']
                    or not runtime.is_builtin_hook_cleanup(event['id'], thread_id=params.get('threadId'),
                        turn_id=params.get('turnId'), builtin_request=budget)):
                raise SideConversationError()
            self._pending[event['id']] = deepcopy(event)
            self._route_request(self, deepcopy(event))
        return deepcopy(event)

    def poll(self, timeout=None):
        """The retained owner event router drives this even after a completed turn."""
        event = self._runtime.next_event(timeout)
        if (event.get('method') == 'workbench/hooks/mcpCall' and (event.get('params') or {}).get('builtin') is True):
            try:
                return self._poll_builtin(event)
            except (ValueError, RuntimeError):
                return None  # Expired native cleanup has no ordinary task failure.
        with self._lock:
            params = event.get('params') or {}
            method = event.get('method')
            child = self._record['child_id']
            if self._record['state'] in ('discarded', 'closing', 'cleanup_failed'):
                return None
            if method == 'serverRequest/resolved':
                request_id = params.get('requestId')
                existed = self._pending.pop(request_id, None) is not None
                self._responded.discard(request_id)
                return deepcopy(event) if existed else None
            if method == 'thread/started':
                thread = params.get('thread') or {}
                # A late real fork event can identify an uncertain child for cleanup, never rerun.
                if (self._purpose in ('environment_assistant','user_side_chat') and child is None
                        and self._record['phase'] == 'fork_submitted'
                        and thread.get('forkedFromId') == self._proof['source_thread_id']
                        and thread.get('ephemeral') is True and native_id(thread.get('id'))
                        and thread.get('parentThreadId') is None and thread.get('path') is None
                        and _key(thread.get('cwd')) == _key(self._proof['accepted_cwd'])):
                    self._set(child_id=thread['id'])
                return None
            if params.get('threadId') != child or child is None:
                if event.get('id') is not None:
                    self._runtime.reject_request(event['id'])
                return None
            turn = params.get('turn') or {}
            turn_id = params.get('turnId') or turn.get('id')
            if (method in ('turn/started', 'turn/completed')
                    and self._record['phase'] in ('turn_submitted', 'awaiting_continuation')):
                if isinstance(turn_id, str) and turn_id:
                    self._set(state='running', phase='turn_running', turn_id=turn_id, error=None)
            session_start = (method == 'workbench/hooks/mcpCall' and params.get('eventName') == 'sessionStart'
                             and turn_id is None and (self._record['phase'] == 'turn_running' or self._user_ready()))
            if not session_start and (turn_id != self._record['turn_id'] or not turn_id):
                if event.get('id') is not None:
                    self._runtime.reject_request(event['id'])
                return None
            if event.get('id') is not None:
                if method not in _REQUESTS and not (method == 'workbench/hooks/mcpCall' and self._hook_bound):
                    self._runtime.reject_request(event['id'])
                    return None
                self._pending[event['id']] = deepcopy(event)
                self._route_request(self, deepcopy(event))
            elif method == 'turn/completed' and turn_id not in self._completed:
                status = turn.get('status')
                if status not in ('completed', 'failed', 'interrupted'):
                    return None
                self._completed.add(turn_id)
                self._terminal_status[turn_id] = status
                self._pending.clear()
                self._responded.clear()
                self._set(state=status, phase='turn_terminal', error=None)
                self.settle()
            return deepcopy(event)

    def settle(self):
        """Call after actual continuation/status projection updates, never on a timer guess."""
        with self._lock:
            if self._record['phase'] not in ('turn_terminal', 'awaiting_continuation'):
                return self.snapshot()
            child, turn = self._record['child_id'], self._record['turn_id']
            pending = self._pending_continuation(child, turn)
            if pending is True:
                self._set(state='running', phase='awaiting_continuation')
            elif pending is False and turn in self._terminal_status:
                if self._record['phase'] == 'awaiting_continuation':
                    self._set(state=self._terminal_status[turn], phase='turn_terminal')
                if self._purpose == 'environment_assistant' and self._record['state'] == 'completed' and self._record['selection'] is None:
                    metadata = self._refresh(self._config_path)
                    if (type(metadata) is dict and metadata.get('type') == 'success'
                            and _key(metadata.get('configPath')) == _key(self._config_path)):
                        # UI consumes selection only while its workspace is current. Never Run setup.
                        self._set(selection=dict(config_path=self._config_path, turn_id=turn))
            return self.snapshot()

    def respond(self, request_id, responder):
        """Only an admitted broker/user response to the exact retained request."""
        with self._lock:
            event = self._pending.get(request_id)
            if (event is None or request_id in self._responded or self._record['state'] != 'running' or self._record['phase'] != 'turn_running'
                    or event['params'].get('threadId') != self._record['child_id']
                    or event['params'].get('turnId') != self._record['turn_id']
                    or not callable(responder)):
                raise SideConversationError()
            # A queued response is not native confirmation. Preserve its identity
            # for serverRequest/resolved, and never send it twice after a lost ACK.
            self._responded.add(request_id)
            responder(self._runtime, deepcopy(event))

    def _hook_request(self, request_id, *, builtin_request=None):
        event = self._pending.get(request_id)
        builtin = (self._runtime is not None and self._runtime.is_builtin_hook_cleanup(request_id,
            thread_id=self._record['child_id'], turn_id=self._record['turn_id'], builtin_request=builtin_request))
        ready_hook = (self._user_ready() and event is not None
            and (builtin or event['params'].get('eventName') == 'sessionStart'))
        if (not self._hook_bound or self._runtime is None or (self._cancelled() and not builtin)
                or not (ready_hook or self._record['state'] == 'running' and self._record['phase'] == 'turn_running')
                or event is None or event.get('method') != 'workbench/hooks/mcpCall'
                or event['params'].get('threadId') != self._record['child_id']
                or not (event['params'].get('turnId') == self._record['turn_id']
                    or event['params'].get('turnId') is None and event['params'].get('eventName') == 'sessionStart')):
            raise SideConversationError()
        return event

    def execute_hook_mcp(self, request_id, *, cancel_event, reserve, finish, builtin_request=None):
        from .builtin_browser_hooks import cleanup_lock
        budget = self._runtime.builtin_hook_budget(request_id, builtin_request)
        if budget is not None:
            runtime, child, turn = self._runtime, self._record['child_id'], self._record['turn_id']
            def validate_cleanup():
                with cleanup_lock(self._lock, budget[1]):
                    self._hook_request(request_id, builtin_request=budget)
                    if self._runtime is not runtime or self._record['child_id'] != child or self._record['turn_id'] != turn:
                        raise SideConversationError()
            return runtime.execute_hook_mcp(request_id, thread_id=child, operation_id=self._record['operation_id'],
                turn_id=turn, observer=self._hook_observer, cancel_event=cancel_event,
                validate=validate_cleanup, reserve=None, finish=None, builtin_request=budget)
        with self._lock:
            self._hook_request(request_id)
            runtime, child, turn = self._runtime, self._record['child_id'], self._record['turn_id']
        def validate():
            with self._lock:
                self._hook_request(request_id)
                if self._runtime is not runtime or self._record['turn_id'] != turn:
                    raise SideConversationError()
        return runtime.execute_hook_mcp(request_id, thread_id=child, operation_id=self._record['operation_id'],
            turn_id=turn, observer=self._hook_observer, cancel_event=cancel_event,
            validate=validate, reserve=reserve, finish=finish)

    def complete_hook_mcp(self, request_id, result, *, builtin_request=None):
        from .builtin_browser_hooks import cleanup_lock
        with cleanup_lock(self._lock, None if builtin_request is None else builtin_request[1]):
            self._hook_request(request_id, builtin_request=builtin_request)
            if request_id in self._responded:
                return False
            self._responded.add(request_id)
            return self._runtime.complete_hook_mcp(request_id, result, thread_id=self._record['child_id'],
                operation_id=self._record['operation_id'], observer=self._hook_observer, builtin_request=builtin_request)

    def retire_hook_mcp(self):
        if not self._hook_bound:
            return
        self._hook_bound = False
        if self._runtime is not None and self._record['child_id'] is not None:
            self._runtime.retire_hook_mcp(thread_id=self._record['child_id'],
                operation_id=self._record['operation_id'], observer=self._hook_observer)

    def discard(self):
        with self._lock:
            if self._record['state'] == 'discarded':
                return self.snapshot()
            self._set(state='closing', error=None)
            self.retire_hook_mcp()
            runtime = self._runtime
            if runtime is not None:
                child, turn = self._record['child_id'], self._record['turn_id']
                if child is not None and turn is not None and self._record['phase'] == 'turn_running':
                    try:
                        runtime.interrupt(child, turn)
                    except Exception:
                        pass  # Keep closing the owned process even when its RPC channel failed.
                if child is not None:
                    try:
                        runtime.unsubscribe_side()
                    except Exception:
                        pass  # Unsubscribe is not a process-exit proof.
                try:
                    runtime.close()
                except Exception:
                    self._set(state='cleanup_failed', error='assistant_cleanup_unconfirmed')
                    raise
            self._pending.clear()
            self._responded.clear()
            self._set(state='discarded', phase='retired')
            self._runtime = None
            return self.snapshot()


def _create_owner(**kwargs):
    """No public caller yet: real scope/router/resource admission must precede this."""
    return SideConversationOwner(_TOKEN, **kwargs)
