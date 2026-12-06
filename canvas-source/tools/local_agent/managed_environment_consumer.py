"""Private consumption of an actual successful managed-worktree setup.

This reader never executes setup, repairs a journal, or accepts public env/cwd
overrides. The caller has already admitted the conversation or dispatched task.
"""
from contextlib import contextmanager, ExitStack
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from .configuration_bundle import _hold_file
from .file_open_with import _directory_grant
from .local_environment_execution import digest, identity, validate_outcome
from .managed_worktree_restoration import _chain
from .skill_roots import SkillRoots
from .workspace import WorkspaceConflict

_TOKEN = object()
_LIMIT = 2 * 1024 * 1024


class AdmittedEnvironment:
    """A short lived, backend-only grant; values never enter public responses."""
    def __init__(self, token, service, owner, cid, cwd, receipt, raw, root, workspace, tip):
        if token is not _TOKEN:
            raise WorkspaceConflict('初始化环境缺少私有准入。')
        self._token, self._active = token, True
        self._service, self._owner, self._cid, self._cwd = service, owner, cid, str(cwd)
        self.receipt, self.raw = deepcopy(receipt), raw
        self.root, self.workspace, self.restoration = deepcopy(root), deepcopy(workspace), deepcopy(tip)

    def validate(self, service, owner, cid, cwd):
        if (self._token is not _TOKEN or not self._active or service is not self._service
                or (owner, cid, str(cwd)) != (self._owner, self._cid, self._cwd)):
            raise WorkspaceConflict('初始化环境准入已失效或不属于此执行。')

    def apply(self, service, owner, cid, cwd, environment):
        self.validate(service, owner, cid, cwd)
        result = dict(environment)
        delta = self.receipt['delta']
        keys = {key.upper() for key in (*delta['exclude'], *delta['set'])}
        result = {key: value for key, value in result.items() if key.upper() not in keys}
        result.update(delta['set'])
        return result


def _read(pins, path):
    for parent in (*reversed(path.parent.parents), path.parent):
        pins.enter_context(_directory_grant(parent))
    raw = _hold_file(pins, path, _LIMIT)
    return json.loads(raw), raw


def _result(pins, service, owner, row, setup, parent):
    operation_id = identity(setup['operation_id'])
    owner_root, scope = SkillRoots(service)._owner(owner)
    directory = owner_root / 'environment-executions' / operation_id
    operation, _ = _read(pins, directory / 'operation.json')
    result, result_raw = _read(pins, directory / 'result.json')
    request, spec = operation['request'], operation['spec']
    item = parent['environment']
    if (operation['schema_version'] != 1 or operation['owner_scope'] != scope
            or operation['operation_id'] != operation_id or operation['state'] != 'succeeded'
            or operation['process_closed'] is not True or operation.get('continued') is not False
            or request['worktree_id'] != row['id'] or request['stage'] != 'setup'
            or operation['request_sha256'] != digest(request) or operation['spec_sha256'] != digest(spec)
            or item['operation_id'] != operation_id or item['state'] != 'succeeded'
            or item['result_sha256'] != operation['result_sha256']
            or operation['result_sha256'] != hashlib.sha256(result_raw).hexdigest()
            or result['owner_scope'] != scope or result['operation_id'] != operation_id
            or result['request_sha256'] != operation['request_sha256']
            or result['spec_sha256'] != operation['spec_sha256']
            or result['result'] != operation['result']
            or spec['facts']['owner'] != owner or spec['facts']['worktree_id'] != row['id']
            or spec['facts']['root']['path'] != row['root']
            or spec['facts']['workspace']['path'] != row['workspace_root']):
        raise WorkspaceConflict('初始化环境结果缺少原创建操作的成功证明。')
    outcome = validate_outcome(result['result'], 'setup')
    if outcome.get('delta') is None:
        if any('receipt_sha256' in value for value in (setup, item, operation)):
            raise WorkspaceConflict('无环境差量的初始化出现了不一致回执。')
        return None
    receipt, raw = _read(pins, directory / 'receipt.json')
    expected = dict(schema_version=1, kind='managed_setup_environment', owner_scope=scope,
        worktree_id=row['id'], setup_operation_id=operation_id,
        root=spec['facts']['root'], workspace=spec['facts']['workspace'],
        selected_config=dict(path=spec['config_path'], revision=spec['config_revision']),
        cwd_relative_to_git_root=spec['cwd_relative_to_git_root'], script_sha256=spec['script_sha256'],
        status='succeeded', exit_code=0, delta=outcome['delta'])
    sha = hashlib.sha256(raw).hexdigest()
    if receipt != expected or any(value.get('receipt_sha256') != sha for value in (setup, item, operation)):
        raise WorkspaceConflict('初始化环境回执与原成功结果不一致。')
    return receipt, raw


