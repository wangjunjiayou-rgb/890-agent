"""Conversation-owned terminal grants over the single workspace registry."""
from contextlib import contextmanager, ExitStack
from copy import deepcopy
from pathlib import Path
import re

from .conversation_workspaces import local_record, state as workspace_state, verify_workspace
from .file_open_with import _directory_grant, _directory_identity
from .ledger import LedgerConflictError
from .sidebar_actions import _locked


class ConversationTerminalsUnavailable(RuntimeError):
    pass


def reconcile_terminals(service, owner, conversation_ids=None, *, project_id=None):
    adapter = getattr(service, 'conversation_terminals', None)
    if adapter is not None:
        adapter.reconcile(owner, conversation_ids, project_id=project_id)


class ConversationTerminals:
    def __init__(self, service, registry):
        self.service, self.registry = service, registry
        self._grants, self._seeds = {}, {}
        self._closed = False
        self._routes_installed = False

    @contextmanager
    def locked(self, owner):
        with _locked(self.service, owner):
            with self.service.project_store(owner)._lock:
                yield

    def _scope(self, owner, conversation_id, *, side_parent=False):
        if self._closed:
            raise ConversationTerminalsUnavailable('聊天终端服务已关闭，不可用。')
        if not isinstance(conversation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,150}', conversation_id):
            raise ValueError('聊天终端需要有效的聊天标识。')
        conversation = self.service.n['load_conversation'](owner, conversation_id)
        if conversation.get('id') != conversation_id:
            raise KeyError(conversation_id)
        local_record(conversation)
        binding = conversation.get('local_project')
        if side_parent and binding is None and not any(conversation.get(field) for field in
                ('wsl_target','managed_worktree_id','managed_worktree_binding')):
            # A sidebar chat may reuse a projectless parent's accepted workspace.
            # No terminal session or file grant is created by this internal scope.
            state = workspace_state(self.service, owner, conversation, allow_default=False)
            if not state or state['applied'].get('project_id') is not None:
                raise LedgerConflictError('此聊天没有可核对的已受理工作目录。')
            applied = state['applied']
            verify_workspace(self.service, applied)
            root = next(item for item in applied['roots'] if item['path'] == applied['cwd'])
            return {'conversation_id': conversation_id, 'project_id': None, 'root': root['path'],
                    'root_identity': root['identity'], 'registry_id': self.registry.registry_id}
        if not isinstance(binding, dict) or not isinstance(binding.get('id'), str):
            raise LedgerConflictError('此聊天未绑定可用项目，终端不可用。')
        managed = conversation.get('managed_worktree_binding') is not None
        project = (self.service.worktrees().execution_binding(owner, conversation) if managed
            else self.service.project_store(owner).get(binding['id']))
        if not managed and project.get('id') != binding['id']:
            raise KeyError(binding['id'])
        local_record(project)
        root = Path(self.service.workdir(project['path'])).resolve()
        return {'conversation_id': conversation_id, 'project_id': project['id'], 'root': str(root),
                'root_identity': list(_directory_identity(root)), 'registry_id': self.registry.registry_id}

    def scope(self, owner, conversation_id):
        with self.locked(owner):
            self._reconcile(owner, [conversation_id])
            return self._scope(owner, conversation_id)

    def _revoke(self, owner, scope):
        self.registry.invalidate(owner, scope['conversation_id'], root=scope['root'])
        for (who, _), grant in self._grants.items():
            if who == owner and grant['scope']['conversation_id'] == scope['conversation_id'] and grant['scope']['root'] == scope['root']:
                grant['revoked'] = True

    def _reconcile(self, owner, conversation_ids=None, project_id=None):
        with self.registry._lock:
            # The registry expires ordinary sessions; their directory grants
            # must not accumulate after the corresponding process is gone.
            for key in list(self._grants):
                if key[1] not in self.registry._sessions:
                    self._grants.pop(key)
        selected = set(conversation_ids) if conversation_ids is not None else None
        current = {}
        for (who, _), grant in list(self._grants.items()):
            scope = grant['scope']
            cid = scope['conversation_id']
            if who != owner or grant['revoked'] or (selected is not None and cid not in selected) or (project_id is not None and scope['project_id'] != project_id):
                continue
            if cid not in current:
                try:
                    current[cid] = self._scope(owner, cid)
                except Exception:
                    # An unprovable current ownership/root cannot authorize a
                    # still-running shell; never guess from its PID or cwd.
                    current[cid] = None
            if current[cid] != scope:
                self._revoke(owner, scope)

    def reconcile(self, owner, conversation_ids=None, *, project_id=None):
        with self.locked(owner):
            self._reconcile(owner, conversation_ids, project_id)

    @contextmanager
    def _admit(self, owner, conversation_id, expected=None, *, side_parent=False):
        with self.locked(owner):
            self._reconcile(owner, [conversation_id])
            scope = self._scope(owner, conversation_id, side_parent=side_parent)
            if expected is not None and expected != scope:
                raise LedgerConflictError('聊天终端工作区已变化，未继续原操作。')
            with _directory_grant(Path(scope['root'])) as identity:
                if list(identity) != scope['root_identity']:
                    self._revoke(owner, scope)
                    raise LedgerConflictError('聊天终端目录身份已变化。')
                yield scope

    def _grant(self, owner, scope, session_id):
        grant = self._grants.get((owner, session_id))
        if grant is None or grant['scope']['conversation_id'] != scope['conversation_id']:
            raise KeyError(session_id)
        if grant['revoked'] or grant['scope'] != scope:
            raise LedgerConflictError('此终端的聊天或目录授权已失效，不会重新创建。')
        return grant

    def _register(self, owner, scope, session_id):
        self._grants[(owner, session_id)] = {'scope': deepcopy(scope), 'revoked': False}

    def start(self, owner, conversation_id, cols=100, rows=28, shell='powershell'):
        from .managed_environment_consumer import admit
        with self._admit(owner, conversation_id) as scope, admit(
                self.service, owner, conversation_id, scope['root']) as environment:
            result = self.registry.start(owner, scope['project_id'], scope['root'], cols, rows, shell,
                conversation_id=conversation_id, **({'environment': environment} if environment is not None else {}))
            self._register(owner, scope, result['id'])
            return result

    def list(self, owner, conversation_id):
        with self._admit(owner, conversation_id) as scope:
            result = self.registry.list(owner, scope['project_id'], conversation_id=conversation_id, root=scope['root'])
            result['sessions'] = [item for item in result['sessions']
                                  if (owner, item['id']) in self._grants and not self._grants[(owner, item['id'])]['revoked']]
            return {**result, 'scope': scope}

    def claim(self, owner, conversation_id, session_id, expected_registry_id):
        self.registry._require_registry(expected_registry_id)
        with self._admit(owner, conversation_id) as scope, self.registry._lock:
            if (owner, session_id) in self._grants:
                self._grant(owner, scope, session_id)
                return self.registry.read(owner, scope['project_id'], session_id,
                                          conversation_id=conversation_id, root=scope['root'])['session']
            # Only an unbound legacy session can receive its first explicit
            # claim. A bound session without our grant has no proven source.
            self.registry._get(owner, scope['project_id'], session_id)
            result = self.registry.adopt_legacy(owner, scope['project_id'], session_id,
                                               conversation_id=conversation_id, root=scope['root'])
            self._register(owner, scope, session_id)
            return result

    def _call(self, method, owner, conversation_id, session_id, *args, **kwargs):
        with self._admit(owner, conversation_id) as scope:
            self._grant(owner, scope, session_id)
            return method(owner, scope['project_id'], session_id, *args,
                          conversation_id=conversation_id, root=scope['root'], **kwargs)

    def read(self, owner, conversation_id, session_id, after_sequence=0):
        return self._call(self.registry.read, owner, conversation_id, session_id, after_sequence)

    def write(self, owner, conversation_id, session_id, data):
        return self._call(self.registry.write, owner, conversation_id, session_id, data)

    def resize(self, owner, conversation_id, session_id, cols, rows):
        return self._call(self.registry.resize, owner, conversation_id, session_id, cols, rows)

    def stop(self, owner, conversation_id, session_id):
        return self._call(self.registry.stop, owner, conversation_id, session_id)

    def activate(self, owner, conversation_id, session_id, expected_registry_id, cols=100, rows=28):
        self.registry._require_registry(expected_registry_id)
        from .managed_environment_consumer import admit
        with self._admit(owner, conversation_id) as scope, admit(
                self.service, owner, conversation_id, scope['root']) as environment:
            self._grant(owner, scope, session_id)
            return self.registry.activate(owner, scope['project_id'], session_id, cols, rows,
                conversation_id=conversation_id, root=scope['root'], expected_registry_id=expected_registry_id,
                **({'environment': environment} if environment is not None else {}))

    def snapshot(self, owner, scope, session_id, expected_registry_id):
        self.registry._require_registry(expected_registry_id)
        with self._admit(owner, scope['conversation_id'], scope):
            self._grant(owner, scope, session_id)
            return self.registry.snapshot(owner, scope['project_id'], session_id,
                                          conversation_id=scope['conversation_id'], root=scope['root'])

    def seed(self, owner, operation_id, source_scope, target_scope, source_session_id, expected_registry_id):
        self.registry._require_registry(expected_registry_id)
        key = (owner, operation_id, source_session_id)
        with self.locked(owner), ExitStack() as admissions:
            previous = self._seeds.get(key)
            if previous is not None and (previous['source'] != source_scope or previous['target'] != target_scope):
                raise LedgerConflictError('终端继承操作来源或目标不可更改。')
            admissions.enter_context(self._admit(owner, target_scope['conversation_id'], target_scope))
            if previous is None:
                admissions.enter_context(self._admit(owner, source_scope['conversation_id'], source_scope))
                self._grant(owner, source_scope, source_session_id)
            else:
                # Registry-owned prior mapping proves seed already happened;
                # source closure/deletion must not recapture or replace child.
                self._grant(owner, target_scope, previous['session_id'])
            result = self.registry.seed(owner, operation_id, source_conversation_id=source_scope['conversation_id'],
                source_project_id=source_scope['project_id'], source_root=source_scope['root'], source_session_id=source_session_id,
                target_conversation_id=target_scope['conversation_id'], target_project_id=target_scope['project_id'],
                target_root=target_scope['root'], expected_registry_id=expected_registry_id)
            if previous is None:
                self._register(owner, target_scope, result['session']['id'])
                self._seeds[key] = {'source': deepcopy(source_scope), 'target': deepcopy(target_scope),
                                    'session_id': result['session']['id']}
            return result

    def close(self):
        with self.registry._lock:
            if not self._closed:
                self._closed = True
                self.registry.close()
