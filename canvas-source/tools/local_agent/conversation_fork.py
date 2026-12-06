"""Owned native chat forks, with durable acknowledgement and projection recovery.

Forking never dispatches a task. The first explicit message uses the manager's
private binding to continue the new native root in the original owned home.
"""
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import threading

from fastapi import HTTPException, Request

from tools.workspace_state import atomic_json
from . import configuration_execution as execution, dynamic_tool_state
from . import conversation_fork_sidebar as fork_sidebar
from .conversation_edit_projection import reply_turn_binding
from .ledger import LedgerConflictError
from .runtime import LocalAgentRuntime, RuntimeSettings
from .transport import RpcError


def _key(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', value):
        raise ValueError('缺少有效的聊天分叉操作标识。')
    return value


class ConversationForks:
    def __init__(self, service, *, runtime_factory=LocalAgentRuntime):
        self.service, self.runtime_factory = service, runtime_factory
        self.lock = threading.RLock()
        self.busy, self.runtimes, self.reservations = set(), {}, {}
        self.closed = False

    def _path(self, owner, key):
        return self.service.directory(owner) / 'conversation-forks' / (_key(key) + '.json')

    def _projection_path(self, owner, conversation_id):
        name = hashlib.sha256(conversation_id.encode('utf-8')).hexdigest()
        return self.service.directory(owner) / 'fork-projections' / (name + '.json')

    def origin(self, owner, conversation_id, message_id):
        return self.origins(owner, conversation_id).get(message_id)

    def origins(self, owner, conversation_id):
        """Read private, immutable message provenance; never trust browser fields."""
        path = self._projection_path(owner, conversation_id)
        if not path.is_file():
            return {}
        index = json.loads(path.read_text(encoding='utf-8'))
        if index.get('conversation_id') != conversation_id:
            raise LedgerConflictError('聊天分叉来源记录不一致。')
        record = json.loads(self._path(owner, index['operation_id']).read_text(encoding='utf-8'))
        if record['conversation']['id'] != conversation_id:
            raise LedgerConflictError('聊天分叉来源记录不一致。')
        return record['origins']

    def _source(self, owner, conversation_id, message_id=None):
        service, manager = self.service, self.service.manager(owner)
        conversation = service.n['load_conversation'](owner, conversation_id)
        if conversation.get('archived'):
            raise ValueError('请先恢复此聊天再创建分支。')
        tasks = manager.list_tasks(conversation_id)
        if any(manager.ledger.pending_projections(item['id']) for item in tasks):
            raise LedgerConflictError('请等待历史回复保存后再创建分支。')
        task = next((task for task in reversed(tasks) if task.get('thread_id')), None)
        boundary = None
        if message_id is not None:
            conversation, boundary, original_task = self._through_reply(owner, conversation, message_id)
            if original_task is not None:
                task = original_task
        if task is not None:
            manager._require_local_runtime(task['id'])
            meta = manager.metadata(task['id'])
            record = execution.validate_record(meta.get('captured_configuration'))
        else:
            binding = manager.ledger.get_conversation_fork(conversation_id)
            if binding is None:
                raise ValueError('当前聊天尚无可分叉的原生历史。')
            record = execution.validate_record(binding['captured_configuration'])
            task = {'id': None, 'thread_id': binding['thread_id']}
            meta = {'instructions': binding['instructions']}
        if not service.configuration_execution_host(owner).thread_history_supported(record):
            raise ValueError('此聊天使用的原生组件尚未启用聊天分叉。')
        return conversation, task, meta, record, boundary

    def capability(self, owner, conversation_id):
        # Availability is per owned conversation, never a claimed global flag.
        manager = self.service.manager(owner)
        with self.service.lock, manager._lock, self.service.conversation_lock:
            self.service.n['load_conversation'](owner, conversation_id)
            try:
                manager._guard(conversation_id)
                self._source(owner, conversation_id)
            except (ValueError, RuntimeError) as error:
                return {'available': False, 'reason': str(error)}
        return {'available': True, 'latest': True, 'from_message': True}

    def _through_reply(self, owner, source, message_id):
        messages = source.get('messages', [])
        matches = [(i, m) for i, m in enumerate(messages) if m.get('id') == message_id]
        if len(matches) != 1 or matches[0][1].get('role') != 'assistant':
            raise ValueError('请选择本聊天中已完成的回复。')
        index, message = matches[0]
        if message.get('status') in {'pending', 'failed', 'interrupted'}:
            raise ValueError('请选择本聊天中已完成的回复。')
        origin = self.origin(owner, source['id'], message_id)
        task_id = origin['task_id'] if origin else message.get('local_agent_task_id')
        ledger = self.service.manager(owner).ledger
        task = ledger.get_task(task_id) if task_id else None
        if not task or task['conversation_id'] != (origin['conversation_id'] if origin else source['id']):
            raise ValueError('无法核对这条回复的原生回合。')
        thread_id, turn_id = reply_turn_binding(ledger, task_id, message_id)
        if thread_id != task.get('thread_id'):
            raise LedgerConflictError('回复与原任务的线程不一致。')
        return {**source, 'messages': messages[:index + 1]}, turn_id, None if origin else task

    def _draft(self, owner, source, captured):
        service = self.service
        family = source.get('fork_family_title') or source.get('title') or '新对话'
        titles = {item.get('title') for item in service.n['list_conversations'](owner)}
        for path in (service.directory(owner) / 'conversation-forks').glob('*.json'):
            pending = json.loads(path.read_text(encoding='utf-8'))
            if pending['state'] not in {'completed', 'rejected'}:
                titles.add(pending['conversation']['title'])
        number = 2
        while True:
            suffix = ' (' + str(number) + ')'
            title = family[:60 - len(suffix)] + suffix
            if title not in titles:
                break
            number += 1
        draft = service.n['new_conversation'](owner, title, persist=False)
        draft['fork_family_title'] = family
        draft['forked_from_conversation_id'] = source['id']
        for field in ('local_project', 'brief', 'configuration_defaults'):
            if field in source:
                draft[field] = deepcopy(source[field])
        from . import conversation_workspaces as workspaces
        workspace = workspaces.state(service, owner, source)
        workspaces.verify_workspace(service, workspace['applied'])
        draft['local_workspace'] = {**workspace, 'revision': 0, 'accepted_sequence': 0,
                                    'runtime_base': captured['runtime_base']}
        origins, messages = {}, []
        manager = service.manager(owner)
        source_origins = self.origins(owner, source['id'])
        for original in source.get('messages', []):
            if original.get('local_queue_state') in {'editing', 'consumed'}:
                continue
            message = deepcopy(original)
            task_id = message.pop('local_agent_task_id', None)
            origin = source_origins.get(message.get('id'))
            if task_id and origin is None:
                task = manager.ledger.get_task(task_id)
                if task is None or task['conversation_id'] != source['id']:
                    raise LedgerConflictError('历史回复与原任务不一致。')
                origin = {'conversation_id': source['id'], 'message_id': message.get('id'),
                          'task_id': task_id, 'artifacts': deepcopy(message.get('local_artifacts', []))}
            if origin and message.get('id'):
                origins[message['id']] = origin
                message['fork_origin'] = {key: value for key, value in origin.items() if key != 'artifacts'}
            else:
                message.pop('fork_origin', None)
            for field in ('steer_status', 'local_queue_state'):
                message.pop(field, None)
            messages.append(message)
        draft['messages'] = messages
        return draft, origins

    @staticmethod
    def _turns(runtime, thread_id, *, items_view='notLoaded'):
        turns, cursor, seen = [], None, set()
        while True:
            page = runtime.list_thread_turns(thread_id, cursor=cursor, limit=100,
                                            sort_direction='asc', items_view=items_view)
            rows = page.get('data')
            if not isinstance(rows, list) or any(not isinstance(row, dict) or not row.get('id') for row in rows):
                raise LedgerConflictError('原生历史分页回执无效。')
            turns.extend(rows)
            cursor = page.get('nextCursor')
            if cursor is None:
                break
            if not isinstance(cursor, str) or cursor in seen:
                raise LedgerConflictError('原生历史分页回执无效。')
            seen.add(cursor)
        identities = [row['id'] for row in turns]
        if len(identities) != len(set(identities)):
            raise LedgerConflictError('原生历史回合标识重复。')
        return turns

    def _runtime(self, owner, record, operation):
        service, manager = self.service, self.service.manager(owner)
        if record['source_task_id'] is not None:
            task = manager._task(record['source_task_id'])
            meta = manager.metadata(task['id'])
            source_configuration, source_thread = meta['captured_configuration'], task['thread_id']
        else:
            binding = manager.ledger.get_conversation_fork(record['source_conversation_id'])
            source_configuration, source_thread = binding['captured_configuration'], binding['thread_id']
        if source_thread != record['source_thread_id'] or source_configuration != record['source_configuration']:
            raise LedgerConflictError('原任务的执行身份已改变，未重新创建分支。')
        authority = service.configuration_execution_host(owner).history_authority(record['source_configuration'])
        if not authority.thread_history:
            raise ValueError('此聊天使用的原生组件尚未启用聊天分叉。')
        captured = record['source_configuration']
        runtime = self.runtime_factory(RuntimeSettings(exe=manager.runtime_exe,
            code_home=Path(captured['reference']['code_home']), cwd=Path(captured['runtime_base']),
            model=captured['selection']['model'], reasoning_effort=captured['selection']['reasoning_effort'],
            base_url='', api_key='', tool_access='native_tools', captured_configuration=authority))
        with self.lock:
            if self.closed:
                raise RuntimeError('聊天分叉服务已关闭。')
            self.runtimes[operation] = runtime
        runtime.start()
        return runtime

    @staticmethod
    def _public(record):
        created = bool(record.get('thread_id'))
        rejected = record['state'] == 'rejected'
        placement = record.get('sidebar_inheritance', {})
        warning = placement.get('message') if placement.get('state') == 'conflict' else None
        return {'status': 'rejected' if record['state'] == 'rejected' else 'created' if created else 'pending', 'operation_id': record['operation_id'],
                'conversation_id': record['conversation']['id'],
                'synchronization': {'status': 'not_created' if rejected else 'completed' if record['state'] == 'completed' else 'pending'},
                'sidebar_inheritance': {'status': placement.get('state', 'completed' if record['state'] == 'completed' else 'pending'),
                                        'message': warning},
                'message': '原生组件拒绝了此分叉请求，尚未创建分支。' if rejected else
                    ('聊天分支已创建；' + warning if warning else None) if record['state'] == 'completed' else
                    '分支同步尚未完成，请核对此操作状态；不会重复创建或发送消息。'}

    def _close_runtime(self, operation):
        runtime = self.runtimes.get(operation)
        if runtime is not None:
            runtime.close()
            self.runtimes.pop(operation, None)

    def _release(self, operation):
        # A failed native close retains both reservations for the same-key retry.
        self._close_runtime(operation)
        reservation = self.reservations.pop(operation, None)
        if reservation is not None:
            reservation.close()

    def create(self, owner, conversation_id, data):
        if not isinstance(data, dict) or set(data) not in ({'idempotency_key'}, {'idempotency_key', 'source_message_id'}):
            raise ValueError('聊天分叉请求无效。')
        message_id = data.get('source_message_id')
        if 'source_message_id' in data and (not isinstance(message_id, str) or not 0 < len(message_id) <= 220):
            raise ValueError('聊天分叉回复标识无效。')
        key = _key(data['idempotency_key'])
        operation, path = (owner, key), self._path(owner, key)
        manager = self.service.manager(owner)
        with self.lock:
            if self.closed or operation in self.busy:
                raise LedgerConflictError('此聊天分叉操作正在处理。')
            # Retain failed cleanup ownership; never launch another process over it.
            self._release(operation)
            self.busy.add(operation)
            self.reservations[operation] = ExitStack()
        native_closed = False
        try:
            try:
                result, publication = self._create(owner, conversation_id, key, operation, path, manager, message_id)
            finally:
                # Binding is durable before publication. Close its native owner
                # and input leases, but keep both chats reserved while publishing.
                with self.lock:
                    self._close_runtime(operation)
                    native_closed = True
            return self._publish(owner, path, publication) if publication is not None else result
        except Exception:
            if not native_closed:
                raise
            # An acknowledged fork remains a real result even when local
            # synchronization needs retry. Never turn this into another fork.
            record = json.loads(path.read_text(encoding='utf-8')) if path.is_file() else None
            if (record and record['source_conversation_id'] == conversation_id
                    and record['state'] in {'created', 'bound'}):
                return self._public(record)
            raise
        finally:
            with self.lock:
                try:
                    if native_closed:
                        self._release(operation)
                finally:
                    self.busy.discard(operation)

    def _create(self, owner, conversation_id, key, operation, path, manager, message_id):
        service = self.service
        record = json.loads(path.read_text(encoding='utf-8')) if path.is_file() else None
        if record and (record['source_conversation_id'] != conversation_id or record.get('source_message_id') != message_id):
            raise LedgerConflictError('操作标识已属于另一条聊天分叉。')
        if record and record['state'] in {'completed', 'submitted', 'unknown', 'rejected'}:
            if record['state'] == 'completed':
                try:
                    service.n['load_conversation'](owner, record['conversation']['id'])
                except HTTPException as error:
                    if error.status_code != 404:
                        raise
                    result = self._public(record)
                    result.update(synchronization={'status': 'unavailable'},
                                  message='此操作创建的聊天已被删除，不会重复创建。')
                    return result, None
            return self._public(record), None
        if record and record.get('thread_id'):
            binding = manager.ledger.get_conversation_fork(record['conversation']['id'])
            if binding is not None:
                expected = self._binding(record, binding['dynamic_tools_state'])
                if binding != expected:
                    raise LedgerConflictError('分支的持久绑定与原操作不一致。')
                # The child may already have new turns. Its durable initial
                # binding, not the changing live thread, proves this operation.
                self.reservations[operation].enter_context(manager.reserve_history(conversation_id))
                self.reservations[operation].enter_context(manager.reserve_history(record['conversation']['id']))
                return None, record
        self.reservations[operation].enter_context(manager.reserve_history(conversation_id))
        if record is None:
            with service.lock, manager._lock, service.conversation_lock:
                source, task, meta, captured, boundary_turn = self._source(owner, conversation_id, message_id)
                draft, origins = self._draft(owner, source, captured)
                managed = (service.worktrees().capture_fork(owner, source, draft, key)
                    if source.get('managed_worktree_binding') is not None else None)
                from .conversation_fork_terminals import capture_workspace
                derived = deepcopy(captured)
                derived['source_context']['conversation_id'] = draft['id']
                existing = manager.ledger.get_conversation_fork(conversation_id)
                record = {'version': 1, 'operation_id': key, 'state': 'prepared',
                    'source_conversation_id': conversation_id, 'source_task_id': task['id'],
                    'source_thread_id': task['thread_id'], 'source_configuration': captured,
                    'captured_configuration': execution.validate_record(derived),
                    'home_conversation_id': existing['home_conversation_id'] if existing else conversation_id,
                    'instructions': meta['instructions'], 'conversation': draft, 'origins': origins,
                    'terminal_workspace': capture_workspace(service, owner, source),
                    'sidebar_inheritance': fork_sidebar.capture(service, owner, source)}
                if managed is not None:
                    record['managed_worktree'] = managed
                if message_id is not None:
                    record.update(source_message_id=message_id, through_turn_id=boundary_turn)
                atomic_json(path, record)
        self.reservations[operation].enter_context(manager.reserve_history(record['conversation']['id']))
        runtime = self._runtime(owner, record, operation)
        if record['state'] == 'prepared':
            source = runtime.read_thread(record['source_thread_id'])['thread']
            if source.get('id') != record['source_thread_id']:
                raise LedgerConflictError('原生历史回执与源聊天不一致。')
            if source.get('parentThreadId') is not None:
                raise ValueError('请从主聊天创建分支。')
            turns = self._turns(runtime, record['source_thread_id'])
            if any(turn.get('status') == 'inProgress' for turn in turns):
                raise LedgerConflictError('原生回合仍在执行，尚未创建分支。')
            turn_ids = [turn['id'] for turn in turns]
            boundary = record.get('through_turn_id')
            if boundary is not None:
                if boundary not in turn_ids:
                    raise LedgerConflictError('所选回复的回合不在源线程中，未创建分支。')
                turn_ids = turn_ids[:turn_ids.index(boundary) + 1]
            record.update(state='submitted', source_turn_ids=turn_ids)
            atomic_json(path, record)
            try:
                result = runtime.fork_thread(record['source_thread_id'], **({'last_turn_id': boundary} if boundary is not None else {}))
            except Exception as error:
                record['state'] = ('rejected' if isinstance(error, RpcError)
                                   and error.code in {-32600, -32601, -32602} else 'unknown')
                atomic_json(path, record)
                return self._public(record), None
            record.update(state='created', thread_id=result['thread']['id'])
            atomic_json(path, record)
        read = runtime.read_thread(record['thread_id'])
        thread = read['thread']
        if (thread.get('forkedFromId') != record['source_thread_id']
                or thread.get('parentThreadId') is not None
                or thread.get('id') == record['source_thread_id']):
            raise LedgerConflictError('原生分叉来源尚未得到有效确认。')
        turns = self._turns(runtime, record['thread_id'])
        if [turn['id'] for turn in turns] != record['source_turn_ids']:
            raise LedgerConflictError('分叉历史与已确认的源历史不一致。')
        state = dynamic_tool_state.read_state(read, thread_id=record['thread_id'])
        if state['revision'] != 0:
            raise LedgerConflictError('分叉初始工具状态尚未得到有效确认。')
        binding = self._binding(record, state)
        manager.ledger.bind_conversation_fork(record['conversation']['id'], binding)
        record['state'] = 'bound'
        atomic_json(path, record)
        return None, record

    @staticmethod
    def _binding(record, state):
        binding = {field: deepcopy(record[field]) for field in ('version', 'source_conversation_id',
            'home_conversation_id', 'captured_configuration', 'thread_id', 'instructions')}
        binding['dynamic_tools_state'] = state
        return binding

    def _publish(self, owner, path, record):
        from .sidebar_actions import _locked
        service = self.service
        with _locked(service, owner):
            destination = record['conversation']['id']
            try:
                service.n['load_conversation'](owner, destination)
                exists = True
            except HTTPException as error:
                if error.status_code != 404:
                    raise
                if record.get('publication') == 'published':
                    result = self._public(record)
                    result.update(synchronization={'status': 'unavailable'},
                                  message='此操作创建的聊天已缺失，不会重复创建。')
                    return result
                if record.get('publication') == 'writing':
                    raise LedgerConflictError('分支发布结果未确认，未重新创建缺失的聊天。') from None
                exists = False
            if record.get('managed_worktree') is not None:
                service.worktrees().verify_fork_source(owner, record)
            fork_sidebar.prepare(service, owner, path, record)
            seed = service._chat_configuration_path(owner, destination)
            if not seed.exists():
                atomic_json(seed, {'conversation_id': destination, 'record': record['captured_configuration']})
            atomic_json(self._projection_path(owner, destination),
                        {'conversation_id': destination, 'operation_id': record['operation_id']})
            if not exists:
                record['publication'] = 'writing'
                atomic_json(path, record)
                try:
                    service.n['save_conversation'](owner, record['conversation'])
                except Exception:
                    # Under the same conversation lock, distinguish a write that
                    # failed before persistence from one whose acknowledgement failed.
                    try:
                        service.n['load_conversation'](owner, destination)
                    except HTTPException as missing:
                        if missing.status_code != 404:
                            raise
                        record['publication'] = 'not_started'
                    else:
                        record['publication'] = 'published'
                    atomic_json(path, record)
                    raise
            record['publication'] = 'published'
            atomic_json(path, record)
            if record.get('managed_worktree') is not None:
                service.worktrees().publish_fork(owner, record)
            try:
                fork_sidebar.apply(service, owner, path, record)
            except LedgerConflictError:
                if record.get('sidebar_inheritance', {}).get('state') != 'conflict':
                    raise
                # The child is durable and usable. A separately persisted sidebar
                # conflict must not leave an already-created branch pending forever.
            record['state'] = 'completed'
            atomic_json(path, record)
        return self._public(record)

    def inherit_terminals(self, owner, conversation_id, operation_id, data):
        from .conversation_fork_terminals import inherit
        key = _key(operation_id)
        operation = (owner, key)
        with self.lock:
            if self.closed or operation in self.busy:
                raise LedgerConflictError('此聊天分叉操作正在处理。')
            self._release(operation)
            self.busy.add(operation)
        try:
            return inherit(self, owner, conversation_id, key, data)
        finally:
            with self.lock:
                self.busy.discard(operation)

    def close(self):
        with self.lock:
            self.closed = True
            if self.busy:
                raise RuntimeError('聊天分叉操作尚未结束，请稍后重试关闭。')
            for operation in list(self.reservations):
                self._release(operation)


def install_fork_routes(router, service, user, body, converted):
    import asyncio

    @router.get('/conversations/{conversation_id}/fork')
    async def capability(request: Request, conversation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.forks().capability, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/conversations/{conversation_id}/fork')
    async def create(request: Request, conversation_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.forks().create, owner, conversation_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/conversations/{conversation_id}/fork/{operation_id}/terminals')
    async def inherit_terminals(request: Request, conversation_id: str, operation_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.forks().inherit_terminals, owner, conversation_id, operation_id, data)
        except Exception as error:
            raise converted(error) from None
