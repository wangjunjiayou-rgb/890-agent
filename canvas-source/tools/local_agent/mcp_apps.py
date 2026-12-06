"""Owner-bound MCP Apps. A widget is not a new model turn or a native tool grant.

Only a genuine broker result can publish a card. Each browser view gets a private
registration; widget RPCs recheck current source/permissions before submission.
"""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import threading
import time
import uuid

from .mcp import McpError
from .mcp_resources import _client, _directory, _reference_identity, _verify_source


TTL = 30 * 60
MAX_CAPTURES = 32
MAX_REGISTRATIONS = 64
MIME_TYPE = 'text/html;profile=mcp-app'


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    allow_nan=False, separators=(',', ':')).encode('utf8')).hexdigest()


def resource_uri(tool):
    meta = tool.get('_meta') or {}
    ui = meta.get('ui') or {}
    value = ui.get('resourceUri', meta.get('ui/resourceUri')) if isinstance(ui, dict) else None
    if (isinstance(value, str) and value.startswith('ui://') and 5 < len(value) <= 4096
            and not any(ord(c) < 32 or ord(c) == 127 for c in value)):
        return value
    return None


def app_visible(tool):
    meta = tool.get('_meta') or {}
    ui = meta.get('ui') or {}
    visibility = ui.get('visibility') if isinstance(ui, dict) else None
    return not isinstance(visibility, list) or 'app' in visibility


def current_authority(service, owner, capture):
    """Use the highest genuinely accepted configuration, never composer drafts."""
    from .configuration_admission import public_settings
    manager = service.manager(owner)
    record, settings = service._chat_configuration_state(owner, manager, capture['scope']['conversation_id'])
    if record is None or not settings or not settings.get('accepted_order'):
        raise ValueError('组件没有可核实的已受理聊天权限。')
    current = None
    for task in manager.list_tasks(capture['scope']['conversation_id']):
        meta = manager.metadata(task['id'])
        if (meta.get('chat_settings') is not None and public_settings(meta['chat_settings']) == settings
                and meta.get('captured_configuration') == record):
            current = task
            break
    if current is None or current.get('execution_scope') == 'other_device' or current['mode'] == 'plan':
        raise ValueError('当前聊天不允许组件执行工具。')
    policy = service._validate_requirements(owner, current)
    service.configuration_execution_host(owner).revalidate(record, policy=policy)
    # Include the whole accepted record and policy. A confirmation cannot be
    # borrowed after a permission/source revision, even if the display name agrees.
    return {'identity': _digest([record, settings, policy, current['access_mode'], current['mode']]),
            'access_mode': current['access_mode'], 'resolved_configuration': current.get('resolved_configuration')}


def approval_required(authority):
    # Exactly the existing ToolBroker host-MCP policy. Server annotations are
    # presentation hints and cannot bypass this authority.
    configuration = authority.get('resolved_configuration')
    if configuration and configuration['values']['sandbox_mode'] != 'danger-full-access':
        if configuration['values']['approval_policy'] == 'never':
            raise ValueError('当前权限不允许第三方组件操作。')
    return authority['access_mode'] != 'full_access'


