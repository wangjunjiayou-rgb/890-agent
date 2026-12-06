"""Owner plan -> durable existing history fence -> real Git candidate.

No route/capability is installed. Native target admission/publication and actual
browser transfer remain required before this can be exposed as a usable handoff.
"""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import time
import uuid

from tools.workspace_state import atomic_json
from tools.local_agent import conversation_workspaces as workspaces
from tools.local_agent.file_open_with import _directory_identity
from tools.local_agent.ledger import LedgerConflictError
from tools.local_agent.managed_worktrees import git_root, common_directory
from tools.local_agent.sidebar_actions import _key, _locked, _tasks
from .managed_worktree_handoff_journal import HandoffJournal
from .managed_worktree_handoff_git import GitHandoff


class WorktreeHandoffs:
    def __init__(self, service):
        self.service = service
        self._forks = None

    def forks(self):
        from .managed_worktree_handoff_native import HandoffForks
        with self.service.lock:
            if self._forks is None:
                self._forks = HandoffForks(self)
            return self._forks

    def target_authority(self, owner, operation, child):
        return self.forks().authority(owner, operation, child)

    def prepare_target_binding(self, owner, operation, record):
        target = record['handoff_target']['target_execution_project']
        prefix = 'managed-worktree-'
        if not target['id'].startswith(prefix):
            return
        trees, cid = self.service.worktrees(), record['conversation']['id']
        with trees.lock:
            row = trees._record(owner, target['id'][len(prefix):])
            trees._facts(owner, row)
            if row['status'] != 'ready' or record['source_conversation_id'] not in row['attached_chat_ids']:
                raise LedgerConflictError('交接目标没有原聊天的工作树关联。')
            key = hashlib.sha256(('handoff-chat\0' + operation).encode()).hexdigest()
            proof = {'version': 1, 'operation_id': key, 'handoff_operation_id': operation,
                'worktree_id': row['id'], 'conversation_id': cid,
                'source_conversation_id': record['source_conversation_id'], 'facts': trees._fork_facts(row),
                'source_project': trees._fork_source_project(owner, row)}
            record['handoff_managed_target'] = proof
            record['conversation'].update(managed_worktree_id=row['id'], managed_worktree_ids=[row['id']],
                managed_worktree_binding={'worktree_id': row['id'], 'operation_id': key})

    def verify_target_binding(self, owner, operation, chat, row):
        """Private managed registry consumer; a public kind/id is insufficient."""
        from .conversation_fork import ConversationForks
        proof = operation['request']
        path = self.forks()._path(owner, self.forks().key(proof['handoff_operation_id']))
        record = json.loads(path.read_text(encoding='utf-8'))
        if (record.get('handoff_managed_target') != proof or record.get('state') not in {'bound', 'completed'}
                or record.get('publication') != 'published' or record['conversation']['id'] != chat['id']
                or record['source_conversation_id'] != proof['source_conversation_id']
                or proof['operation_id'] != operation['id'] or proof['worktree_id'] != row['id']
                or record['conversation'].get('managed_worktree_binding') != chat.get('managed_worktree_binding')
                or self.service.worktrees()._fork_facts(row) != proof['facts']):
            raise LedgerConflictError('托管交接与已发布的原生线程不一致。')
        binding = self.service.worktrees()._fork_binding(owner, chat['id'])
        if binding is None or binding != ConversationForks._binding(record, binding['dynamic_tools_state']):
            raise LedgerConflictError('托管交接缺少精确的原生线程绑定。')
        return record

    def publish_target_binding(self, owner, record):
        proof = record.get('handoff_managed_target')
        if proof is None:
            return
        service, trees = self.service, self.service.worktrees()
        with _locked(service, owner), trees.lock:
            row = trees._record(owner, proof['worktree_id'])
            trees._facts(owner, row)
            chat = service.n['load_conversation'](owner, proof['conversation_id'])
            if ((chat.get('local_project') or {}).get('id') != row['project_id']
                    or proof['worktree_id'] not in chat.get('managed_worktree_ids', [])):
                raise LedgerConflictError('交接子聊天的源项目或关联已改变。')
            operation, _ = trees._begin(owner, proof['operation_id'], 'handoff_chat', proof, row['id'])
            self.verify_target_binding(owner, operation, chat, row)
            if operation['state'] == 'ready':
                if chat['id'] not in row['attached_chat_ids']:
                    raise LedgerConflictError('已发布交接的双向关联已改变。')
                return
            if chat.get('local_workspace') != record['conversation']['local_workspace']:
                raise LedgerConflictError('交接子聊天工作区已改变，未覆盖新内容。')
            if chat['id'] not in row['attached_chat_ids']:
                row['attached_chat_ids'].append(chat['id'])
                row['revision'] += 1
            operation.update(state='ready', conversation_id=chat['id'], error=None, retry_action=None)
            trees._update(owner, operation, record=row)

    def workspace(self, owner, conversation):
        """Preserve H's verified extra roots only while its original view applies."""
        forks = self.forks()
        index = forks._projection_path(owner, conversation['id'])
        if not index.is_file():
            return None
        reference = json.loads(index.read_text(encoding='utf-8'))
        record = json.loads(forks._path(owner, reference['operation_id']).read_text(encoding='utf-8'))
        if 'handoff_operation_id' not in record:
            return None
        if reference['conversation_id'] != conversation['id'] or record['conversation']['id'] != conversation['id']:
            raise LedgerConflictError('交接工作区来源身份不匹配。')
        current, frozen = conversation.get('local_workspace'), record['conversation']['local_workspace']
        if (current is None or current.get('pending') is not None
                or current.get('project') != frozen['project'] or current.get('applied') != frozen['applied']):
            return None  # A later explicit project move owns its normal consumer.
        return self.target_authority(owner, record['handoff_operation_id'], conversation['id'])['workspace']

    def runtime_dependency(self, owner, row):
        """Observe private native lineage, including ordinary descendants of H.

        A source checkout still owns the immutable runtime base even after the
        source chat is archived. No target task root is widened by this guard.
        """
        from fastapi import HTTPException
        from .artifact_access import workspace_root_for
        from .configuration_execution import validate_record
        from .conversation_fork import ConversationForks
        service, root = self.service, Path(row['root']).resolve()
        retained = service.browser(owner).retained_workspace_roots()
        if not isinstance(retained, list):
            raise LedgerConflictError('浏览器保留目录记录无效，不能确认工作树空闲。')
        browser_dependency = False
        for entry in retained:
            # Validate every record, including unrelated roots. Absence of the
            # physical directory must not erase its recorded dependency.
            workspace_root_for(root, [entry])
            browser_dependency |= Path(entry['path']).resolve().is_relative_to(root)
        if browser_dependency:
            return True
        for path in (service.directory(owner) / 'conversation-forks').glob('*.json'):
            record = json.loads(path.read_text(encoding='utf-8'))
            if record.get('version') != 1 or _key(record['operation_id']) != path.stem:
                raise LedgerConflictError('原生分支记录无效，不能确认执行根空闲。')
            captured = validate_record(record['captured_configuration'])
            binding = service.worktrees()._fork_binding(owner, record['conversation']['id'])
            if record.get('publication') == 'published' or binding is not None:
                if (record.get('state') not in {'bound', 'completed'} or binding is None
                        or binding != ConversationForks._binding(record, binding['dynamic_tools_state'])):
                    raise LedgerConflictError('原生分支状态、配置和持久绑定不一致。')
            elif record['state'] == 'rejected':
                continue
            if not Path(captured['runtime_base']).resolve().is_relative_to(root):
                continue
            if record.get('publication') != 'published':
                return True
            try:
                chat = service.n['load_conversation'](owner, record['conversation']['id'])
            except HTTPException as error:
                if error.status_code == 404:
                    continue
                raise
            if chat['id'] != record['conversation']['id']:
                raise LedgerConflictError('原生分支聊天身份不一致。')
            return True
        return False

    def run_fork(self, owner, operation):
        """One native fork; lost ACK only reads the original durable submission."""
        journal, forks = self.journal(owner), self.forks()
        with _locked(self.service, owner):
            record = self._verify_fence(owner, operation)
            view, ticket = journal.claim(operation, 'fork')
            if ticket is None:
                return view
        try:
            prepared = forks.prepare(owner, operation)
            result = forks.create(owner, record['source_conversation_id'], {'idempotency_key': prepared['operation_id']})
            native = json.loads(forks._path(owner, prepared['operation_id']).read_text(encoding='utf-8'))
            if native.get('state') != 'completed' or native.get('publication') != 'published':
                return journal.fail(operation, ticket, 'native_fork_unconfirmed', uncertain=True)
            journal.complete(operation, ticket, {'conversation_id': native['conversation']['id'], 'native_thread_id': native['thread_id']})
        except Exception:
            return journal.fail(operation, ticket, 'native_fork_unconfirmed', uncertain=True)
        return self.confirm_publish(owner, operation)

    def confirm_publish(self, owner, operation):
        journal, forks = self.journal(owner), self.forks()
        with _locked(self.service, owner):
            record = journal._read(operation)
            view, ticket = journal.claim(operation, 'publish')
            if ticket is None:
                return view
            try:
                native = json.loads(forks._path(owner, forks.key(operation)).read_text(encoding='utf-8'))
                if native.get('state') != 'completed' or native.get('publication') != 'published':
                    raise LedgerConflictError('原生交接尚未完成发布。')
                self._history_fences(owner, operation, native)
                self.target_authority(owner, operation, native['conversation']['id'])
                child = self.service.n['load_conversation'](owner, native['conversation']['id'])
                if child.get('managed_worktree_binding'):
                    self.service.worktrees().execution_binding(owner, child)
                binding = {'source_project_id': record['plan']['source_project_id'],
                    'source_execution_project': native['handoff_target']['source_execution_project'],
                    'target_execution_project': native['handoff_target']['target_execution_project'],
                    'target_conversation_id': native['conversation']['id']}
                return journal.complete(operation, ticket, binding)
            except Exception:
                return journal.fail(operation, ticket, 'native_publication_unconfirmed', uncertain=True)

    def _published(self, owner, operation):
        forks, service = self.forks(), self.service
        journal = self.journal(owner)._read(operation)
        native_path = forks._path(owner, forks.key(operation))
        native = json.loads(native_path.read_text(encoding='utf-8'))
        cid = native['conversation']['id']
        if (native.get('state') != 'completed' or native.get('publication') != 'published'
                or journal['stages']['publish']['state'] != 'completed'
                or journal['stages']['publish']['receipt']['target_conversation_id'] != cid):
            raise LedgerConflictError('目标聊天尚未完成真实原生发布。')
        if self.journal(owner)._next(journal) is not None:
            self._history_fences(owner, operation, native)
        self.target_authority(owner, operation, cid)
        chat = service.n['load_conversation'](owner, cid)
        if chat.get('managed_worktree_binding'):
            service.worktrees().execution_binding(owner, chat)
        return journal, native_path, native

    def _history_fences(self, owner, operation, native):
        ledger = self.service.manager(owner).ledger
        if any(ledger.get_history_operation(cid) != {'operation_id': operation}
               for cid in (native['source_conversation_id'], native['conversation']['id'])):
            raise LedgerConflictError('交接没有匹配的来源与目标持久预约。')

    def migrate_server(self, owner, operation):
        from .managed_worktree_handoff_metadata import transfer
        service, journal = self.service, self.journal(owner)
        with _locked(service, owner):
            _, path, native = self._published(owner, operation)
            view, ticket = journal.claim(operation, 'server_migration')
            if ticket is None:
                return view
            try:
                statuses = transfer(service, owner, path, native)
                browser = service.browser(owner).transfer_handoff(operation, native['source_conversation_id'],
                    native['conversation']['id'], native['handoff_authority']['workspace'])
                if browser.get('state') not in {'completed', 'not_present', 'warning'}:
                    raise LedgerConflictError('浏览器迁移回执尚未确认。')
                native['handoff_browser'] = deepcopy(browser)
                atomic_json(path, native)
                statuses['browser'] = browser['state']
                return journal.complete(operation, ticket, statuses)
            except Exception:
                return journal.fail(operation, ticket, 'server_migration_unconfirmed', uncertain=True)

    def acknowledge_client(self, owner, operation, body):
        with _locked(self.service, owner):
            self._published(owner, operation)
            result = self.journal(owner).ack_client(operation, body)
        # The ACK itself remains immutable. Fresh GET observes final archive.
        self.finish(owner, operation)
        return result

    def finish(self, owner, operation):
        from .managed_worktree_handoff_metadata import archive
        service, journal = self.service, self.journal(owner)
        manager = service.manager(owner)
        with _locked(service, owner):
            current, path, native = self._published(owner, operation)
            if current['stages']['client_migration']['state'] != 'completed' or current['client_ack'] is None:
                raise LedgerConflictError('客户端尚未确认交接，原聊天继续保留。')
            if journal._next(current) is None:
                for cid in (native['source_conversation_id'], native['conversation']['id']):
                    manager.ledger.finish_history_operation(cid, operation)
                return journal._public(current)
            view, ticket = journal.claim(operation, 'source_archive')
            if ticket is None:
                if view['state'] == 'completed':
                    for cid in (native['source_conversation_id'], native['conversation']['id']):
                        manager.ledger.finish_history_operation(cid, operation)
                return view
            try:
                for cid in (native['source_conversation_id'], native['conversation']['id']):
                    if manager.ledger.get_history_operation(cid) != {'operation_id': operation}:
                        raise LedgerConflictError('交接预约已改变，未归档源聊天。')
                receipt = archive(service, owner, path, native)
            except Exception:
                return journal.fail(operation, ticket, 'source_archive_unconfirmed', uncertain=True)
            result = journal.complete(operation, ticket, receipt)
            for cid in (native['source_conversation_id'], native['conversation']['id']):
                manager.ledger.finish_history_operation(cid, operation)
            return result

    def advance(self, owner, operation):
        # Mutations only follow an explicit POST; GET never replays a write.
        actions = {'source_stop': self.stop_source, 'git': self.run_git,
                   'fork': self.run_fork, 'publish': self.confirm_publish, 'server_migration': self.migrate_server}
        for _ in range(len(actions)):
            current = self.journal(owner).read(operation)
            if current['retry_action'] != 'continue_operation' or current['phase'] not in actions:
                return current
            actions[current['phase']](owner, operation)
        return self.journal(owner).read(operation)

    def check(self, owner, operation, body):
        result = self._check(owner, operation, body)
        self._cleanup_restored_target(owner, operation)
        return result

    def _check(self, owner, operation, body):
        """Explicit confirmation only; GET and ordinary unknown retries stay inert."""
        if not isinstance(body, dict) or body:
            raise ValueError('核对原交接操作仅接受空对象。')
        from .managed_worktree_handoff_recovery import known
        service, journal = self.service, self.journal(owner)
        with _locked(service, owner):
            record = journal._read(operation)
            phase = journal._next(record)
            if phase is None:
                return self.finish(owner, operation)
            try:
                if phase == 'git':
                    restored = self._settle_git_rollback(owner, operation)
                    if restored is not None:
                        return restored
                if phase == 'source_stop' and not self._flush_source_projections(owner, operation):
                    return journal._public(record)
                result = known(self, owner, record)
                if result is None:
                    return journal._public(record)
                if 'publication' in result:
                    self.forks().publish_bound(owner, operation, result['publication'])
                    result = known(self, owner, record)
                if not result or 'receipt' not in result:
                    return journal.read(operation)
                view = journal.complete(operation, record['stages'][phase]['ticket'], result['receipt'])
            except Exception:
                return journal.read(operation)  # No proof means no permission to repeat an effect.
            if phase == 'source_archive':
                return self.finish(owner, operation)
            return view

    def _settle_git_rollback(self, owner, operation):
        """Settle persisted restoration; an unknown Git effect grants nothing."""
        from .managed_worktree_handoff_recovery import rolled_back
        service, journal, manager = self.service, self.journal(owner), self.service.manager(owner)
        with _locked(service, owner):
            record = journal._read(operation)
            cid = record['source_conversation_id']
            reservation = manager.ledger.get_history_operation(cid)
            if reservation == {'operation_id': operation}:
                self._verify_fence(owner, operation)
                proof = rolled_back(self, owner, record, live=True)
                if proof is None:
                    return None
                journal.confirm_rollback(operation, record['stages']['git']['ticket'], proof)
                manager.ledger.finish_history_operation(cid, operation)
            elif journal._rolled_back(record):
                # A crash may follow the SQLite commit but precede the final
                # journal save. Do not modify a newer history reservation.
                proof = rolled_back(self, owner, record, live=False)
                if proof is None:
                    return None
            else:
                return None
            return journal.release_rollback(operation, proof)

    def close(self):
        if self._forks is not None:
            self._forks.close()

    def journal(self, owner):
        return HandoffJournal(self.service.directory(owner) / 'worktree-handoffs', owner,
                              lock=self.service.conversation_lock)

    def _plans(self, owner, plan_id):
        return self.service.directory(owner) / 'worktree-handoff-plans' / (_key(plan_id) + '.json')

    @staticmethod
    def _chat_identity(chat):
        return {key: deepcopy(chat.get(key)) for key in ('id', 'metadata_revision', 'local_project',
                'managed_worktree_binding', 'local_workspace', 'archived')}

    def _source(self, owner, cid):
        service, trees = self.service, self.service.worktrees()
        chat = service.n['load_conversation'](owner, cid)
        if chat.get('id') != cid or chat.get('archived'):
            raise LedgerConflictError('交接源聊天不可用。')
        project_id = (chat.get('local_project') or {}).get('id')
        if not project_id:
            raise ValueError('请先将聊天关联到本地 Git 项目。')
        project = service.project_store(owner).snapshot(project_id)
        if project['record'] is None:
            raise LedgerConflictError('源项目不存在。')
        applied = workspaces.state(service, owner, chat)
        if applied.get('pending') is not None:
            raise LedgerConflictError('聊天仍有尚未受理的工作区变化。')
        workspaces.verify_workspace(service, applied['applied'])
        execution = trees.execution_binding(owner, chat) or project['record']
        cwd = Path(service.workdir(execution['path'])).resolve()
        if Path(applied['applied']['cwd']).resolve() != cwd:
            raise LedgerConflictError('聊天当前执行目录与项目绑定不符。')
        root = git_root(cwd)
        tasks = _tasks(service, owner, cid)
        manager = service.managers.get(owner)
        if tasks['blocked'] or any(item['foreign'] for item in tasks['running']):
            raise LedgerConflictError('请先核对源聊天执行结果。')
        if manager:
            if manager.queue(cid)['items']:
                raise LedgerConflictError('请先处理排队的补充消息。')
            if any(task['id'] not in manager._active and task['id'] not in manager._maintenance
                   for task in tasks['running']):
                raise LedgerConflictError('原任务未由当前进程持有，不能代为停止。')
        elif tasks['running']:
            raise LedgerConflictError('请先核对当前进程未持有的原任务。')
        return {'chat': self._chat_identity(chat), 'project': project, 'execution': deepcopy(execution),
                'cwd': str(cwd), 'root': str(root), 'identity': list(_directory_identity(root)),
                'workspace_identity': list(_directory_identity(cwd)), 'common': common_directory(root),
                'workspace': applied, 'tasks': tasks}

    def plan(self, owner, cid):
        service, trees = self.service, self.service.worktrees()
        with _locked(service, owner):
            self.guard(owner, cid)
            chat = service.n['load_conversation'](owner, cid)
            try:
                history = self._history_source(owner, cid)
            except (ValueError, RuntimeError) as error:
                return {'available': False, 'reason': str(error), 'plan_id': None,
                        'revision': chat.get('metadata_revision') or 0}
            source = self._source(owner, cid)
            source['native_history'] = history
            direction = 'to-local' if chat.get('managed_worktree_binding') else 'to-worktree'
            row = None
            if direction == 'to-local':
                target = {'kind': 'local', 'worktree_id': None,
                          'execution_project': deepcopy(source['project']['record'])}
            else:
                rows = []
                for identity in chat.get('managed_worktree_ids', []):
                    item = trees._record(owner, identity)
                    trees._facts(owner, item)
                    if (item['project_id'] != source['project']['record']['id'] or item['status'] != 'ready'
                            or cid not in item['attached_chat_ids'] or set(item['attached_chat_ids']) != {cid}):
                        raise LedgerConflictError('原工作树关联尚未核实或被其他聊天共享。')
                    rows.append(item)
                if len(rows) > 1:
                    raise LedgerConflictError('此聊天存在多个工作树关联，不能猜测交接目标。')
                row = rows[0] if rows else None
                target = {'kind': 'existing_worktree' if row else 'new_worktree',
                          'worktree_id': row['id'] if row else None,
                          'execution_project': trees.execution_project(owner, 'managed-worktree-' + row['id']) if row else None}
            root = Path(source['root'])
            git = GitHandoff(service.directory(owner) / 'worktree-handoff-git', lambda: None)
            branch = git._text(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], required=False)
            if not branch:
                raise ValueError('请先为当前工作区选择本地分支。')
            branches = git._text(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).splitlines()
            default = git._text(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], required=False)
            default = default.removeprefix('origin/') if default else next((name for name in ('main', 'master') if name in branches), None)
            plan_id = uuid.uuid4().hex
            value = {'id': plan_id, 'owner': owner, 'revision': source['chat']['metadata_revision'] or 0,
                     'source_conversation_id': cid, 'source_project_id': source['project']['record']['id'],
                     'direction': direction, 'source': source, 'target': target, 'target_row': deepcopy(row),
                     'branches': {'source': branch, 'default': default, 'local_choices': branches,
                                  'suggested_worktree': branch if branch != default else None}}
            if target['execution_project'] is not None:
                target_cwd = Path(service.workdir(target['execution_project']['path'])).resolve()
                target_root = git_root(target_cwd)
                value['target_directories'] = {'root': str(target_root), 'cwd': str(target_cwd),
                    'root_identity': list(_directory_identity(target_root)),
                    'cwd_identity': list(_directory_identity(target_cwd)), 'common': common_directory(target_root)}
                if value['target_directories']['common'] != source['common']:
                    raise LedgerConflictError('目标不属于同一 Git 仓库。')
            try:
                self._git_preflight(value)
            except (ValueError, RuntimeError) as error:
                return {'available': False, 'reason': str(error), 'plan_id': None, 'revision': value['revision']}
            atomic_json(self._plans(owner, plan_id), value)
            return {'revision': value['revision'], 'available': True, 'reason': None, 'plan_id': plan_id,
                    'direction': direction, 'source_project_id': value['source_project_id'],
                    'source_execution_project': deepcopy(source['execution']), 'target': target,
                    'branches': value['branches']}

    def _history_source(self, owner, cid):
        """Existing native history facts only; no runtime, task or Git command."""
        manager = self.service.manager(owner)
        tasks = manager.list_tasks(cid)
        if any(manager.metadata(task['id']).get('turn_submission', {}).get('state') == 'pending' for task in tasks):
            raise LedgerConflictError('原生回合尚未确认受理，请先核对原任务再交接。')
        _chat, task, _meta, record, _boundary = self.forks()._source(owner, cid)
        if task['id'] is not None:
            bindings = [event['payload'] for event in manager._all_events(task['id']) if event['type'] == 'task.run.bound']
            if (not bindings or any(not isinstance(item.get('turn_id'), str) or not item['turn_id']
                    or item.get('thread_id') != task['thread_id'] for item in bindings)):
                raise LedgerConflictError('当前聊天尚无已确认受理的原生回合，不能交接历史。')
        return {'task_id': task['id'], 'thread_id': task['thread_id'],
                'configuration_sha256': hashlib.sha256(json.dumps(record, ensure_ascii=False, sort_keys=True,
                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()}

    def _git_preflight(self, plan):
        if plan['direction'] == 'to-local':
            GitHandoff(self.service.directory(plan['owner']) / 'worktree-handoff-git', lambda: None).check_to_local(
                plan['source']['root'], plan['target']['execution_project']['path'])

    def guard(self, owner, cid):
        """For planning and pre-ledger intent recovery; normal writers use SQLite."""
        if self.journal(owner).fenced(cid):
            raise LedgerConflictError('此聊天正在交接或核对原操作。')
        manager = self.service.managers.get(owner)
        if manager and manager.ledger.get_history_operation(cid):
            raise LedgerConflictError('此聊天已有尚未结束的历史操作。')

    def accept(self, owner, cid, body):
        service, journal = self.service, self.journal(owner)
        if not isinstance(body, dict) or not {'revision', 'operation_id', 'plan_id'} <= set(body):
            raise ValueError('交接请求无效。')
        operation, plan_id = _key(body['operation_id']), _key(body['plan_id'])
        manager = service.manager(owner)
        with _locked(service, owner):
            path = journal._path(operation)
            if path.exists():
                record = journal._read(operation)
                return journal.begin(cid, body, record['plan'])
            plan = json.loads(self._plans(owner, plan_id).read_text(encoding='utf-8'))
            if (plan['owner'] != owner or plan['source_conversation_id'] != cid
                    or type(body['revision']) is not int or body['revision'] != plan['revision']
                    or set(body) - {'revision', 'operation_id', 'plan_id', 'worktree_branch', 'local_branch'}):
                raise LedgerConflictError('交接计划或归属不匹配。')
            history = self._history_source(owner, cid)
            if {**self._source(owner, cid), 'native_history': history} != plan['source']:
                raise LedgerConflictError('源聊天或任务已变化，请重新读取交接计划。')
            self._git_preflight(plan)
            if plan['direction'] == 'to-local' and set(body) != {'revision', 'operation_id', 'plan_id'}:
                raise ValueError('移回本地不接受分支覆盖。')
            if plan['direction'] == 'to-worktree':
                git = GitHandoff(service.directory(owner) / 'worktree-handoff-git', lambda: None)
                git._branch(plan['source']['root'], body.get('worktree_branch'))
                if body['worktree_branch'] == plan['branches']['default']:
                    raise ValueError('不能将默认分支作为工作树交接分支。')
                if 'local_branch' in body and body['local_branch'] not in plan['branches']['local_choices']:
                    raise ValueError('本地保留分支不在原计划中。')
                keep_branch = body.get('local_branch') or (plan['branches']['source']
                    if body['worktree_branch'] != plan['branches']['source'] else None)
                if not keep_branch or keep_branch == body['worktree_branch']:
                    raise ValueError('请选择与工作树分支不同的本地保留分支，再交接。')
            intent = service.directory(owner) / 'worktree-handoff-intents' / (operation + '.json')
            value = {'owner': owner, 'conversation_id': cid, 'request': deepcopy(body), 'plan': plan}
            if intent.exists() and json.loads(intent.read_text(encoding='utf-8')) != value:
                raise LedgerConflictError('交接标识已用于其他请求。')
            atomic_json(intent, value)
            # Existing durable table is consumed by start/steer/queue/fork/move
            # and W02/W03 lifecycle protections. Commit before journal acceptance.
            manager.ledger.begin_history_operation(cid, operation)
            return journal.begin(cid, body, plan)

    def _verify_fence(self, owner, operation):
        journal, manager = self.journal(owner), self.service.manager(owner)
        record = journal._read(operation)
        cid = record['source_conversation_id']
        if manager.ledger.get_history_operation(cid) != {'operation_id': operation}:
            raise LedgerConflictError('交接没有匹配的持久预约。')
        current = self.service.n['load_conversation'](owner, cid)
        expected = deepcopy(record['plan']['source']['chat'])
        if self._forks is not None:
            native_path = self._forks._path(owner, self._forks.key(operation))
            if native_path.is_file():
                native = json.loads(native_path.read_text(encoding='utf-8'))
                changed = native.get('handoff_metadata', {}).get('writes', {}).get('unpin_source')
                if changed and current.get('handoff_metadata_operation') == changed['marker']:
                    expected['metadata_revision'] = changed['after']['metadata_revision']
        if self._chat_identity(current) != expected:
            raise LedgerConflictError('交接期间聊天绑定已改变。')
        source = record['plan']['source']
        if (list(_directory_identity(Path(source['root']))) != source['identity']
                or list(_directory_identity(Path(source['cwd']))) != source['workspace_identity']
                or self.service.project_store(owner).snapshot(record['plan']['source_project_id']) != source['project']):
            raise LedgerConflictError('交接源项目或目录身份已改变。')
        return record

    def stop_source(self, owner, operation, *, timeout=10):
        service, manager, journal = self.service, self.service.manager(owner), self.journal(owner)
        with _locked(service, owner):
            record = self._verify_fence(owner, operation)
            cid = record['source_conversation_id']
            view, ticket = journal.claim(operation, 'source_stop')
            if ticket is None:
                return view
            expected = record['plan']['source']['tasks']
            current = _tasks(service, owner, cid)
            if current != expected:
                return journal.fail(operation, ticket, 'source_task_changed', uncertain=False)
            try:
                for task in current['running']:
                    manager.cancel(task['id'], pause_queue=True,
                        **({'expected_maintenance_id': task['maintenance_id']} if task['maintenance_id'] else {}))
            except Exception:
                return journal.fail(operation, ticket, 'source_stop_unconfirmed', uncertain=True)
        deadline = time.monotonic() + timeout
        while True:
            with manager._lock:
                busy = any(manager._task(identity)['conversation_id'] == cid
                    for identity in (*manager._active, *manager._maintenance, *manager._queue_action_inflight))
            if not busy:
                break
            if time.monotonic() >= deadline:
                return journal.fail(operation, ticket, 'source_stop_pending', uncertain=True)
            time.sleep(.025)
        with _locked(service, owner):
            self._verify_fence(owner, operation)
            current = _tasks(service, owner, cid)
            if current['blocked'] or current['running'] or current['ids'] != expected['ids']:
                return journal.fail(operation, ticket, 'source_stop_unconfirmed', uncertain=True)
            if not self._flush_source_projections(owner, operation):
                return journal.fail(operation, ticket, 'source_projection_pending', uncertain=True)
            return journal.complete(operation, ticket, {'stopped': True})

    def projection_operation(self, owner, task, snapshot):
        """Permit only an exact stopped source outbox reply under its own fence."""
        service, manager = self.service, self.service.managers.get(owner)
        if manager is None:
            return None
        with _locked(service, owner):
            fence = manager.ledger.get_history_operation(task['conversation_id'])
            if not fence:
                return None
            operation = fence['operation_id']
            if not self.journal(owner)._path(operation).is_file():
                return None  # An ordinary history edit never grants this exception.
            record = self._verify_fence(owner, operation)
            if (self.journal(owner)._next(record) != 'source_stop'
                    or record['source_conversation_id'] != task['conversation_id']
                    or task['id'] not in record['plan']['source']['tasks']['ids']):
                return None
            current = _tasks(service, owner, task['conversation_id'])
            if (current['running'] or current['blocked']
                    or current['ids'] != record['plan']['source']['tasks']['ids']
                    or any(identity in manager._queue_action_inflight for identity in current['ids'])):
                return None
            actual = manager.ledger.get_task(task['id'])
            if (actual is None or actual['status'] not in {'completed', 'failed', 'cancelled', 'interrupted', 'plan_ready'}
                    or any(actual.get(key) != task.get(key) for key in
                        ('id', 'conversation_id', 'thread_id', 'active_turn_id', 'status', 'workdir', 'provider', 'model'))
                    or snapshot.get('task') != task or not snapshot.get('reply_id')):
                return None
            encoded = json.dumps(snapshot, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
            matches = [item for item in manager.ledger.pending_projections(task['id'])
                if item['id'] == snapshot['reply_id'] and item['task_id'] == task['id']
                and json.dumps(item['payload'], sort_keys=True, ensure_ascii=False, separators=(',', ':')) == encoded]
            return operation if len(matches) == 1 else None

    def _flush_source_projections(self, owner, operation):
        record = self._verify_fence(owner, operation)
        manager = self.service.manager(owner)
        current = _tasks(self.service, owner, record['source_conversation_id'])
        if (current['running'] or current['blocked'] or current['ids'] != record['plan']['source']['tasks']['ids']
                or any(identity in manager._queue_action_inflight for identity in current['ids'])):
            return False
        for identity in current['ids']:
            manager.retry_projections(identity)
        return not any(manager.ledger.pending_projections(identity) for identity in current['ids'])

    def run_git(self, owner, operation):
        result = self._run_git(owner, operation)
        # The source history lease and all owner locks have exited here.
        self._cleanup_restored_target(owner, operation)
        return result

    def _cleanup_restored_target(self, owner, operation):
        from .managed_worktree_handoff_cleanup import cleanup
        return cleanup(self, owner, operation)

    def _run_git(self, owner, operation):
        service, manager, journal = self.service, self.service.manager(owner), self.journal(owner)
        with _locked(service, owner):
            record = self._verify_fence(owner, operation)
            cid = record['source_conversation_id']
            if journal._next(record) == 'git' and record['stages']['git']['state'] == 'pending':
                history = self._history_source(owner, cid)
                expected_history = record['plan']['source'].get('native_history')
                if expected_history is not None and history != expected_history:
                    raise LedgerConflictError('交接原生历史身份已改变，尚未移动 Git 文件。')
                self._git_preflight(record['plan'])
            view, ticket = journal.claim(operation, 'git')
            if ticket is None:
                return view
        with manager.reserve_history_recovery(cid, operation):
            try:
                plan = record['plan']
                target = deepcopy(plan['target']['execution_project'])
                created_target = None
                if plan['target']['kind'] == 'new_worktree':
                    key = hashlib.sha256(('handoff-create\0' + operation).encode()).hexdigest()
                    created = service.worktrees().create(owner, {
                        'project_id': plan['source_project_id'], 'project_revision': plan['source']['project']['revision'],
                        'operation_id': key, 'starting_state': {'type': 'branch', 'ref': plan['branches']['source']},
                        'conversation_id': cid})
                    if created['operation']['state'] != 'ready':
                        raise LedgerConflictError('交接目标工作树尚未完成创建。')
                    target = service.worktrees().execution_project(owner, 'managed-worktree-' + created['worktree']['id'])
                    with _locked(service, owner), service.worktrees().lock:
                        row = service.worktrees()._record(owner, created['worktree']['id'])
                        service.worktrees()._facts(owner, row)
                        created_target = {'create_operation_id': key, 'row': deepcopy(row),
                            'attachments': deepcopy(service.n['load_conversation'](owner, cid).get('managed_worktree_ids', []))}
                elif plan['target_row'] is not None:
                    row = service.worktrees()._record(owner, plan['target_row']['id'])
                    if row != plan['target_row']:
                        raise LedgerConflictError('交接目标关联已改变。')
                    service.worktrees()._facts(owner, row)
                directories = plan.get('target_directories')
                if directories and (list(_directory_identity(Path(directories['root']))) != directories['root_identity']
                        or list(_directory_identity(Path(directories['cwd']))) != directories['cwd_identity']
                        or common_directory(Path(directories['root'])) != directories['common']):
                    raise LedgerConflictError('交接目标目录已被替换。')
                git = GitHandoff(service.directory(owner) / 'worktree-handoff-git',
                                  lambda: self._verify_fence(owner, operation))
                git_key = hashlib.sha256(('handoff-git\0' + operation).encode()).hexdigest()[:32]
                git_plan = git.plan(git_key, plan['source']['cwd'], target['path'], plan['direction'],
                    worktree_branch=record['request'].get('worktree_branch'),
                    local_branch=record['request'].get('local_branch'), default_branch=plan['branches']['default'])
                binding = {'source_project_id': plan['source_project_id'],
                           'source_execution_project': plan['source']['execution'], 'target_execution_project': target,
                           'git_plan': git_plan}
                if created_target is not None:
                    binding['created_target'] = created_target
                atomic_json(service.directory(owner) / 'worktree-handoff-targets' / (operation + '.json'), binding)
                result = git.execute(git_plan)
                if result['state'] != 'completed':
                    if result.get('rollback', {}).get('state') == 'completed':
                        restored = self._settle_git_rollback(owner, operation)
                        if restored is not None:
                            return restored
                    return journal.fail(operation, ticket, 'git_result_unconfirmed', uncertain=True)
                return journal.complete(operation, ticket, {'completed': True, 'operation_id': git_key})
            except Exception:
                current = journal._read(operation)
                if journal._rolled_back(current):
                    return journal._public(current)
                return journal.fail(operation, ticket, 'git_result_unconfirmed', uncertain=True)
