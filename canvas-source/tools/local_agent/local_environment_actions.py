"""Explicit environment actions running in conversation-owned ConPTY sessions."""
from contextlib import contextmanager, ExitStack
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re

from .file_open_with import _directory_grant, _directory_identity
from .ledger import LedgerConflictError
from .local_environments import LocalEnvironments, environment_root, platform_actions
from .managed_environment_consumer import admit


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(',', ':')).encode('utf-8')).hexdigest()


class LocalEnvironmentActions:
    def __init__(self, terminals):
        self.terminals, self.service = terminals, terminals.service
        self._operations = {}

    @contextmanager
    def _metadata(self, owner, conversation_id, scope):
        conversation = self.service.n['load_conversation'](owner, conversation_id)
        binding = conversation.get('managed_worktree_binding')
        workspace = Path(scope['root'])
        with ExitStack() as held:
            revision = None
            if binding is not None:
                trees = self.service.worktrees()
                held.enter_context(trees.lock)
                row = trees._record(owner, binding['worktree_id'])
                trees._facts(owner, row)
                if row['workspace_root'] != scope['root'] or row['status'] != 'ready':
                    raise LedgerConflictError('动作所属工作树已变化。')
                root, root_identity = Path(row['root']), row['identity']
                revision = row['revision']
            else:
                root = environment_root(workspace)
                self.service.workdir(root)
                root_identity = _directory_identity(root)
            metadata = LocalEnvironments(root, workspace, root_identity=root_identity,
                workspace_identity=scope['root_identity'])
            held.enter_context(metadata._scope())
            yield metadata, _digest({'scope': scope, 'tree_revision': revision})

    def list(self, owner, conversation_id):
        with self.terminals._admit(owner, conversation_id) as scope:
            with self._metadata(owner, conversation_id, scope) as (metadata, revision):
                entries = []
                for item in metadata.discover():
                    value = deepcopy(item)
                    value['revision'] = metadata.read(value['configPath'])['revision']
                    if value['type'] == 'success':
                        value['environment']['actions'] = platform_actions(value['environment'], 'win32')
                    entries.append(value)
                return dict(scope_revision=revision, registry_id=scope['registry_id'],
                    environments=entries)

    def run(self, owner, conversation_id, data):
        return self._run(owner, conversation_id, data, setup=False)

    def run_setup(self, owner, conversation_id, data):
        return self._run(owner, conversation_id, data, setup=True)

    def _run(self, owner, conversation_id, data, *, setup):
        required = {'operation_id', 'expected_registry_id', 'scope_revision',
                    'config_path', 'config_revision'}
        if not setup:
            required.add('action_index')
        if (not isinstance(data, dict) or not required <= set(data)
                or set(data) - required - {'cols', 'rows', 'shell'}
                or not isinstance(data['operation_id'], str)
                or re.fullmatch(r'[A-Za-z0-9_-]{8,100}', data['operation_id']) is None
                or (not setup and (type(data['action_index']) is not int or data['action_index'] < 0))):
            raise ValueError('动作运行仅接受当前配置选择、索引和操作标识。')
        registry = self.terminals.registry
        registry._require_registry(data['expected_registry_id'])
        key = (owner, data['operation_id'])
        signature = {'conversation_id': conversation_id, 'kind': 'setup' if setup else 'action', **data}
        # The owner/conversation lock serializes action Run and scope changes.
        with self.terminals._admit(owner, conversation_id) as scope:
            previous = self._operations.get(key)
            if previous is not None:
                if previous['request'] != signature:
                    raise LedgerConflictError('此动作操作标识已用于另一配置或请求。')
                return {**deepcopy(previous['result']), 'replayed': True}
            with self._metadata(owner, conversation_id, scope) as (metadata, revision):
                if revision != data['scope_revision']:
                    raise LedgerConflictError('动作工作区已变化，请重新读取。')
                selected = metadata.execution_selection(data['config_path'], data['config_revision'])
                if setup:
                    # Compact setup runs the saved default script in the current
                    # workspace, matching the source onSetupSaved callback.
                    command = selected['environment']['environment']['setup']['script']
                    if not command.strip():
                        raise ValueError('请先保存非空的默认初始化脚本。')
                    action = {'command': command, 'name': '项目初始化'}
                    cwd = Path(scope['root'])
                    slot = _digest([os.path.normcase(str(cwd)), 'environmentSetup'])
                else:
                    actions = platform_actions(selected['environment']['environment'], 'win32')
                    if data['action_index'] >= len(actions):
                        raise ValueError('所选动作已不存在。')
                    action = actions[data['action_index']]
                    cwd = Path(selected['cwd'])
                    slot = _digest([os.path.normcase(str(Path(data['config_path']))), data['action_index']])
                cols, rows, shell = data.get('cols'), data.get('rows'), data.get('shell', 'powershell')
                registry.dimensions(data.get('cols', 100), data.get('rows', 28))
                if shell not in registry._shell_commands():
                    raise ValueError('所选终端 Shell 不可用。')
                if len(self._operations) >= 1024:
                    raise LedgerConflictError('当前终端实例动作记录已满；未丢弃原记录或重复运行。')
                cwd_identity = _directory_identity(cwd)
                with _directory_grant(cwd) as identity, admit(
                        self.service, owner, conversation_id, scope['root']) as environment:
                    if identity != cwd_identity:
                        raise LedgerConflictError('动作目录身份已变化。')
                    # Reserve before any process effect. A lost response cannot
                    # turn an exact request replay into another command.
                    result = dict(operation_id=data['operation_id'], registry_id=registry.registry_id,
                        state='unknown', session=None, replayed=False, generation=None)
                    record = {'request': deepcopy(signature), 'result': result}
                    self._operations[key] = record
                    try:
                        session = registry.run_action(owner, scope['project_id'], scope['root'],
                            conversation_id=conversation_id, slot=slot, command=action['command'],
                            title=action['name'], cwd=cwd, cols=cols, rows=rows, shell=shell,
                            **({'environment': environment} if environment is not None else {}))
                        self.terminals._register(owner, scope, session['id'])
                        result.update(session=session, generation=session['generation'],
                            state='running' if session['running'] else 'unknown')
                        if not session['running']:
                            result['error'] = session['reason']
                    except Exception:
                        # No command or environment value is exposed in diagnostics.
                        result.update(state='unknown', error='动作启动状态未确认；未自动重复运行。')
                    return deepcopy(result)
