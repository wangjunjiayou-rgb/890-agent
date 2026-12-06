"""Latest-message edits: journal the cut before handing off one ordinary send.

The native history owner never starts a model turn. The normal service admission
and manager ledger accept the replacement only after this owner has closed.
"""
import asyncio
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import threading

from fastapi import Request

from tools.workspace_state import atomic_json
from . import configuration_execution as execution, dynamic_tool_state
from .conversation_edit_source import resolve, replace_text
from .conversation_fork import ConversationForks
from .configuration import access_mode as configuration_access_mode
from .ledger import LedgerConflictError
from . import native_skill_inputs
from .runtime import LocalAgentRuntime, RuntimeSettings
from .transport import RpcError


def _operation(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', value):
        raise ValueError('缺少有效的消息编辑操作标识。')
    return value


class ConversationEdits:
    def __init__(self, service, *, runtime_factory=LocalAgentRuntime):
        self.service, self.runtime_factory = service, runtime_factory
        self.lock = threading.RLock()
        self.busy, self.runtimes, self.reservations = set(), {}, {}
        self.closed = False

    def _path(self, owner, operation_id):
        return self.service.directory(owner) / 'conversation-edits' / (_operation(operation_id) + '.json')

    def _record(self, owner, operation_id):
        return json.loads(self._path(owner, operation_id).read_text(encoding='utf-8'))

    def _source(self, owner, cid, message_id=None):
        source = resolve(self.service, owner, cid, message_id)
        manager = self.service.manager(owner)
        if any(manager.ledger.pending_projections(task['id']) for task in manager.list_tasks(cid)):
            raise LedgerConflictError('请等待历史回复保存后再编辑消息。')
        captured = execution.validate_record(source['meta'].get('captured_configuration'))
        if not self.service.configuration_execution_host(owner).thread_history_supported(captured):
            raise ValueError('此聊天使用的原生组件尚未启用历史编辑。')
        manager._history_checkpoint(source['task'], source['meta'])
        latest = next((task for task in reversed(manager.list_tasks(cid)) if task.get('thread_id')), None)
        if latest is None or latest['thread_id'] != source['thread_id']:
            raise LedgerConflictError('聊天当前原生历史与原消息不一致，不能编辑。')
        source['captured_configuration'] = captured
        return source

    def capability(self, owner, cid):
        manager = self.service.manager(owner)
        with self.service.lock, manager._lock, self.service.conversation_lock:
            conversation = self.service.n['load_conversation'](owner, cid)
            if conversation.get('id') != cid:
                raise ValueError('聊天身份不一致。')
            pending = manager.ledger.get_history_operation(cid)
            if pending:
                record = self._record(owner, pending['operation_id'])
                if record['conversation_id'] != cid:
                    raise LedgerConflictError('历史编辑记录不属于当前聊天。')
                return {'available': False, 'reason': '此前的消息编辑尚待确认。',
                        'pending_operation': deepcopy(record['body'])}
            try:
                manager._guard(cid)
                source = self._source(owner, cid)
            except (ValueError, RuntimeError) as error:
                return {'available': False, 'reason': str(error)}
        return {'available': True, 'message_id': source['message_id'], 'turn_id': source['turn_id']}

    def _begin(self, owner, cid, body, operation):
        required = {'conversation_id', 'message_id', 'text', 'operation_id'}
        if (not isinstance(body, dict) or not required <= set(body) <= required | {'native_skill_refs', 'native_skill_text'}
                or body['conversation_id'] != cid or not isinstance(body['message_id'], str)
                or not isinstance(body['text'], str)):
            raise ValueError('消息编辑请求无效。')
        skill_refs = native_skill_inputs.normalize(body['native_skill_refs']) if 'native_skill_refs' in body else None
        skill_text = (native_skill_inputs.validate_text(body['native_skill_text'], skill_refs)
                      if 'native_skill_text' in body else None)
        key, manager = _operation(body['operation_id']), self.service.manager(owner)
        path = self._path(owner, key)
        with self.service.lock, manager._lock, self.service.conversation_lock:
            record = self._record(owner, key) if path.is_file() else None
            if record and (record['conversation_id'] != cid or record['body'] != body):
                raise LedgerConflictError('编辑操作标识已用于其他消息或内容。')
            if record and record['state'] == 'rejected':
                if manager.ledger.get_history_operation(cid) == {'operation_id': key}:
                    manager.ledger.finish_history_operation(cid, key)
                return record
            if record and record['state'] == 'accepted':
                return record
            # An accepted ledger task is authoritative even if the response or
            # final operation-journal write was lost.
            if record and any(task.get('idempotency_key') == record['request']['idempotency_key']
                              for task in manager.list_tasks(cid)):
                return record
            pending = manager.ledger.get_history_operation(cid)
            reserve = (manager.reserve_history_recovery(cid, key) if pending else manager.reserve_history(cid))
            self.reservations[operation].enter_context(reserve)
            if record is None:
                source = self._source(owner, cid, body['message_id'])
                replace_text(source, skill_text if skill_text is not None else body['text'].strip())
                _, settings = self.service._chat_configuration_state(owner, manager, cid)
                if settings is None:
                    raise ValueError('缺少当前聊天的已确认执行设置。')
                request = deepcopy(source['request'])
                request.update(conversation_id=cid, message=body['text'].strip(),
                    idempotency_key='edit-' + hashlib.sha256(key.encode('utf-8')).hexdigest(),
                    model_source='configuration', reasoning_effort_source='configuration',
                    chat_defaults_revision=settings['revision'], permission_source='configuration', queue_if_busy=False,
                    execution_mode='plan' if source['task']['mode'] == 'plan' else 'execute')
                request.pop('queue_edit', None)
                request.pop('native_skill_text', None)
                if skill_refs is not None:
                    request['native_skill_refs'] = skill_refs
                if skill_text is not None:
                    request['native_skill_text'] = skill_text
                for field in ('model', 'reasoning_effort'):
                    request.pop(field, None)
                record = {'version': 1, 'operation_id': key, 'conversation_id': cid, 'body': deepcopy(body),
                    'state': 'prepared', 'source': source, 'request': request,
                    'expected_epoch': source['meta'].get('history_epoch', 0)}
                atomic_json(path, record)
            manager.ledger.begin_history_operation(cid, key)
            return record

    def admit_request(self, owner, key, data):
        """Validate the internal handoff, including attachment-only edits."""
        record = self._record(owner, key)
        if (owner, key) not in self.busy or record['request'] != data:
            raise LedgerConflictError('消息编辑的私有提交记录不一致。')
        replace_text(record['source'], data.get('native_skill_text', data['message']))
        return not data['message']

    async def submit(self, owner, cid, body):
        key = _operation(body.get('operation_id') if isinstance(body, dict) else None)
        operation = (owner, key)
        with self.lock:
            if self.closed or operation in self.busy:
                raise LedgerConflictError('此消息编辑正在处理。')
            self._release(operation)
            self.busy.add(operation)
            self.reservations[operation] = ExitStack()
        result = None
        try:
            record = await asyncio.to_thread(self._begin, owner, cid, body, operation)
            if record['state'] == 'rejected':
                return self._public(record)
            result = await self.service.start(owner, record['request'], _history_edit=key)
            record = self._record(owner, key)
            record.update(state='accepted', task_id=result['task']['id'])
            atomic_json(self._path(owner, key), record)
            return {**self._public(record), **result}
        except Exception:
            path = self._path(owner, key)
            record = self._record(owner, key) if path.is_file() else None
            if record and record['body'] == body and record['conversation_id'] == cid:
                if result is not None:
                    # Acceptance already returned a complete receipt. Losing
                    # the bookkeeping write must not discard that real result.
                    return {**self._public(record), **result, 'state': 'accepted',
                            'message': None}
                if record['state'] in ('submitted', 'reverted', 'projected', 'accepted'):
                    return self._public(record)
                if record['state'] == 'prepared':
                    # No revert was sent. Closing must succeed before releasing
                    # the durable fence; failures retain ownership for retry.
                    self._release(operation)
                    record['state'] = 'rejected'
                    atomic_json(path, record)
                    manager = self.service.manager(owner)
                    if manager.ledger.get_history_operation(cid) == {'operation_id': key}:
                        manager.ledger.finish_history_operation(cid, key)
            raise
        finally:
            with self.lock:
                try:
                    self._release(operation)
                finally:
                    self.busy.discard(operation)

    @staticmethod
    def _public(record):
        state = record['state']
        return {'state': ('accepted' if state == 'accepted' else 'rejected' if state == 'rejected'
                          else 'reverted' if state in ('reverted', 'projected') else 'pending'),
                'operation_id': record['operation_id'], 'conversation_id': record['conversation_id'],
                'message': None if state == 'accepted' else
                    '消息编辑未执行，请重新核对后编辑。' if state == 'rejected' else
                    '历史已回退，替换消息尚待确认；再次发送将核对同一操作。' if state in ('reverted', 'projected') else
                    '历史编辑结果尚待确认；再次发送将核对同一操作，不会重复回退或发送。'}

    def _runtime(self, owner, record, operation):
        source = record['source']
        captured = execution.validate_record(source['captured_configuration'])
        authority = self.service.configuration_execution_host(owner).history_authority(captured, check_policy_on_open=True)
        if not authority.thread_history:
            raise ValueError('此聊天使用的原生组件尚未启用历史编辑。')
        manager = self.service.manager(owner)
        runtime = self.runtime_factory(RuntimeSettings(exe=manager.runtime_exe,
            code_home=Path(captured['reference']['code_home']), cwd=Path(captured['runtime_base']),
            model=captured['selection']['model'], reasoning_effort=captured['selection']['reasoning_effort'],
            base_url='', api_key='', tool_access='native_tools', captured_configuration=authority))
        with self.lock:
            if self.closed:
                raise RuntimeError('消息编辑服务已关闭。')
            self.runtimes[operation] = runtime
        runtime.start()
        return runtime

    def before_dispatch(self, owner, cid, key, request_key, prepared):
        """Only the normal service admission calls this with its prepared input."""
        operation, manager = (owner, key), self.service.manager(owner)
        record = self._record(owner, key)
        if (record['conversation_id'] != cid or record['request']['idempotency_key'] != request_key
                or operation not in self.busy or operation not in self.reservations):
            raise LedgerConflictError('消息编辑提交身份不一致。')
        if manager.ledger.get_history_operation(cid) != {'operation_id': key}:
            raise LedgerConflictError('消息编辑的持久占用已改变。')
        path = self.service.directory(owner) / 'requests' / (request_key + '.json')
        request = json.loads(path.read_text(encoding='utf-8'))
        if request['request'] != record['request'] or request['conversation_id'] != cid:
            raise LedgerConflictError('替换消息的私有准备记录不一致。')
        captured = execution.validate_record(request.get('captured_configuration'))
        original = record['source']['captured_configuration']
        identity = lambda value: {name: item for name, item in value.items() if name != 'selection'}
        resolved = self.service.manager(owner).provider_resolver(captured['provider'], captured['selection']['model'])
        source = record['source']
        if (identity(captured) != identity(original)
                or resolved.get('base_url') != source['meta'].get('base_url')
                or configuration_access_mode(captured['resolved_configuration']) != source['task']['access_mode']
                or request.get('captured_compression', record['request'].get('local_thread_store_compression', False))
                    != source['meta'].get('local_thread_store_compression', False)):
            raise LedgerConflictError('聊天执行配置已改变，尚未回退原消息；请核对原聊天配置。')
        frozen = deepcopy(prepared)
        frozen['instructions'] = source['meta']['instructions']
        text = record['request'].get('native_skill_text', record['request']['message'])
        frozen['input_items'] = replace_text(record['source'], text)
        start = record['source']['text_span'][0]
        frozen['body_span'] = [start, start + len(text)]
        frozen['body_item_index'] = source.get('body_item_index', 0)
        if 'native_skill_refs' in record['body']:
            # Only fresh service admission supplies replacement typed skills.
            # All other original input, including attachments, remains intact.
            frozen['body_item_index'] -= sum(item.get('type') == 'skill'
                for item in frozen['input_items'][:frozen['body_item_index']])
            frozen['input_items'] = [item for item in frozen['input_items'] if item.get('type') != 'skill']
            frozen['input_items'].extend(deepcopy(item) for item in prepared['input_items'] if item.get('type') == 'skill')
        # Current admission supplies model/effort. The native thread's existing
        # instructions and execution identity remain fixed across this cut.
        frozen['message'] = {**deepcopy(record['source']['message']),
            'id': 'local-user-' + request_key, 'content': record['request']['message'],
            'created_at': prepared['message']['created_at']}
        if 'native_skill_refs' in record['body']:
            frozen['message'].pop('native_skill_refs', None)
            if 'native_skill_refs' in prepared['message']:
                frozen['message']['native_skill_refs'] = deepcopy(prepared['message']['native_skill_refs'])
        frozen['message'].pop('native_skill_text', None)
        if 'native_skill_text' in record['request']:
            frozen['message']['native_skill_text'] = record['request']['native_skill_text']
        frozen['refs'] = deepcopy(record['source']['prepared']['refs'])
        request['prepared'] = frozen
        atomic_json(path, request)
        if record['state'] not in ('reverted', 'projected'):
            self._revert(owner, record, operation)
            record = self._record(owner, key)
        self._project(owner, record)
        # The durable fence remains in place. Manager/ledger hand it to exactly
        # one accepted replacement in the same SQLite transaction.
        self._release(operation)

    def _revert(self, owner, record, operation):
        source, manager = record['source'], self.service.manager(owner)
        cid, key, thread_id = record['conversation_id'], record['operation_id'], source['thread_id']
        path = self._path(owner, key)
        checkpoint = manager.ledger.get_history_checkpoint(cid)
        if checkpoint and checkpoint['operation_id'] == key:
            record['state'] = 'reverted'
            atomic_json(path, record)
            return
        if (checkpoint['epoch'] if checkpoint else 0) != record['expected_epoch']:
            raise LedgerConflictError('聊天历史版本已改变，不能继续此编辑。')
        runtime = self._runtime(owner, record, operation)
        if record['state'] == 'prepared':
            current = self._source(owner, cid, source['message_id'])
            if (any(current[field] != source[field] for field in ('message', 'input_items', 'thread_id', 'turn_id', 'text_span'))
                    or current.get('body_item_index', 0) != source.get('body_item_index', 0)):
                raise LedgerConflictError('待编辑的原消息已改变。')
            resumed = runtime.resume_thread(thread_id)
            dynamic_tool_state.read_state(resumed, thread_id=thread_id)
            turns = ConversationForks._turns(runtime, thread_id)
            target = next((index for index, turn in enumerate(turns) if turn['id'] == source['turn_id']), None)
            if target is None or any(turn.get('status') not in ('completed', 'failed', 'interrupted')
                                     for turn in turns[target:]):
                raise LedgerConflictError('原生历史缺少目标回合、仍在执行或状态不明，请刷新后核对。')
            if target + 1 < len(turns):
                complete = ConversationForks._turns(runtime, thread_id, items_view='full')
                if ([(turn['id'], turn.get('status')) for turn in complete]
                        != [(turn['id'], turn.get('status')) for turn in turns]):
                    raise LedgerConflictError('读取期间原生历史已改变，请刷新后核对。')
                for turn in complete[target + 1:]:
                    items = turn.get('items')
                    if (turn.get('itemsView') != 'full' or not isinstance(items, list)
                            or any(not isinstance(item, dict) or not isinstance(item.get('type'), str)
                                   or not item['type'] for item in items)):
                        raise LedgerConflictError('后续回合的完整输入尚未确认，不能编辑。')
                    # Codex maps opening input from the first non-compaction
                    # item. Later steering messages do not change that input.
                    opening = next((item for item in items if item['type'] != 'contextCompaction'), None)
                    if opening and opening['type'] == 'userMessage':
                        content = opening.get('content')
                        if not isinstance(content, list) or content:
                            raise LedgerConflictError('后续回合已有新输入或输入不明，不能编辑此消息。')
            record.update(state='submitted', retained_turn_ids=[turn['id'] for turn in turns[:target]])
            atomic_json(path, record)
            try:
                runtime.revert_thread(thread_id, source['turn_id'])
            except RpcError as error:
                if error.code in {-32600, -32601, -32602}:
                    # A protocol rejection proves no mutation was accepted.
                    record['state'] = 'prepared'
                    atomic_json(path, record)
                raise
        # For lost ACKs, only observe the persisted exact prefix. An unchanged
        # or mismatched history stays pending; never issue another revert.
        read = runtime.read_thread(thread_id)
        before = dynamic_tool_state.read_state(read, thread_id=thread_id)
        turns = ConversationForks._turns(runtime, thread_id)
        if ([turn['id'] for turn in turns] != record['retained_turn_ids']
                or any(turn.get('status') == 'inProgress' for turn in turns)):
            raise LedgerConflictError('历史回退结果尚未确认，未重复执行。')
        confirmed = dynamic_tool_state.read_state(runtime.resume_thread(thread_id), thread_id=thread_id)
        if confirmed != before or [turn['id'] for turn in ConversationForks._turns(runtime, thread_id)] != record['retained_turn_ids']:
            raise LedgerConflictError('历史回退后的执行状态尚未确认。')
        manager.ledger.commit_history_checkpoint(cid, {'version': 1, 'operation_id': key,
            'epoch': record['expected_epoch'] + 1, 'thread_id': thread_id,
            'runtime_home': source['captured_configuration']['reference']['code_home'],
            'before_turn_id': source['turn_id'], 'retained_turn_ids': record['retained_turn_ids'],
            'dynamic_tools_state': confirmed}, expected_epoch=record['expected_epoch'])
        record['state'] = 'reverted'
        atomic_json(path, record)

    def _project(self, owner, record):
        service, cid = self.service, record['conversation_id']
        with service.lock, service.manager(owner)._lock, service.conversation_lock:
            current = service.n['load_conversation'](owner, cid)
            original = record['source']['conversation']['messages']
            retained = original[:record['source']['message_index']]
            if current.get('id') != cid or current.get('archived') or current['messages'] not in (original, retained):
                raise LedgerConflictError('本地聊天已改变，历史同步尚待核对。')
            if current['messages'] != retained:
                removed = [item['id'] for item in current['messages'][len(retained):] if item.get('id')]
                current['edited_out_message_ids'] = list(dict.fromkeys([*current.get('edited_out_message_ids', []), *removed]))
                current['messages'] = deepcopy(retained)
                current['updated_at'] = service.n['now_ms']()
                # An edit replaces history. The ordinary save merges concurrent appends.
                atomic_json(service.n['conversation_path'](owner, cid), current)
            record['state'] = 'projected'
            atomic_json(self._path(owner, record['operation_id']), record)

    def _release(self, operation):
        runtime = self.runtimes.get(operation)
        if runtime is not None:
            runtime.close()
            self.runtimes.pop(operation, None)
        reservation = self.reservations.pop(operation, None)
        if reservation is not None:
            reservation.close()

    def close(self):
        with self.lock:
            self.closed = True
            for operation in list(self.reservations):
                if operation not in self.busy:
                    self._release(operation)
            if self.busy:
                raise RuntimeError('消息编辑仍在处理，尚不能关闭其历史所有者。')


def install_edit_routes(router, service, user, body, converted):
    @router.get('/conversations/{conversation_id}/edit-latest')
    async def capability(request: Request, conversation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.edits().capability, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/conversations/{conversation_id}/edit-latest')
    async def submit(request: Request, conversation_id: str):
        owner, data = user(request), await body(request)
        try:
            return await service.edits().submit(owner, conversation_id, data)
        except Exception as error:
            raise converted(error) from None
