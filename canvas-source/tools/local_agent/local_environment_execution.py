"""Private W04 script journal candidate; no HTTP or worktree mutation entrypoint.

admit(owner, tree_id, stage) is a server-owned context manager. It must freshly
verify the managed operation/owner and hold its activity reservation while active;
it must not hold a thread-owned registry mutex during the script or cleanup retry.
it yields owner, worktree_id, revision, source/root/workspace {path, identity}.
This constructor/callback is not a public authority. The isolated owner
coordinator supplies its source-metadata mapping only from a private create row.
"""
from contextlib import contextmanager, ExitStack
import hashlib
import json
from pathlib import Path
import re
import threading
import time

from tools.local_agent.artifact_access import file_identity, open_registered_file
from tools.local_agent.file_open_with import _directory_grant
from tools.local_agent.skill_roots import SkillRoots
from tools.local_agent.workspace import WorkspaceConflict
from tools.workspace_state import atomic_json
from .local_environments import LocalEnvironments, platform_actions, selected_script
from .local_environment_process import UnconfirmedExit, environment_delta, run_windows


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def clone(value):
    return json.loads(json.dumps(value, allow_nan=False))


def identity(value):
    if not isinstance(value, str) or re.fullmatch('[0-9a-f]{32}', value) is None:
        raise ValueError('Invalid environment operation or worktree identity')
    return value


def validate_outcome(value, stage):
    value = clone(value)
    if (not isinstance(value, dict) or value.get('state') not in {'succeeded', 'failed', 'cancelled'}
            or value.get('process_closed') is not True
            or (value.get('exit_code') is not None and type(value['exit_code']) is not int)
            or (value['state'] == 'succeeded' and value.get('exit_code') != 0)
            or (value['state'] == 'failed' and value.get('exit_code') == 0)):
        raise ValueError('Unconfirmed or inconsistent script result')
    delta = value.get('delta')
    if delta is not None:
        if (stage != 'setup' or value['state'] != 'succeeded' or not isinstance(delta, dict)
                or set(delta) != {'version', 'set', 'exclude'} or type(delta['version']) is not int
                or delta['version'] != 1 or not isinstance(delta['set'], dict)
                or not isinstance(delta['exclude'], list) or any(not isinstance(key, str) for key in delta['exclude'])
                or len({key.upper() for key in delta['exclude']}) != len(delta['exclude'])
                or {key.upper() for key in delta['exclude']} & {key.upper() for key in delta['set']}):
            raise ValueError('Only a successful setup can publish a valid environment delta')
        normalized, omitted = environment_delta({key: 'owned-before' for key in delta['exclude']}, delta['set'])
        if omitted or normalized != delta:
            raise ValueError('Environment delta contains disallowed or ambiguous names')
    return value


