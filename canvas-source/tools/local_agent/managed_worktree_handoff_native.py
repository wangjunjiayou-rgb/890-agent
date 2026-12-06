"""Dedicated cross-workspace fork, retaining the standard private fork lineage.

No public cwd override. The only caller owns a completed Git handoff and both
durable history fences; ordinary ConversationForks keeps its original contract.
"""
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from fastapi import HTTPException
from tools.workspace_state import atomic_json
from tools.local_agent import configuration_execution as execution, dynamic_tool_state
from tools.local_agent import configuration_layers as layers, conversation_workspaces as workspaces
from tools.local_agent.conversation_fork import ConversationForks
from tools.local_agent.file_open_with import _directory_identity
from tools.local_agent.ledger import LedgerConflictError
from tools.local_agent.runtime import LocalAgentRuntime, RuntimeSettings
from tools.local_agent.sidebar_actions import _locked
from tools.local_agent.transport import RpcError
from .managed_worktree_handoff_git import GitHandoff, _hash


class HandoffForks(ConversationForks):
    def __init__(self, handoffs, *, runtime_factory=LocalAgentRuntime):
        super().__init__(handoffs.service, runtime_factory=runtime_factory)
        self.handoffs = handoffs

    @staticmethod
    def key(operation):
        return 'handoff-' + hashlib.sha256(operation.encode('utf-8')).hexdigest()

    def _target(self, owner, operation):
        handoffs, service = self.handoffs, self.service
        journal = handoffs.journal(owner)._read(operation)
        receipt = journal['stages']['git']['receipt']
        if journal['stages']['git']['state'] != 'completed' or receipt is None:
            raise LedgerConflictError('Git 交接尚无完成回执，不能准备原生分支。')
        return self._target_receipt(owner, operation, receipt)

    def _target_receipt(self, owner, operation, receipt):
        service = self.service
        journal = self.handoffs.journal(owner)._read(operation)
        expected = hashlib.sha256(('handoff-git\0' + operation).encode()).hexdigest()[:32]
        if receipt != {'completed': True, 'operation_id': expected}:
            raise LedgerConflictError('Git 回执不属于此交接操作。')
        path = service.directory(owner) / 'worktree-handoff-targets' / (operation + '.json')
        target = json.loads(path.read_text(encoding='utf-8'))
        git = GitHandoff(service.directory(owner) / 'worktree-handoff-git', lambda: None)
        moved = git.read(receipt['operation_id'])
        if (moved['state'] != 'completed' or moved['plan'] != target['git_plan']
                or target['source_project_id'] != journal['plan']['source_project_id']
                or target['source_execution_project'] != journal['plan']['source']['execution']):
            raise LedgerConflictError('原生交接缺少一致的 Git 完成证明。')
        plan = target['git_plan']
        for side in ('source', 'target'):
            facts = plan[side]
            if (list(_directory_identity(Path(facts['root']))) != facts['root_identity']
                    or list(_directory_identity(Path(facts['cwd']))) != facts['cwd_identity']
                    or list(_directory_identity(Path(facts['common']['path']))) != facts['common']['identity']):
                raise LedgerConflictError('交接目录已被替换。')
        project = service.project_store(owner).get(target['target_execution_project']['id'])
        if project != target['target_execution_project'] or project['path'] != plan['target']['cwd']:
            raise LedgerConflictError('交接目标项目或托管目录已改变。')
        return journal, target, moved

    def prepare(self, owner, operation):
        service, manager = self.service, self.service.manager(owner)
        key, path = self.key(operation), self._path(owner, self.key(operation))
        with _locked(service, owner):
            self.handoffs._verify_fence(owner, operation)
            if path.exists():
                record = json.loads(path.read_text(encoding='utf-8'))
                self.authority(owner, operation, record['conversation']['id'])
                return record
            journal, target, moved = self._target(owner, operation)
            source, task, meta, captured, _boundary = self._source(owner, journal['source_conversation_id'])
            draft, origins = self._draft(owner, source, captured)
            selected = workspaces.project_workspace(service, owner, target['target_execution_project'])
            # Fixed MDt/C8t is slice(1): keep explicitly granted additional
            # roots, without adding the old first root to target permissions.
            old = workspaces.state(service, owner, source)['applied']
            selected['roots'] = [selected['roots'][0]]
            for root in old['roots'][1:]:
                if root not in selected['roots']:
                    selected['roots'].append(deepcopy(root))
            workspaces.verify_workspace(service, selected)
            context = layers.execution_context(service, owner, draft['id'], selected['cwd'],
                selected['project_id'], profile=captured['profile'])
            draft['local_workspace'] = {'version': 1, 'revision': 0, 'project': selected['project_id'],
                'applied': selected, 'pending': None, 'runtime_base': captured['runtime_base'], 'accepted_sequence': 0}
            draft['title'] = source.get('title') or draft['title']
            # A handoff is the same conversation view in a new native thread.
            draft.pop('fork_family_title', None)
            derived = deepcopy(captured)
            derived['source_context']['conversation_id'] = draft['id']
            existing = manager.ledger.get_conversation_fork(source['id'])
            authority = {'owner': owner, 'operation_id': operation, 'source_conversation_id': source['id'],
                'target_conversation_id': draft['id'], 'source_configuration': captured,
                'workspace': selected, 'execution_context': context}
            record = {'version': 1, 'operation_id': key, 'state': 'prepared',
                'source_conversation_id': source['id'], 'source_task_id': task['id'],
                'source_thread_id': task['thread_id'], 'source_configuration': captured,
                'captured_configuration': execution.validate_record(derived),
                'home_conversation_id': existing['home_conversation_id'] if existing else source['id'],
                'instructions': meta['instructions'], 'conversation': draft, 'origins': origins,
                'terminal_workspace': None, 'handoff_operation_id': operation,
                'handoff_target': target, 'handoff_git_sha256': _hash(moved), 'handoff_authority': authority}
            self.handoffs.prepare_target_binding(owner, operation, record)
            from .managed_worktree_handoff_metadata import capture
            record['handoff_metadata'] = capture(service, owner, source, record['conversation'])
            authority['authority_revision'] = _hash({'authority': authority, 'conversation': record['conversation'],
                'git_sha256': record['handoff_git_sha256'], 'source_thread_id': record['source_thread_id'],
                'target': target})
            manager.ledger.begin_history_operation(draft['id'], operation)
            atomic_json(path, record)
            return deepcopy(record)

    def authority(self, owner, operation, child):
        """Fresh owner proof; no phase hash or public path can create authority."""
        service, manager = self.service, self.service.manager(owner)
        with _locked(service, owner):
            path = self._path(owner, self.key(operation))
            record = json.loads(path.read_text(encoding='utf-8'))
            if (record.get('handoff_operation_id') != operation or record['conversation']['id'] != child
                    or record['operation_id'] != self.key(operation)):
                raise LedgerConflictError('原生交接目标身份不匹配。')
            journal, target, moved = self._target(owner, operation)
            if record['handoff_target'] != target or record['handoff_git_sha256'] != _hash(moved):
                raise LedgerConflictError('原生交接的 Git 完成证据已改变。')
            if record.get('publication') != 'published':
                self.handoffs._verify_fence(owner, operation)
                if manager.ledger.get_history_operation(child) != {'operation_id': operation}:
                    raise LedgerConflictError('子聊天没有对应的交接预约。')
            else:
                binding = manager.ledger.get_conversation_fork(child)
                if binding is None or binding != self._binding(record, binding['dynamic_tools_state']):
                    raise LedgerConflictError('已发布交接缺少原生持久绑定。')
            if record['source_task_id'] is not None:
                task = manager._task(record['source_task_id'])
                current = manager.metadata(task['id'])['captured_configuration']
                thread = task['thread_id']
            else:
                prior = manager.ledger.get_conversation_fork(record['source_conversation_id'])
                current, thread = prior['captured_configuration'], prior['thread_id']
            if current != record['source_configuration'] or thread != record['source_thread_id']:
                raise LedgerConflictError('交接源原生配置或线程已改变。')
            authority = record['handoff_authority']
            content = {key: value for key, value in authority.items() if key != 'authority_revision'}
            if (content != {'owner': owner, 'operation_id': operation,
                    'source_conversation_id': record['source_conversation_id'], 'target_conversation_id': child,
                    'source_configuration': record['source_configuration'],
                    'workspace': record['conversation']['local_workspace']['applied'],
                    'execution_context': authority['execution_context']}
                    or authority['authority_revision'] != _hash({'authority': content,
                        'conversation': record['conversation'], 'git_sha256': record['handoff_git_sha256'],
                        'source_thread_id': record['source_thread_id'], 'target': target})):
                raise LedgerConflictError('交接工作区证明已改变。')
            workspaces.verify_workspace(service, authority['workspace'])
            layers.verify_execution_context(service, owner, authority['execution_context'], child, authority['workspace']['cwd'])
            layers.verify_grants(service, owner, authority['execution_context'])
            if authority['execution_context'].get('profile') != record['source_configuration']['profile']:
                raise LedgerConflictError('交接配置 profile 不匹配。')
            return deepcopy(authority)

    def _runtime(self, owner, record, operation):
        service, manager = self.service, self.service.manager(owner)
        captured = record['source_configuration']
        authority = service.configuration_execution_host(owner).handoff_history_authority(
            captured, record['handoff_operation_id'], record['conversation']['id'])
        runtime = self.runtime_factory(RuntimeSettings(exe=manager.runtime_exe,
            code_home=Path(captured['reference']['code_home']), cwd=Path(captured['runtime_base']),
            model=captured['selection']['model'], reasoning_effort=captured['selection']['reasoning_effort'],
            base_url='', api_key='', tool_access='native_tools', captured_configuration=authority))
        with self.lock:
            if self.closed:
                raise RuntimeError('交接服务已关闭。')
            self.runtimes[operation] = runtime
        runtime.start()
        return runtime

    def _create(self, owner, conversation_id, key, operation, path, manager, message_id):
        if message_id is not None:
            raise ValueError('工作树交接需要当前聊天的完整历史。')
        record = json.loads(path.read_text(encoding='utf-8'))
        if record['source_conversation_id'] != conversation_id or record['operation_id'] != key:
            raise LedgerConflictError('交接分支不属于此源聊天。')
        if record['state'] in {'completed', 'submitted', 'unknown', 'rejected'}:
            return self._public(record), None
        handoff = record['handoff_operation_id']
        self.reservations[operation].enter_context(manager.reserve_history_recovery(conversation_id, handoff))
        self.reservations[operation].enter_context(manager.reserve_history_recovery(record['conversation']['id'], handoff))
        binding = manager.ledger.get_conversation_fork(record['conversation']['id'])
        if binding is not None:
            if binding != self._binding(record, binding['dynamic_tools_state']):
                raise LedgerConflictError('交接子聊天的持久绑定与原操作不一致。')
            return None, record
        runtime = self._runtime(owner, record, operation)
        if record['state'] == 'prepared':
            source = runtime.read_thread(record['source_thread_id'])['thread']
            if source.get('id') != record['source_thread_id'] or source.get('parentThreadId') is not None:
                raise LedgerConflictError('交接源原生主线程无效。')
            turns = self._turns(runtime, record['source_thread_id'])
            if any(turn.get('status') == 'inProgress' for turn in turns):
                raise LedgerConflictError('源原生回合仍在执行。')
            record.update(state='submitted', source_turn_ids=[turn['id'] for turn in turns])
            atomic_json(path, record)
            try:
                result = runtime.handoff_fork_thread(record['source_thread_id'])
            except Exception as error:
                record['state'] = 'rejected' if isinstance(error, RpcError) and error.code in {-32600, -32601, -32602} else 'unknown'
                atomic_json(path, record)
                return self._public(record), None
            record.update(state='created', thread_id=result['thread']['id'])
            atomic_json(path, record)
        read = runtime.read_thread(record['thread_id'])
        thread = read['thread']
        if (thread.get('forkedFromId') != record['source_thread_id'] or thread.get('parentThreadId') is not None
                or thread.get('id') == record['source_thread_id'] or thread.get('id') != record['thread_id']
                or str(Path(thread.get('cwd', '')).resolve()) != record['handoff_authority']['workspace']['cwd']):
            raise LedgerConflictError('原生分支的来源或目标 cwd 尚未确认。')
        if [turn['id'] for turn in self._turns(runtime, record['thread_id'])] != record['source_turn_ids']:
            raise LedgerConflictError('交接分支历史与源历史不一致。')
        state = dynamic_tool_state.read_state(read, thread_id=record['thread_id'])
        if state['revision'] != 0:
            raise LedgerConflictError('交接分支初始工具状态不符。')
        manager.ledger.bind_conversation_fork(record['conversation']['id'], self._binding(record, state))
        record['state'] = 'bound'
        atomic_json(path, record)
        return None, record

    def _publish(self, owner, path, record):
        service = self.service
        with _locked(service, owner):
            self.authority(owner, record['handoff_operation_id'], record['conversation']['id'])
            child = record['conversation']['id']
            try:
                current = service.n['load_conversation'](owner, child)
            except HTTPException as error:
                if error.status_code != 404:
                    raise
                current = None
            if current is None and record.get('publication') in {'writing', 'published'}:
                raise LedgerConflictError('交接子聊天发布结果未知，不重新创建。')
            seed = service._chat_configuration_path(owner, child)
            expected_seed = {'conversation_id': child, 'record': record['captured_configuration']}
            if seed.exists() and json.loads(seed.read_text(encoding='utf-8')) != expected_seed:
                raise LedgerConflictError('子聊天已有不同的配置准备记录。')
            if not seed.exists():
                atomic_json(seed, expected_seed)
            atomic_json(self._projection_path(owner, child), {'conversation_id': child, 'operation_id': record['operation_id']})
            if current is None:
                record['publication'] = 'writing'
                atomic_json(path, record)
                try:
                    service.n['save_conversation'](owner, record['conversation'])
                except Exception:
                    try:
                        current = service.n['load_conversation'](owner, child)
                    except HTTPException as error:
                        if error.status_code != 404:
                            raise
                        record['publication'] = 'not_started'
                    else:
                        record['publication'] = 'published'
                    atomic_json(path, record)
                    raise
            record['publication'] = 'published'
            atomic_json(path, record)
            self.handoffs.publish_target_binding(owner, record)
            record['state'] = 'completed'
            atomic_json(path, record)
            return self._public(record)

    def publish_bound(self, owner, operation, key):
        """Repair only local publication of an already bound native thread."""
        if key != self.key(operation):
            raise LedgerConflictError('交接分支操作身份不一致。')
        service, manager = self.service, self.service.manager(owner)
        with _locked(service, owner), self.lock:
            if (owner, key) in self.busy or (owner, key) in self.runtimes:
                raise LedgerConflictError('原生交接尚未退出，不能补发本地投影。')
            path = self._path(owner, key)
            record = json.loads(path.read_text(encoding='utf-8'))
            child = record['conversation']['id']
            binding = manager.ledger.get_conversation_fork(child)
            if (record['state'] not in {'created', 'bound'} or record.get('handoff_operation_id') != operation
                    or binding is None or binding != self._binding(record, binding['dynamic_tools_state'])):
                raise LedgerConflictError('原生分支尚无精确持久绑定，不能补发本地投影。')
            self.authority(owner, operation, child)
            with manager.reserve_history_recovery(record['source_conversation_id'], operation), \
                    manager.reserve_history_recovery(child, operation):
                return self._publish(owner, path, record)
