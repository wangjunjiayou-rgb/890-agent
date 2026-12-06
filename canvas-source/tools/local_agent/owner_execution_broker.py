"""Host tools owned by an operation journal, without creating a ledger task."""
from copy import deepcopy
from pathlib import Path
import threading
from uuid import uuid4

from .broker import ToolBroker, _result
from . import dynamic_tool_state
from .workspace import WorkspaceConflict


class OwnerBroker:
    def __init__(self, target, *, authority, cancel_event, request_approval, resolve_tool=None, remote_task_id=None):
        self.target, self.closed = target, False
        self._lock = threading.RLock()
        self._active = 0
        self._definitions = None
        self._context = dict(owner_operation=authority, mode=authority['mode'], cancel_event=cancel_event,
            request_approval=request_approval, resolve_tool=resolve_tool, remote_task_id=remote_task_id)
        from .side_conversation_policy import USER_SIDE_PURPOSES
        self._context['interactive_mcp'] = target.kind in USER_SIDE_PURPOSES
        service, owner = target.service, target.owner
        self._builtin_manager = service.manager(owner)
        self._builtin_identity = (target.operation_id, target.owner_instance_id,
            target.generation, target.lease_id, target.accepted_cwd)
        # BrowserTool consumes conversation/workdir/mode, never an operation ID
        # disguised as a task ID. Its outputs return to the operation journal.
        browser = service.browser(owner).tool(authority, workspace_roots=authority['workspace_roots'])
        self._mcp_configs = list(service.mcp(owner))
        self._host_token = None
        self._expected = deepcopy(target.validate()['source']['definitions'])
        self._broker = ToolBroker(target.accepted_cwd, authority['mode'],
            mcp_configs=self._mcp_configs, stable_builtin_schemas=True,
            workspace_roots=authority['workspace_roots'], browser=browser,
            python_executable=service.root / 'python/python.exe',
            schedule_callback=lambda args, ctx: service.schedule_tool(owner, args,
                {**ctx, 'task': deepcopy(authority)}),
            image_callback=self._image_unavailable,
            apimart_callback=self._image_unavailable if any(tool['name'] == '890_apimart'
                for tool in self._expected) else None,
            image_batch_validator=self._image_unavailable,
            **({'owner_lease': target._process_lease} if target.kind == 'parent_session' else {}))

    @staticmethod
    def _image_unavailable(*_args):
        # The current image bridge requires a persisted message request and owns
        # paid cloud jobs in the business-task ledger. An ephemeral environment
        # assistant has neither; do not borrow/mutate the original task's record.
        raise WorkspaceConflict('环境助手没有生图请求授权，请在主聊天提交图片任务。')

    def definitions(self):
        with self._lock:
            self.target.validate()
            if self.closed:
                raise WorkspaceConflict('环境助手工具连接已关闭。')
            if self._mcp_configs and self._host_token is None and self.target.kind != 'parent_session':
                self._host_token = uuid4().hex
                self.target._process_lease.host_open(self._host_token)
            actual = self._broker.definitions(self._context)
            if not dynamic_tool_state.tools_equal(actual, self._expected):
                raise WorkspaceConflict('当前工具与原生来源继承清单不同，未启动助手或替换来源工具。')
            self._definitions = deepcopy(actual)
            return actual

    def call(self, name, arguments, *, browser_context=None, request_elicitation=None):
        with self._lock:
            self.target.validate()
            if self.closed or self._definitions is None:
                raise WorkspaceConflict('环境助手工具尚未就绪。')
            allowed = {item['name'] for item in self._definitions}
            if name not in allowed:
                return _result('此工具不属于原生来源的继承清单。', False)
            if name == '890_apimart':
                return _result('请在主聊天中使用 APIMart。', False,
                    error={'code': 'owner_operation_missing_apimart_request', 'outcome_unknown': False})
            if name in {'890_generate_image', '890_generate_images'}:
                return _result('环境助手没有生图请求授权，请在主聊天提交图片任务。', False,
                    error={'code': 'owner_operation_missing_image_request', 'outcome_unknown': False})
            self._active += 1
        try:
            context = dict(self._context)
            if request_elicitation is not None:
                if not context['interactive_mcp'] or not name.startswith('890_mcp_'):
                    raise WorkspaceConflict('此工具不属于当前侧边聊天。')
                context['request_elicitation'] = request_elicitation
            if browser_context is not None:
                from .builtin_browser_hooks import BrowserTurnLease
                if (name != '890_browser' or set(browser_context) != {'_builtin_browser_turn'}
                        or type(browser_context['_builtin_browser_turn']) is not BrowserTurnLease
                        or browser_context['_builtin_browser_turn'].browser is not self._broker._browser):
                    raise WorkspaceConflict('Builtin browser context belongs to another owner.')
                context.update(browser_context)
            return self._broker.call(name, deepcopy(arguments), context)
        finally:
            with self._lock:
                self._active -= 1

    def _validate_builtin_owner(self, deadline):
        from .builtin_browser_hooks import cleanup_lock
        target = self.target
        with cleanup_lock(target._lock, deadline):
            if (target._closed or self.closed
                    or target.service.managers.get(target.owner) is not self._builtin_manager
                    or (target.operation_id, target.owner_instance_id, target.generation,
                        target.lease_id, target.accepted_cwd) != self._builtin_identity):
                raise WorkspaceConflict('Builtin browser retained owner changed or closed.')

    def bind_builtin_browser_turn(self, thread_id, turn_id, *, validate, cleanup=False, deadline=None, native_token=None, cleanup_validate=None):
        from .builtin_browser_hooks import cleanup_lock
        with cleanup_lock(self._lock, deadline):
            self.target.validate() if deadline is None else self._validate_builtin_owner(deadline)
            if self.closed or self._definitions is None:
                raise WorkspaceConflict('Builtin browser owner broker is not ready.')
        def owner_validate():
            self.target.validate()
            if self.closed:
                raise WorkspaceConflict('Builtin browser owner broker is closed.')
            validate()
        def cleanup_owner():
            self._validate_builtin_owner(deadline)
            cleanup_validate()
        return self._broker.bind_builtin_browser_turn(thread_id, turn_id, validate=owner_validate,
            cleanup=cleanup, deadline=deadline, native_token=native_token,
            cleanup_validate=cleanup_owner if cleanup_validate is not None else None)

    def builtin_hook_catalog(self, thread_id, turn_id, admission, *, deadline=None, validate=None):
        from .builtin_browser_hooks import cleanup_lock
        with cleanup_lock(self._lock, deadline):
            self.target.validate() if deadline is None else self._validate_builtin_owner(deadline)
            if self.closed or self._definitions is None:
                raise WorkspaceConflict('Builtin browser owner broker is not ready.')
        return self._broker.builtin_hook_catalog(thread_id, turn_id, admission, deadline=deadline, validate=validate)

    def call_builtin_hook(self, client, name, arguments, *, metadata, timeout, cancel_event, before_submit, deadline=None, validate=None):
        from .builtin_browser_hooks import cleanup_lock
        with cleanup_lock(self._lock, deadline):
            self.target.validate() if deadline is None else self._validate_builtin_owner(deadline)
            if self.closed or self._definitions is None:
                raise WorkspaceConflict('Builtin browser owner broker is not ready.')
        def admitted_submit():
            self.target.validate() if deadline is None else self._validate_builtin_owner(deadline)
            before_submit()
        # The local resource owns its retirement mutex. This is not an external
        # tool operation and must not create an owner activity/journal lifetime.
        return self._broker.call_builtin_hook(client, name, arguments, metadata=metadata, timeout=timeout,
            cancel_event=cancel_event, before_submit=admitted_submit, deadline=deadline, validate=validate)

    def hook_catalog(self):
        with self._lock:
            self.target.validate()
            if self.closed or self._definitions is None:
                raise WorkspaceConflict('MCP Hook owner broker is not ready.')
            return self._broker.hook_catalog()

    def call_hook(self, client, name, arguments, *, metadata, timeout, cancel_event, before_submit):
        from .hook_mcp import HookCancellation
        with self._lock:
            self.target.validate()
            if self.closed or self._definitions is None:
                raise WorkspaceConflict('MCP Hook owner broker is not ready.')
            self._active += 1
        def admitted_submit():
            self.target.validate()
            before_submit()
        try:
            return self._broker.call_hook(client, name, arguments, metadata=metadata, timeout=timeout,
                cancel_event=HookCancellation(cancel_event, self._context.get('cancel_event')),
                before_submit=admitted_submit)
        finally:
            with self._lock:
                self._active -= 1

    def confirm_delivery(self, result):
        with self._lock:
            self.target.validate()
            self._broker.confirm_delivery(result)

    def close(self):
        with self._lock:
            if self.closed:
                return
            if self._active:
                raise WorkspaceConflict('环境助手工具仍在执行，不能释放占用。')
            self._broker.close()
            if self._host_token is not None:
                self.target._process_lease.host_closed(self._host_token)
            self.closed = True