class McpApps:
    def __init__(self, service):
        self.service = service
        self.lock = threading.RLock()
        self.closed = False
        self.ledgers = {}
        self.captures = {}
        self.registrations = {}
        self.clients = {}
        self.sandbox = None
        from .mcp_viewers import McpViewers
        self.viewers = McpViewers(self)

    def attach_owner(self, owner, ledger):
        """Once per owner at service manager startup, after manager recovery."""
        with self.lock:
            previous = self.ledgers.get(owner)
            if previous is ledger:
                return
            if previous is not None or self.closed:
                raise ValueError('组件服务所有者已变化。')
            # A new host cannot know the outcome of the previous host's submitted
            # calls. Never invoke this global recovery on a chat/card rebuild.
            ledger.retire_app_calls()
            self.ledgers[owner] = ledger

    def _server(self):
        with self.lock:
            if self.closed:
                raise ValueError('组件服务已关闭。')
            if self.sandbox is None:
                from .mcp_app_sandbox import McpAppSandbox
                self.sandbox = McpAppSandbox(self.service.root, self)
            return self.sandbox

    def capture(self, owner, broker, client, tool, arguments, result, context):
        uri = resource_uri(tool)
        if uri is None:
            return None
        task, call_id = context.get('task'), context.get('tool_call_id')
        if not isinstance(task, dict) or not isinstance(call_id, str) or not call_id:
            raise ValueError('组件缺少真实工具调用身份。')
        if client._parent_lease is not None:
            raise ValueError('此组件连接仍受子任务租约管理，不能转交给聊天组件。')
        if client.redact(uri) != uri:
            raise ValueError('组件资源标识包含连接私密信息。')
        with self.service.conversation_lock:
            conversation = self.service.n['load_conversation'](owner, task['conversation_id'])
            scope = {'conversation_id': task['conversation_id'],
                     'project_id': (conversation.get('local_project') or {}).get('id')}
        directory = _directory(self.service, owner, scope, task['workdir'])
        identity = _reference_identity(owner, scope, directory, client)
        _verify_source(self.service, owner, scope, directory, client.server_id, identity)
        capture_id = _digest([owner, task['id'], call_id])
        descriptor = dict(id=capture_id, source_identity=identity, server_id=client.server_id,
                          resource_uri=uri, title=client.redact(tool.get('title') or tool['name'])[:200],
                          scope=scope, directory=directory, tool=deepcopy(tool),
                          input=client.redact(arguments), result=deepcopy(result))
        with self.lock:
            if self.closed or owner not in self.ledgers or len(self.captures) >= MAX_CAPTURES:
                raise ValueError('组件会话已关闭或已达上限，请关闭不用的组件。')
            if capture_id in self.captures:
                raise ValueError('组件工具结果已登记。')
            capture = dict(descriptor=descriptor, owner=owner, task_id=task['id'], call_id=call_id,
                           scope=scope, directory=directory, client=client, expires=time.monotonic() + TTL,
                           registrations=set())
            self.captures[capture_id] = capture
            held = self.clients.setdefault(client, {'producers': set(), 'captures': set()})
            held['producers'].add(broker)
            held['captures'].add(capture_id)
        try:
            self._server()  # Owns expiry even when no browser ever opens the card.
        except Exception:
            self._drop_capture(capture_id, capture)
            raise
        return deepcopy(descriptor)

    def release_producer(self, broker, client):
        with self.lock:
            held = self.clients.get(client)
            if held is None:
                return False
            held['producers'].discard(broker)
            close = not held['producers'] and not held['captures']
            if close:
                self.clients.pop(client, None)
        if close:
            client.close()
        return True

    def _detach_capture_locked(self, capture_id, capture):
        # The caller holds self.lock. Remove this exact generation before any
        # blocking cleanup so a new open cannot borrow its retiring connection.
        if self.captures.get(capture_id) is not capture:
            return None
        self.captures.pop(capture_id)
        held = self.clients.get(capture['client'])
        close = False
        if held is not None:
            held['captures'].discard(capture_id)
            close = not held['captures'] and not held['producers']
            if close:
                self.clients.pop(capture['client'])
        return list(capture['registrations']), capture['client'] if close else None

    def _drop_capture(self, capture_id, capture, *, expired_before=None):
        with self.lock:
            if expired_before is not None and capture['expires'] > expired_before:
                return
            detached = self._detach_capture_locked(capture_id, capture)
        if detached is None:
            return
        registrations, client = detached
        try:
            for registration_id in registrations:
                self.close_registration(capture['owner'], registration_id)
        finally:
            if client is not None:
                client.close()

    def _verify(self, owner, capture):
        if capture['owner'] != owner or self.closed:
            raise ValueError('组件不属于当前用户。')
        _verify_source(self.service, owner, capture['scope'], capture['directory'],
                       capture['descriptor']['server_id'], capture['descriptor']['source_identity'])
        with self.service.conversation_lock:
            conversation = self.service.n['load_conversation'](owner, capture['scope']['conversation_id'])
            if (conversation.get('local_project') or {}).get('id') != capture['scope']['project_id']:
                raise ValueError('组件所在聊天的项目已改变。')
        manager = self.service.manager(owner)
        if manager.ledger is not self.ledgers.get(owner):
            raise ValueError('组件任务所有者已被替换。')
        current = manager.ledger.get_task(capture['task_id'])
        if current is None or current['conversation_id'] != capture['scope']['conversation_id']:
            raise ValueError('组件的原任务已不存在。')
        capture['client']._check()

    def _registration(self, owner, registration_id):
        with self.lock:
            registration = self.registrations.get(registration_id)
            if (registration is None or registration['owner'] != owner or registration['closed']
                    or registration['expires'] <= time.monotonic()):
                raise ValueError('组件会话已失效，请重新打开。')
            capture = registration['capture']
            if self.captures.get(registration['capture_id']) is not capture:
                raise ValueError('组件工具结果已退役。')
        try:
            self._verify(owner, capture)
        except Exception:
            self._poison_client(capture['client'])
            raise
        return registration, capture

    def open(self, owner, task_id, call_id, view_id, parent_origin):
        if not isinstance(view_id, str) or not 8 <= len(view_id) <= 128:
            raise ValueError('组件视图标识无效。')
        ledger = self.service.manager(owner).ledger
        task = ledger.get_task(task_id)
        call = next((row for row in ledger.list_tools(task_id) if row['id'] == call_id), None)
        descriptor = (call.get('result') or {}).get('mcp_app') if call else None
        if (task is None or call is None or call['status'] not in {'completed', 'failed'}
                or not isinstance(descriptor, dict) or descriptor.get('id') != _digest([owner, task_id, call_id])):
            raise ValueError('这不是已登记的 MCP 组件工具结果。')
        capture_id = descriptor['id']
        existing_id = None
        with self.lock:
            if self.closed:
                raise ValueError('组件服务已关闭。')
            for registration in self.registrations.values():
                if (registration['owner'] == owner and registration['capture_id'] == capture_id
                        and registration['view_id'] == view_id and not registration['closed']):
                    if registration['parent_origin'] != parent_origin:
                        raise ValueError('组件视图的宿主来源已改变。')
                    existing_id = registration['id']
                    break
            capture = self.captures.get(capture_id)
        if existing_id is not None:
            return self._public(*self._registration(owner, existing_id))
        if capture is None:
            # Explicit reopening restores only the UI connection and recorded
            # result. It never resubmits the original tools/call.
            scope, directory = descriptor['scope'], descriptor['directory']
            directory = (directory[0], tuple(directory[1]))
            _verify_source(self.service, owner, scope, directory, descriptor['server_id'], descriptor['source_identity'])
            client = _client(self.service, owner, descriptor['server_id'], directory[0])
            client._apps_enabled = True
            capture = dict(descriptor=deepcopy(descriptor), owner=owner, task_id=task_id, call_id=call_id,
                           scope=scope, directory=directory, client=client, expires=time.monotonic() + TTL,
                           registrations=set())
            with self.lock:
                if self.closed or len(self.captures) >= MAX_CAPTURES:
                    client.close()
                    raise ValueError('组件服务已关闭或已达上限。')
                previous = self.captures.setdefault(capture_id, capture)
                if previous is not capture:
                    client.close()
                    capture = previous
                else:
                    self.clients[client] = {'producers': set(), 'captures': {capture_id}}
        try:
            self._verify(owner, capture)
            server = self._server()
        except Exception:
            self._poison_client(capture['client'])
            raise
        with self.lock:
            if self.closed or len(self.registrations) >= MAX_REGISTRATIONS:
                raise ValueError('组件视图数量已达上限。')
            if self.captures.get(capture_id) is not capture:
                raise ValueError('组件工具结果已退役，请重新打开。')
            # The resource/source checks above may run concurrently for the same
            # browser retry. Publish one registration, not two owners of a view.
            previous = next((row for row in self.registrations.values() if row['owner'] == owner
                and row['capture_id'] == capture_id and row['view_id'] == view_id and not row['closed']), None)
            if previous is not None:
                if previous['parent_origin'] != parent_origin:
                    raise ValueError('组件视图的宿主来源已改变。')
                return self._public(previous, capture)
            registration_id = uuid.uuid4().hex
            registration = dict(id=registration_id, owner=owner, capture_id=capture_id, capture=capture, view_id=view_id,
                                task_id=task_id, call_id=call_id,
                                expires=time.monotonic() + TTL, closed=False, requests={},
                                cancel=threading.Event(), parent_origin=parent_origin)
            registration['proxy_url'] = server.register(registration_id, parent_origin)
            self.registrations[registration_id] = registration
            capture['registrations'].add(registration_id)
        return self._public(registration, capture)

    @staticmethod
    def _public(registration, capture):
        descriptor = capture['descriptor']
        return dict(registration_id=registration['id'], proxy_url=registration['proxy_url'],
                    server_id=descriptor['server_id'], title=descriptor['title'],
                    resource_uri=descriptor['resource_uri'], input=deepcopy(descriptor['input']),
                    result=deepcopy(descriptor['result']), display_modes=['inline', 'fullscreen', 'pip'])

    def touch(self, owner, registration_id):
        registration, capture = self._registration(owner, registration_id)
        with self.lock:
            if registration['closed']:
                raise ValueError('组件会话已关闭。')
            registration['expires'] = capture['expires'] = time.monotonic() + TTL
        return {'alive': True}

    def rpc(self, owner, registration_id, data):
        if (not isinstance(data, dict) or set(data) - {'id', 'method', 'params', 'approval'}
                or not isinstance(data.get('id'), str) or not 1 <= len(data['id']) <= 128
                or data.get('method') not in {'tools/call', 'tools/list', 'resources/read', 'resources/list'}
                or not isinstance(data.get('params', {}), dict)
                or 'approval' in data and type(data['approval']) is not bool):
            raise ValueError('组件请求格式无效。')
        registration, capture = self._registration(owner, registration_id)
        client, ledger = capture['client'], self.ledgers[owner]
        request_id, method, params = data['id'], data['method'], data.get('params', {})
        operation_id = _digest([registration_id, request_id])
        fingerprint = _digest([method, params])
        if '_meta' in params and not isinstance(params['_meta'], dict):
            raise ValueError('组件请求元数据无效。')
        # SDK progress metadata belongs to this RPC, not the separate server RPC.
        # Keep it in the request fingerprint without treating it as operation data.
        params = {key: value for key, value in params.items() if key != '_meta'}
        with self.lock:
            previous = registration['requests'].get(request_id)
            if previous is not None:
                if previous['fingerprint'] != fingerprint:
                    raise ValueError('组件请求标识已被不同参数占用。')
                if previous['state'] == 'done':
                    return deepcopy(previous['response'])
                if previous['state'] == 'running':
                    raise ValueError('该组件请求已经提交，请等待结果，不要重复执行。')
            else:
                if len(registration['requests']) >= 256:
                    raise ValueError('组件操作数量已达上限，请关闭后重新打开。')
                previous = {'fingerprint': fingerprint, 'state': 'new'}
                registration['requests'][request_id] = previous
        authority = current_authority(self.service, owner, capture)
        needs_approval = approval_required(authority)
        if method == 'tools/call':
            if set(params) - {'name', 'arguments'} or not isinstance(params.get('name'), str) or not isinstance(params.get('arguments', {}), dict):
                raise ValueError('组件工具参数无效。')
            # The first server catalog was genuinely admitted by the original
            # broker. A restored connection loads it only after connection approval.
            if client._initialized:
                tools = client.ready_tools()
                if not any(tool['name'] == params['name'] and app_visible(tool) for tool in tools):
                    raise ValueError('组件不能调用此工具。')
        elif method == 'resources/read':
            if set(params) != {'uri'} or not isinstance(params.get('uri'), str):
                raise ValueError('组件资源参数无效。')
        elif params:
            raise ValueError('当前组件目录接口不接受附加参数。')
        with self.lock:
            if registration['closed']:
                raise ValueError('组件会话已关闭。')
            if previous['state'] == 'done':
                return deepcopy(previous['response'])
            if previous['state'] == 'running':
                raise ValueError('该组件请求已经提交，请等待结果。')
            if previous['state'] == 'approval':
                if previous['authority'] != authority['identity']:
                    raise ValueError('确认期间权限或配置已变化，请重新打开组件。')
                if data.get('approval') is False:
                    previous.update(state='done', response={'result': {'isError': True, 'content': [{'type': 'text', 'text': '用户取消了组件操作。'}]}})
                    return deepcopy(previous['response'])
                if data.get('approval') is not True:
                    return deepcopy(previous['response'])
            elif needs_approval:
                if 'approval' in data:
                    raise ValueError('组件操作尚未进入宿主确认流程。')
                review = client.redact(json.dumps(params, ensure_ascii=False, indent=2))
                if len(review) > 32000:
                    raise ValueError('组件参数过长，无法完整确认。')
                previous.update(state='approval', authority=authority['identity'], response={'approval_required': True,
                    'approval': {'title': '允许本次组件操作', 'reason': '此 MCP 在工作台宿主进程运行，确认后才执行。',
                                 'server': client.server_id, 'tool': params.get('name', method), 'parameters': review}})
                return deepcopy(previous['response'])
            elif data.get('approval') is False:
                raise ValueError('组件操作已取消。')
            previous['state'] = 'running'
        source_identity = capture['descriptor']['source_identity']
        receipt, recorded = None, False
        try:
            self._registration(owner, registration_id)
            if current_authority(self.service, owner, capture)['identity'] != authority['identity']:
                raise ValueError('提交前权限或配置已变化。')
            if method == 'tools/call':
                receipt, created = ledger.prepare_app_call(capture['task_id'], capture['call_id'], operation_id,
                    registration_id, source_identity, params['name'], {'arguments': params.get('arguments', {}),
                                                                    'permission_identity': authority['identity']})
                if not created:
                    if receipt['status'] in {'completed', 'failed'}:
                        response = {'result': receipt['result']} if receipt['result'] is not None else {'error': receipt['error']}
                        with self.lock:
                            previous.update(state='done', response=response)
                        return response
                    raise ValueError('组件调用已提交或结果待核实，不能重复执行。')
            if not client._initialized:
                client.list_tools(registration['cancel'])
            if method == 'tools/call':
                if not any(tool['name'] == params['name'] and app_visible(tool) for tool in client.ready_tools()):
                    raise ValueError('组件不能调用此工具。')
                def submit():
                    self._registration(owner, registration_id)
                    if current_authority(self.service, owner, capture)['identity'] != authority['identity']:
                        raise ValueError('组件提交前权限已改变。')
                    ledger.submit_app_call(capture['task_id'], capture['call_id'], operation_id, registration_id, source_identity)
                result = client.call_tool(params['name'], params.get('arguments', {}), registration['cancel'], before_submit=submit)
                ledger.finish_app_call(capture['task_id'], capture['call_id'], operation_id, registration_id,
                                       source_identity, status='completed', result=result)
                recorded = True
            elif method == 'tools/list':
                result = {'tools': [tool for tool in client.ready_tools() if app_visible(tool)]}
            elif method == 'resources/list':
                result = {'resources': client.list_resources(registration['cancel'])}
            elif params['uri'] == capture['descriptor']['resource_uri']:
                with self.lock:
                    result = registration.get('resource')
                if result is None:
                    result = client.read_app_resource(params['uri'], registration['cancel'])
                    self._server().set_resource(registration_id, result['contents'][0])
                    with self.lock:
                        registration['resource'] = deepcopy(result)
            else:
                result = client.read_resource(params['uri'], registration['cancel'])
            self._registration(owner, registration_id)  # Never publish into a closed/new view.
            response = {'result': result}
            with self.lock:
                previous.update(state='done', response=deepcopy(response))
            return response
        except Exception as error:
            if receipt is not None and not recorded:
                status = 'unknown' if getattr(error, 'outcome_unknown', False) else 'failed'
                current = next((row for row in ledger.list_app_calls(capture['task_id'], capture['call_id'])
                                if row['id'] == operation_id), None)
                # Disposal may already have recorded a known-unsent failure.
                # Never replace that terminal result with a second diagnostic.
                if current is not None and current['status'] not in {'completed', 'failed'}:
                    ledger.finish_app_call(capture['task_id'], capture['call_id'], operation_id, registration_id,
                        source_identity, status=status, error={'code': 'outcome_unknown' if status == 'unknown' else 'app_request_failed',
                                                               'outcome_unknown': status == 'unknown'})
            with self.lock:
                previous.update(state='done', response={'error': {'code': 'app_request_failed',
                    'message': '组件请求失败，已提交操作不会自动重试。'}})
            if method == 'resources/read' and params.get('uri') == capture['descriptor']['resource_uri']:
                self._poison_client(client)
            raise ValueError('组件请求失败，已提交操作不会自动重试。') from error

    def _poison_client(self, client):
        with self.lock:
            captures = [(key, row) for key, row in self.captures.items() if row['client'] is client]
        try:
            for capture_id, capture in captures:
                self._drop_capture(capture_id, capture)
        finally:
            client.close()

    def revoke_owner(self, owner, *, server_id=None):
        self.viewers.revoke(owner, server_id)
        """Called after an actual settings edit, or owner shutdown."""
        with self.lock:
            clients = {row['client'] for row in self.captures.values() if row['owner'] == owner
                       and (server_id is None or row['descriptor']['server_id'] == server_id)}
        for client in clients:
            self._poison_client(client)

    def close_registration(self, owner, registration_id):
        with self.lock:
            registration = self.registrations.get(registration_id)
            if registration is None:
                return {'closed': True}
            if registration['owner'] != owner:
                raise ValueError('组件不属于当前用户。')
            self.registrations.pop(registration_id)
            registration['closed'] = True
            registration['cancel'].set()
            capture = registration['capture']
            capture['registrations'].discard(registration_id)
            detached = self._detach_capture_locked(registration['capture_id'], capture) if not capture['registrations'] else None
            sandbox = self.sandbox
        try:
            self.ledgers[owner].retire_app_calls(task_id=registration['task_id'], origin_call_id=registration['call_id'],
                                               registration_id=registration_id)
        finally:
            try:
                if sandbox is not None:
                    sandbox.revoke(registration_id)
            finally:
                if detached is not None and detached[1] is not None:
                    detached[1].close()
        return {'closed': True}

    def expire(self):
        self.viewers.revoke(expired=True)
        now = time.monotonic()
        with self.lock:
            registrations = [(row['owner'], key) for key, row in self.registrations.items() if row['expires'] <= now]
            captures = [(key, row) for key, row in self.captures.items() if row['expires'] <= now]
        for owner, key in registrations:
            self.close_registration(owner, key)
        for key, capture in captures:
            self._drop_capture(key, capture, expired_before=now)

    def close(self):
        with self.lock:
            self.closed = True
            registrations = [(row['owner'], key) for key, row in self.registrations.items()]
        self.viewers.revoke()
        for owner, key in registrations:
            self.close_registration(owner, key)
        with self.lock:
            clients = list(self.clients)
            self.clients.clear()
            self.captures.clear()
            sandbox = self.sandbox
        for client in clients:
            client.close()
        if sandbox is not None:
            sandbox.close()
