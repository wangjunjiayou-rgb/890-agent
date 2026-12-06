"""Private request routing for an already admitted retained side owner."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import threading
from uuid import uuid4

from .ledger import LedgerConflictError
from .manager import redact_diagnostic


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


class SideConversationRequests:
    def _request(self, entry, owner, event):
        if (event.get('method') == 'workbench/hooks/mcpCall' and (event.get('params') or {}).get('builtin') is True):
            self._hook_request(entry, owner, event)
            return
        entry.target.validate()
        params = event['params']
        if event['method'] == 'workbench/hooks/mcpCall':
            self._hook_request(entry, owner, event)
            return
        if event['method'] == 'item/tool/call':
            self._tool(entry, event)
            return
        identity = uuid4().hex
        if event['method'] == 'item/tool/requestUserInput':
            request = dict(id=identity, kind='question', questions=deepcopy(params.get('questions', [])),
                           title='助手需要你的回复')
        else:
            request = dict(id=identity, kind='approval', title='批准本次操作',
                           reason=params.get('reason') or '该操作需要额外权限。')
            for name in ('command', 'cwd', 'permissions', 'grantRoot'):
                if name in params:
                    request[name] = deepcopy(params[name])
        request.update(native_id=event['id'], turn_id=params['turnId'], status='pending')
        with entry.lock:
            value = deepcopy(entry.row['data']['projection'])
            value['requests'].append(redact_diagnostic(request))
            entry.update(projection=value)

    def _bind_hook_mcp(self, entry, owner, runtime, child):
        if not callable(getattr(runtime, 'bind_hook_mcp', None)):
            if getattr(runtime.settings.captured_configuration, 'hook_mcp_authority', None) is not None:
                raise LedgerConflictError('运行组件无法绑定已选配置中的 Hook 工具。')
            return False
        def validate():
            entry.target.validate()
            if entry.owner is not owner or entry.runtime is not runtime or entry.stop.is_set():
                raise LedgerConflictError('助手 Hook 所有者已释放。')
        return runtime.bind_hook_mcp(entry.broker, thread_id=child, operation_id=entry.row['id'],
            observer=owner._hook_observer, validate=validate)

    def _hook_request(self, entry, owner, event):
        from .builtin_browser_hooks import cleanup_lock
        budget = entry.runtime.builtin_hook_budget(event['id'])
        with cleanup_lock(entry.lock, None if budget is None else budget[1]):
            if entry.stop.is_set() or entry.owner is not owner:
                return
            worker = threading.Thread(target=self._call_hook_mcp, args=(entry, owner, event['id'], budget),
                                      daemon=True, name='890-environment-hook')
            if budget is None:
                entry.tool_workers.add(worker)
            try:
                worker.start()
            except BaseException:
                if budget is None:
                    entry.tool_workers.discard(worker)
                raise

    def _call_builtin_hook(self, entry, owner, request_id, budget):
        from .builtin_browser_hooks import cleanup_lock
        result = None
        try:
            entry.broker._validate_builtin_owner(budget[1])
            with cleanup_lock(entry.lock, budget[1]):
                if entry.stop.is_set() or entry.owner is not owner:
                    raise LedgerConflictError('Builtin assistant owner was replaced.')
            result = owner.execute_hook_mcp(request_id, cancel_event=entry.cancel,
                reserve=None, finish=None, builtin_request=budget)
        except Exception:
            pass
        finally:
            try:
                if entry.owner is owner and not entry.stop.is_set():
                    entry.broker._validate_builtin_owner(budget[1])
                    owner.complete_hook_mcp(request_id, result, builtin_request=budget)
            except Exception:
                pass

    def _call_hook_mcp(self, entry, owner, request_id, builtin_request=None):
        if builtin_request is not None:
            return self._call_builtin_hook(entry, owner, request_id, builtin_request)
        worker = threading.current_thread()
        keys, result = [], None
        def reserve(value):
            entry.target.validate()
            key = _digest((value['event_run_id'], value['handler_key']))
            turn = owner.snapshot()['turn_id']
            with entry.lock:
                if entry.stop.is_set() or entry.owner is not owner or worker not in entry.tool_workers:
                    raise LedgerConflictError('助手 Hook 所有者已释放。')
                proof = entry.row['data']['proof']
                value = {**value, 'owner_turn_id':turn, **{name:proof[name] for name in ('owner_instance_id','generation','lease_id')},
                         'configuration_descriptor_sha256':proof['configuration_descriptor_sha256']}
                def live_claim(item, native_id):
                    return (item.get('owner_turn_id') == turn and entry.runtime.hook_mcp_claim_live(native_id,
                        thread_id=item['thread_id'], operation_id=item['operation_id'], observer=owner._hook_observer,
                        event_run_id=item['event_run_id'], handler_key=item['handler_key']))
                if not live_claim(value, request_id):
                    raise LedgerConflictError('助手 Hook 请求已失效。')
                live = {k for k,(w,rid) in entry.hook_active.items() if w in entry.tool_workers
                        and live_claim(entry.row['data']['hook_mcp'][k], rid)}
                entry.row = entry.journal.reserve_hook_mcp(entry.row['id'], entry.row['revision'], key, value, live)
                entry.hook_active[key] = (worker, request_id)
                keys.append(key)
        def finish(value, state):
            key = _digest((value['event_run_id'], value['handler_key']))
            with entry.lock:
                hooks = deepcopy(entry.row['data']['hook_mcp'])
                old = hooks[key]
                if key not in keys or old['state'] != 'submitted':
                    raise LedgerConflictError('助手 Hook 日志无法确认。')
                hooks[key] = {**old, 'state': state if state == 'completed' or value.get('known_unsent') is True else 'unknown',
                              'outcome':state, 'known_unsent':value.get('known_unsent') is True}
                entry.update(hook_mcp=hooks)
        try:
            with entry.target.lease():
                result = owner.execute_hook_mcp(request_id, cancel_event=entry.cancel, reserve=reserve, finish=finish)
        except Exception:
            pass  # A failed durable finish leaves submitted evidence; never re-submit.
        finally:
            try:
                if entry.owner is owner and not entry.stop.is_set():
                    owner.complete_hook_mcp(request_id, result)
            except Exception:
                pass  # Late native replies cannot replace a retired owner or erase evidence.
            with entry.lock:
                for key in keys:
                    if entry.hook_active.get(key, (None,))[0] is worker:
                        entry.hook_active.pop(key)
                entry.tool_workers.discard(worker)
            owner.settle()

    def _tool(self, entry, event):
        params = event['params']
        name, arguments = params.get('tool'), params.get('arguments')
        if isinstance(arguments, str):
            arguments = json.loads(arguments)
        if not isinstance(name, str) or not isinstance(arguments, dict):
            entry.owner.respond(event['id'], lambda runtime, _: runtime.reject_request(event['id']))
            return
        call_id = str(params['turnId']) + ':' + str(params.get('callId', event['id']))
        with entry.lock:
            tools = deepcopy(entry.row['data']['tools'])
            previous = tools.get(call_id)
            uncertain = any(item['name'] == name and item['arguments'] == arguments and
                            item['state'] in ('submitted', 'unknown') for item in tools.values())
            if previous or uncertain:
                result = (previous or {}).get('result') or dict(success=False, message='原工具调用结果尚未确认，未重复执行。')
                self._tool_response(entry, event['id'], result)
                return
            tools[call_id] = dict(name=name, arguments=arguments, state='submitted', result=None)
            value = deepcopy(entry.row['data']['projection'])
            value['tools'].append(dict(id=call_id, name=name, kind='tool', status='running', output=''))
            entry.update(tools=tools, projection=value)
            worker = threading.Thread(target=self._call_tool, args=(entry, event, call_id), daemon=True,
                                      name='890-environment-tool')
            entry.tool_workers.add(worker)
            worker.start()

    @staticmethod
    def _tool_response(entry, request_id, result):
        content = result.get('contentItems') or [dict(type='inputText', text=item['text'])
            for item in result.get('content', []) if item.get('type') == 'text' and isinstance(item.get('text'), str)]
        content = content or [dict(type='inputText', text=json.dumps(result, ensure_ascii=False))]
        entry.owner.respond(request_id, lambda runtime, _: runtime.complete_tool_call(request_id, content,
            success=bool(result.get('success', True))))

    def _call_tool(self, entry, event, call_id):
        entry.current_tool.id = call_id
        try:
            entry.target.validate()
            if entry.cancel.is_set():
                raise InterruptedError()
            tool = deepcopy(entry.row['data']['tools'][call_id])
            browser_context = None
            if tool['name'] == '890_browser':
                owner, runtime = entry.owner, entry.runtime
                thread, turn = event['params'].get('threadId'), event['params'].get('turnId')
                def browser_owner():
                    entry.target.validate()
                    # Owner events journal under owner -> entry; keep that same
                    # order while checking the live browser authority atomically.
                    with owner._lock, entry.lock:
                        state = owner.snapshot()
                        if (entry.stop.is_set() or entry.owner is not owner or entry.runtime is not runtime
                                or state['child_id'] != thread or state['turn_id'] != turn
                                or state['state'] != 'running' or state['phase'] != 'turn_running'):
                            raise LedgerConflictError('Browser assistant owner is no longer active.')
                browser_context = runtime.builtin_browser_tool_context(event['id'], entry.broker, validate=browser_owner)
            options = {'browser_context': browser_context} if browser_context is not None else {}
            if tool['name'].startswith('890_mcp_') and hasattr(entry, 'mcp_questions'):
                from . import side_mcp_questions
                options['request_elicitation'] = side_mcp_questions.handler(entry, event, call_id)
            result = entry.broker.call(tool['name'], tool['arguments'], **options)
            if not isinstance(result, dict):
                result = {'result': result}
            state = ('unknown' if (result.get('error') or {}).get('outcome_unknown') is True else
                     'failed' if result.get('success') is False else 'completed')
            if state == 'completed' and result.get('success', True):
                entry.broker.confirm_delivery(result)
        except Exception:
            result, state = dict(success=False, message='工具执行结果尚未确认，未自动重试。'), 'unknown'
        finally:
            with entry.lock:
                tools = deepcopy(entry.row['data']['tools'])
                tools[call_id].update(state=state, result=result)
                value = deepcopy(entry.row['data']['projection'])
                for item in value['tools']:
                    if item['id'] == call_id:
                        item.update(status=state, output=redact_diagnostic(json.dumps(result, ensure_ascii=False))[-65536:])
                entry.update(tools=tools, projection=value)
            if not entry.cancel.is_set():
                try:
                    self._tool_response(entry, event['id'], result)
                except Exception:
                    pass  # Persist the actual tool result even when the child already ended.
            with entry.lock:
                entry.tool_workers.discard(threading.current_thread())
            entry.owner.settle()

    def _remote_task(self, entry, remote_id):
        call_id = getattr(entry.current_tool, 'id', None)
        with entry.lock:
            tools = deepcopy(entry.row['data']['tools'])
            if call_id not in tools or not isinstance(remote_id, str):
                raise LedgerConflictError('远端工具任务缺少原调用身份。')
            tools[call_id]['remote_task_id'] = remote_id
            entry.update(tools=tools)

    def _resolve_tool(self, entry, call_id, state, result, output_paths=()):
        with entry.lock:
            tools = deepcopy(entry.row['data']['tools'])
            if call_id not in tools or state not in ('completed', 'failed') or not isinstance(result, dict):
                raise LedgerConflictError('工具核实结果不属于此助手。')
            tools[call_id].update(state=state, result=result)
            entry.update(tools=tools)
        entry.owner.settle()

    def _host_approval(self, entry, kind, payload):
        identity, answered = uuid4().hex, threading.Event()
        request = dict(id=identity, kind='approval', title=payload.get('title') or '批准本次工具操作',
                       reason=payload.get('reason') or str(kind), status='pending', host=True)
        if kind == 'host_artifact_delivery':
            path = payload.get('path')
            parameters = payload.get('parameters')
            if isinstance(path, str) and path and isinstance(parameters, dict) and parameters.get('文件') == path:
                file = {'name': Path(path).name, 'path': path}
                size = parameters.get('大小（字节）')
                if type(size) is int and size >= 0:
                    file['size_bytes'] = size
                request['file'] = file
        for name in ('command', 'cwd', 'permissions'):
            if name in payload:
                request[name] = deepcopy(payload[name])
        with entry.lock:
            entry.host_approvals[identity] = dict(event=answered, decision=None)
            value = deepcopy(entry.row['data']['projection'])
            value['requests'].append(redact_diagnostic(request))
            entry.update(projection=value)
        try:
            from .broker import hook_approval_expired
            while not answered.wait(.2):
                if entry.cancel.is_set() or hook_approval_expired():
                    return False
                entry.target.validate()
            return entry.host_approvals[identity]['decision'] == 'accept'
        finally:
            with entry.lock:
                value = deepcopy(entry.row['data']['projection'])
                value['requests'] = [item for item in value['requests'] if item['id'] != identity]
                entry.host_approvals.pop(identity, None)
                entry.update(projection=value)

    def _validate_answer(self, entry, data):
        with entry.lock:
            request = next((item for item in entry.row['data']['projection']['requests']
                            if item['id'] == data['response_id']), None)
            if request is None or request['status'] != 'pending' or entry.cancel.is_set() or entry.stop.is_set():
                raise LedgerConflictError('此问题或批准请求已结束。')
            if request['kind'] == 'mcp_elicitation':
                from . import side_mcp_questions
                side_mcp_questions.validate(entry, data, request)
            elif 'version' in data:
                raise ValueError('该侧聊回复不接受 MCP 询问版本。')
            elif request['kind'] == 'approval':
                if data.get('decision') not in ('accept', 'decline') or 'answers' in data:
                    raise ValueError('请选择允许本次操作或拒绝。')
            else:
                ids = {question['id'] for question in request['questions']}
                answers = data.get('answers')
                if (not isinstance(answers, dict) or set(answers) != ids or any(
                        not isinstance(items, list) or not items or any(not isinstance(item, str) or not item.strip()
                        for item in items) for items in answers.values())):
                    raise ValueError('请完整回答当前问题。')
            return deepcopy(request)

    def _answer(self, entry, data):
        with entry.lock:
            request = self._validate_answer(entry, data)
            value = deepcopy(entry.row['data']['projection'])
            request = next(item for item in value['requests'] if item['id'] == data['response_id'])
            request['status'] = 'submitted'
            entry.update(projection=value)
            if request['kind'] == 'mcp_elicitation':
                pending = entry.mcp_questions[request['id']]
                pending.answer = deepcopy(data['answers'])
                pending.ready.set()
                return
        if request.get('host'):
            pending = entry.host_approvals[request['id']]
            pending['decision'] = data['decision']
            pending['event'].set()
        elif request['kind'] == 'approval':
            entry.owner.respond(request['native_id'], lambda runtime, _: runtime.answer_approval(request['native_id'], data['decision']))
        else:
            entry.owner.respond(request['native_id'], lambda runtime, _: runtime.answer_question(request['native_id'], data['answers']))