def _directories(receipt, chain, row):
    root, workspace = deepcopy(receipt['root']), deepcopy(receipt['workspace'])
    for restored, _chat in chain:
        for current in (root, workspace):
            match = next((entry for entry in restored['directories'] if entry['path'] == current['path']), None)
            if match and current['identity'] == match['old_identity']:
                current['identity'] = deepcopy(match['new_identity'])
    if (root != dict(path=row['root'], identity=row['identity'])
            or workspace != dict(path=row['workspace_root'], identity=row['workspace_identity'])):
        raise WorkspaceConflict('初始化环境缺少连续的工作树恢复证明。')
    return root, workspace


@contextmanager
def admit(service, owner, conversation_id, cwd):
    """Read the current tree's original receipt under actual directory pins."""
    chat = service.n['load_conversation'](owner, conversation_id)
    if chat.get('id') != conversation_id:
        raise WorkspaceConflict('初始化环境聊天身份不一致。')
    binding = chat.get('managed_worktree_binding')
    if binding is None:
        yield None
        return
    trees = service.worktrees()
    trees.execution_binding(owner, chat)
    with ExitStack() as pins:
        # Only the short reader holds owner/Git locks. Immutable receipt and
        # directory pins survive until the consumer has finished spawning.
        with trees.lifecycle()._locked(owner, binding['worktree_id']) as row:
            if row['status'] != 'ready' or Path(row['workspace_root']) != Path(cwd):
                raise WorkspaceConflict('初始化环境不属于当前已受理工作目录。')
            state = trees._read(owner)
            parent = state['operations'].get(row.get('create_operation'), {})
            environment = row.get('environment')
            if environment is None:
                yield None
                return
            setup = environment['setup']
            if setup['state'] in ('not_requested', 'continued'):
                if setup.get('receipt_sha256') is not None:
                    raise WorkspaceConflict('未成功初始化的工作树不能继承环境差量。')
                yield None
                return
            if (setup['state'] != 'succeeded' or parent.get('kind') != 'create'
                    or parent.get('worktree_id') != row['id'] or parent.get('state') != 'ready'
                    or parent.get('environment', {}).get('stage') != 'setup'):
                raise WorkspaceConflict('工作树初始化尚无可消费的成功结果。')
            completed = _result(pins, service, owner, row, setup, parent)
            if completed is None:
                yield None
                return
            receipt, raw = completed
            chain = _chain(service, owner, chat, row) if row.get('restoration') else []
            root, workspace = _directories(receipt, chain, row)
            for value in (root, workspace):
                path = Path(value['path'])
                for directory in (*reversed(path.parents), path):
                    actual = pins.enter_context(_directory_grant(directory))
                if list(actual) != value['identity']:
                    raise WorkspaceConflict('初始化环境实际目录身份已变化。')
            # A bound child may be created after setup; execution_binding above
            # supplies its own fork/attach proof, never the receipt alone.
            trees.execution_binding(owner, service.n['load_conversation'](owner, conversation_id))
            grant = AdmittedEnvironment(_TOKEN, service, owner, conversation_id, cwd,
                receipt, raw, root, workspace, row.get('restoration'))
        try:
            yield grant
        finally:
            grant._active = False