class LocalEnvironmentExecutions:
    def __init__(self, service, admit, *, process=run_windows):
        self.service, self.admit, self.process = service, admit, process
        self._lock = threading.RLock()
        self._live, self._retained = {}, {}

    @contextmanager
    def _directory(self, owner, operation_id, *, create=False):
        owner_root, scope = SkillRoots(self.service)._owner(owner)
        directory = owner_root / 'environment-executions' / identity(operation_id)
        with ExitStack() as pins:
            for part in (*reversed(directory.parents), directory):
                if create and part.is_relative_to(owner_root):
                    part.mkdir(exist_ok=True)
                pins.enter_context(_directory_grant(part))
            yield directory, scope

    @staticmethod
    def _bytes(path):
        with open_registered_file(path, file_identity(path.lstat())) as stream:
            return stream.read()

    def _read(self, path):
        return json.loads(self._bytes(path))

    def _record(self, directory, owner_scope):
        row = self._read(directory / 'operation.json')
        if (row.get('schema_version') != 1 or row.get('owner_scope') != owner_scope
                or row.get('operation_id') != directory.name
                or row.get('request_sha256') != digest(row.get('request'))
                or row.get('spec_sha256') != digest(row.get('spec'))):
            raise WorkspaceConflict('环境操作记录或所属用户不一致。')
        return row

    @contextmanager
    def _scope(self, owner, request):
        with self.admit(owner, request['worktree_id'], request['stage']) as facts:
            facts = clone(facts)
            if facts.get('owner') != owner or facts.get('worktree_id') != request['worktree_id'] or not facts.get('revision'):
                raise WorkspaceConflict('环境执行来源与当前工作树不一致。')
            with ExitStack() as held:
                for name in ('source', 'root', 'workspace'):
                    item = facts[name]
                    path = Path(item['path'])
                    if not path.is_absolute() or '..' in path.parts:
                        raise WorkspaceConflict('环境目录必须是已验证的绝对路径。')
                    for directory in (*reversed(path.parents), path):
                        actual = held.enter_context(_directory_grant(directory))
                    if list(actual) != item['identity']:
                        raise WorkspaceConflict('环境执行目录身份已改变。')
                root, workspace = Path(facts['root']['path']), Path(facts['workspace']['path'])
                if not workspace.is_relative_to(root):
                    raise WorkspaceConflict('环境工作目录不属于当前工作树。')
                metadata = LocalEnvironments(root, workspace, root_identity=facts['root']['identity'],
                                             workspace_identity=facts['workspace']['identity'])
                origin = facts.get('configuration_origin')
                if origin is not None:
                    if set(origin) != {'kind', 'workspace'} or origin['kind'] != 'source':
                        raise WorkspaceConflict('环境配置来源无效。')
                    source_cwd = Path(origin['workspace']['path'])
                    if not source_cwd.is_relative_to(Path(facts['source']['path'])):
                        raise WorkspaceConflict('源配置工作目录不属于已验证的源仓库。')
                    for directory in (*reversed(source_cwd.parents), source_cwd):
                        actual = held.enter_context(_directory_grant(directory))
                    if list(actual) != origin['workspace']['identity']:
                        raise WorkspaceConflict('源配置工作目录身份已改变。')
                    metadata = LocalEnvironments(Path(facts['source']['path']), source_cwd,
                        root_identity=facts['source']['identity'], workspace_identity=list(actual))
                yield facts, metadata, held

    def _spec(self, request, facts, metadata, held):
        selected = metadata.execution_selection(request['config_path'], request['config_revision'])
        environment = selected['environment']['environment']
        if request['stage'] == 'action':
            actions = platform_actions(environment, 'win32')
            index = request.get('action_index')
            if type(index) is not int or index < 0 or index >= len(actions):
                raise ValueError('请选择当前平台的有效环境动作。')
            script, action = actions[index]['command'], actions[index]
        else:
            script, action = selected_script(environment, request['stage'], 'win32') or '', None
        # Desktop T0 always resolves the parsed relative cwd against the actual
        # target worktree, including when VTe keeps the source config location.
        cwd = Path(facts['root']['path']) / selected['environment']['cwdRelativeToGitRoot']
        if not cwd.is_relative_to(Path(facts['root']['path'])) or '..' in cwd.parts:
            raise WorkspaceConflict('脚本工作目录不属于当前工作树。')
        for directory in (*reversed(cwd.parents), cwd):
            cwd_identity = held.enter_context(_directory_grant(directory))
        return dict(facts=facts, stage=request['stage'], source_root=facts['source']['path'],
            root=facts['root']['path'], cwd=str(cwd), cwd_identity=list(cwd_identity),
            config_path=request['config_path'], config_revision=selected['revision'],
            cwd_relative_to_git_root=selected['environment']['cwdRelativeToGitRoot'],
            script=script, script_sha256=hashlib.sha256(script.encode()).hexdigest(), action=action)

    def prepare(self, owner, operation_id, *, worktree_id, stage, config_path, config_revision,
                action_index=None, retry_of=None):
        if stage not in {'setup', 'cleanup', 'action'} or (stage != 'action' and action_index is not None):
            raise ValueError('Invalid environment execution stage')
        request = dict(worktree_id=identity(worktree_id), stage=stage, config_path=str(config_path),
                       config_revision=config_revision, action_index=action_index, retry_of=retry_of)
        identity(operation_id)
        if retry_of is not None:
            identity(retry_of)
            if retry_of == operation_id:
                raise ValueError('Explicit retry requires a new operation identity')
        with self._lock, self._directory(owner, operation_id, create=True) as (directory, scope):
            if (directory / 'operation.json').exists():
                row = self._recover(directory, scope)
                if row['request'] != request:
                    raise WorkspaceConflict('环境操作标识已用于其他请求。')
                return clone(row)
            if retry_of is not None:
                previous = self.status(owner, retry_of)
                if (previous['request']['worktree_id'] != worktree_id or previous['request']['stage'] != stage
                        or previous['state'] not in {'failed', 'cancelled'} or previous.get('process_closed') is not True):
                    raise WorkspaceConflict('此环境操作尚不能重试。')
            with self._scope(owner, request) as (facts, metadata, held):
                spec = self._spec(request, facts, metadata, held)
                row = dict(schema_version=1, owner_scope=scope, operation_id=operation_id,
                    request=request, request_sha256=digest(request), spec=spec, spec_sha256=digest(spec),
                    state='pending', process_closed=True, continued=False, created_at_ms=time.time_ns() // 1000000)
                atomic_json(directory / 'operation.json', row)
            return clone(row)

    def _commit_result(self, directory, row, value):
        if (value.get('owner_scope') != row['owner_scope'] or value.get('operation_id') != row['operation_id']
                or value.get('request_sha256') != row['request_sha256'] or value.get('spec_sha256') != row['spec_sha256']):
            raise WorkspaceConflict('环境操作结果与原请求不一致。')
        result = validate_outcome(value['result'], row['request']['stage'])
        if result['state'] == 'succeeded' and row['request']['stage'] == 'setup' and result.get('delta') is not None:
            spec = row['spec']
            receipt = dict(schema_version=1, kind='managed_setup_environment', owner_scope=row['owner_scope'],
                worktree_id=row['request']['worktree_id'], setup_operation_id=row['operation_id'],
                root=spec['facts']['root'], workspace=spec['facts']['workspace'],
                selected_config=dict(path=spec['config_path'], revision=spec['config_revision']),
                cwd_relative_to_git_root=spec['cwd_relative_to_git_root'], script_sha256=spec['script_sha256'],
                status='succeeded', exit_code=0, delta=result['delta'])
            if (directory / 'receipt.json').exists():
                if self._read(directory / 'receipt.json') != receipt:
                    raise WorkspaceConflict('初始化环境回执已改变。')
            else:
                atomic_json(directory / 'receipt.json', receipt)
            raw = self._bytes(directory / 'receipt.json')
            if json.loads(raw) != receipt:
                raise WorkspaceConflict('初始化环境回执在提交时改变。')
            row['receipt_sha256'] = hashlib.sha256(raw).hexdigest()
        raw = self._bytes(directory / 'result.json')
        if json.loads(raw) != value:
            raise WorkspaceConflict('环境操作结果在提交时改变。')
        row.update(state=result['state'], process_closed=True, result_sha256=hashlib.sha256(raw).hexdigest(),
                   finished_at_ms=value['finished_at_ms'], result=result)
        atomic_json(directory / 'operation.json', row)
        return row

    def _recover(self, directory, scope):
        row = self._record(directory, scope)
        if (directory / 'result.json').is_file():
            raw = self._bytes(directory / 'result.json')
            value = json.loads(raw)
            if row.get('result_sha256') == hashlib.sha256(raw).hexdigest():
                if row.get('result') != value.get('result') or row['state'] != value['result']['state']:
                    raise WorkspaceConflict('环境操作已提交状态与结果不一致。')
                return row
            return self._commit_result(directory, row, value)
        if row['state'] == 'running' and (scope, directory.name) not in self._live:
            row.update(state='unknown', process_closed=False, error='Interrupted execution requires inspection')
            atomic_json(directory / 'operation.json', row)
        return row

    def status(self, owner, operation_id):
        with self._lock, self._directory(owner, operation_id) as (directory, scope):
            return clone(self._recover(directory, scope))

    def cancel(self, owner, operation_id):
        with self._lock, self._directory(owner, operation_id) as (directory, scope):
            row = self._recover(directory, scope)
            if row['state'] == 'pending':
                row.update(state='cancelled', process_closed=True, finished_at_ms=time.time_ns() // 1000000)
            elif row['state'] == 'running':
                row['cancel_requested'] = True
            atomic_json(directory / 'operation.json', row)
            cancel = self._live.get((scope, operation_id))
            if cancel is not None:
                cancel.set()
            return clone(row)

    def continue_failed_setup(self, owner, operation_id):
        with self._lock, self._directory(owner, operation_id) as (directory, scope):
            row = self._recover(directory, scope)
            if (row['request']['stage'] != 'setup' or row['state'] not in {'failed', 'cancelled'}
                    or row.get('process_closed') is not True):
                raise WorkspaceConflict('仅已确认结束的初始化失败可以继续登记。')
            row['continued'] = True  # Never turns failed/cancelled into success.
            atomic_json(directory / 'operation.json', row)
            return clone(row)

    def run(self, owner, operation_id):
        scopes, retained = ExitStack(), False
        try:
            directory, scope = scopes.enter_context(self._directory(owner, operation_id))
            key = scope, operation_id
            with self._lock:
                row = self._recover(directory, scope)
                if row['state'] != 'pending' or key in self._live:
                    return clone(row)
                cancel = self._live[key] = threading.Event()
            closed = False
            try:
                facts, metadata, held = scopes.enter_context(self._scope(owner, row['request']))
                spec = self._spec(row['request'], facts, metadata, held)
                if spec != row['spec']:
                    raise WorkspaceConflict('环境执行来源已改变，请创建新的操作。')
                with self._lock:
                    row = self._record(directory, scope)
                    if row['state'] != 'pending' or cancel.is_set():
                        return clone(row)
                    row.update(state='running', process_closed=False, started_at_ms=time.time_ns() // 1000000)
                    atomic_json(directory / 'operation.json', row)
                def started(process):
                    with self._lock:
                        current = self._record(directory, scope)
                        current['process'] = process
                        atomic_json(directory / 'operation.json', current)
                output_bytes = 0
                def output(stream, text):
                    nonlocal output_bytes
                    if stream not in {'stdout', 'stderr'}:
                        raise ValueError('Invalid environment log stream')
                    with self._lock:
                        raw = (stream + ': ' + text).encode('utf-8')[:max(0, 1024 * 1024 - output_bytes)]
                        with (directory / 'output.log').open('ab') as log:
                            log.write(raw)
                        output_bytes += len(raw)
                result = validate_outcome(self.process(spec, directory, cancel, started, output), spec['stage'])
                closed = True
                value = dict(schema_version=1, owner_scope=scope, operation_id=operation_id,
                    request_sha256=row['request_sha256'], spec_sha256=row['spec_sha256'], result=result,
                    finished_at_ms=time.time_ns() // 1000000)
                with self._lock:
                    atomic_json(directory / 'result.json', value)  # Durable result before acknowledgement.
                    return clone(self._commit_result(directory, self._record(directory, scope), value))
            except BaseException as error:
                with self._lock:
                    current = self._record(directory, scope)
                    if isinstance(error, UnconfirmedExit):
                        error.lease.pins.callback(scopes.close)
                        self._retained[key] = error.lease
                        retained = True
                    if current['state'] == 'running' and not (directory / 'result.json').is_file():
                        current.update(state='unknown', process_closed=closed, error=type(error).__name__)
                        atomic_json(directory / 'operation.json', current)
                raise
            finally:
                with self._lock:
                    self._live.pop(key, None)
        finally:
            if not retained:
                scopes.close()

    def retry_cleanup(self, owner, operation_id):
        """Retry only owned process cleanup. Never launch or infer script success."""
        with self._lock, self._directory(owner, operation_id) as (directory, scope):
            row = self._recover(directory, scope)
            lease = self._retained.get((scope, operation_id))
            if lease is not None:
                lease.close()
                self._retained.pop((scope, operation_id))
                row['process_closed'] = True
                atomic_json(directory / 'operation.json', row)
            return clone(row)
