"""Cron workspaces: existing W02 operations plus a private source admission.

No model dispatch or second task owner lives here. Private captures are stored in
the scheduler's owner SQLite database and never returned by schedule/run routes.
"""
from copy import deepcopy
from contextlib import closing
from pathlib import Path
import sqlite3

from .configuration import AdmissionCapture, Configuration
from .file_open_with import _directory_identity
from .local_environments import LocalEnvironments
from .managed_worktrees import git_root
from .workspace import ProjectWorkspace, WorkspaceConflict


class WorkspacePending(WorkspaceConflict):
    """Query the same W02 operation next tick; never allocate another identity."""


def validate_settings(value):
    environment = value.get('execution_environment', 'local')
    if environment not in ('local', 'worktree'):
        raise ValueError('请选择本地或工作树运行环境。')
    setup = value.get('local_environment')
    if setup is not None:
        from .managed_worktree_environments import ManagedWorktreeEnvironments
        ManagedWorktreeEnvironments.selection(setup)
        if environment != 'worktree' or not value.get('project_id'):
            raise ValueError('工作树初始化需要选择本机项目。')
    if value.get('mode') == 'followup' and (environment != 'local' or setup is not None):
        raise ValueError('跟进任务继承原聊天工作区。')


def _source(service, owner, project_id):
    source = service.project_store(owner).snapshot(project_id)
    if source['record'] is None:
        raise KeyError(project_id)
    cwd = Path(service.workdir(source['record']['path']))
    probe = ProjectWorkspace._git(cwd, ['rev-parse', '--is-inside-work-tree'], check=False)
    root = git_root(cwd) if probe.returncode == 0 and probe.stdout.strip() == b'true' else None
    if root is not None:
        service.workdir(root)
    return source, cwd, root


def environment_options(service, owner, project_id):
    if not project_id:
        return {'git': False, 'environments': []}
    source, cwd, root = _source(service, owner, project_id)
    environments = []
    if root is not None:
        reader = LocalEnvironments(root, cwd, root_identity=_directory_identity(root),
                                   workspace_identity=_directory_identity(cwd))
        for item in reader.discover():
            if item['type'] == 'success':
                value = reader.read(item['configPath'])
                environments.append({'name': item['environment']['name'], 'config_path': item['configPath'],
                                     'config_revision': value['revision']})
    return {'git': root is not None, 'project_revision': source['revision'], 'environments': environments}


def validate_selection(service, owner, config):
    validate_settings(config)
    selected = config.get('local_environment')
    if selected is not None:
        options = environment_options(service, owner, config.get('project_id'))
        if not any({key: item[key] for key in selected} == selected for item in options['environments']):
            raise WorkspaceConflict('所选初始化配置已改变，请重新选择。')


def _default_ref(root):
    """Use only local remote-HEAD metadata; no fetch or remote network query."""
    remotes = ProjectWorkspace._git(root, ['remote']).stdout.decode().splitlines()
    for remote in sorted(remotes, key=lambda name: (name != 'origin', name)):
        result = ProjectWorkspace._git(root, ['symbolic-ref', '--quiet', 'refs/remotes/' + remote + '/HEAD'], check=False)
        if result.returncode == 0:
            ref = result.stdout.decode().strip()
            ProjectWorkspace._git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
            return ref
    ProjectWorkspace._git(root, ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'])
    return 'HEAD'


def _pack(value):
    if isinstance(value, Path):
        return ['path', str(value)]
    if isinstance(value, bytes):
        return ['bytes', value.hex()]
    if isinstance(value, dict):
        return ['dict', [[key, _pack(item)] for key, item in value.items()]]
    if isinstance(value, (list, tuple)):
        return ['list', [_pack(item) for item in value]]
    return ['value', value]


def _unpack(value):
    kind, value = value
    if kind == 'path':
        return Path(value)
    if kind == 'bytes':
        return bytes.fromhex(value)
    if kind == 'dict':
        return {key: _unpack(item) for key, item in value}
    if kind == 'list':
        return [_unpack(item) for item in value]
    if kind != 'value':
        raise WorkspaceConflict('自动化配置捕获格式已改变。')
    return value


def _capture_record(capture):
    capture.verify()
    return {'seal': capture._seal, 'value': _pack({key: getattr(capture, key) for key in
        ('owner', 'project_id', 'revision', 'defaults', 'captured', 'policy', 'explicit_access_mode')})}


def _capture(value):
    result = AdmissionCapture(**_unpack(value['value']))
    if result._seal != value['seal']:
        raise WorkspaceConflict('自动化原配置捕获已改变。')
    result.verify()
    return result


def _operation(trees, owner, request, kind, tree_id=None):
    try:
        result = trees.operation(owner, request['operation_id'])
    except KeyError:
        result = trees.create(owner, request) if kind == 'create' else trees.new_chat(owner, tree_id, request)
    else:
        with trees.lock:
            original = trees._read(owner)['operations'][request['operation_id']]
            expected = request if kind == 'create' else {'worktree_id': tree_id, **request}
            if original['kind'] != kind or original['request'] != expected:
                raise WorkspaceConflict('自动化操作标识已用于其他工作区请求。')
        state = result['operation']['state']
        # These existing W02 paths resume their original journal/registration.
        if kind == 'create' and state in ('created', 'environment_pending', 'environment_running'):
            result = trees.create(owner, request)
        elif kind == 'new_chat' and state in ('registering', 'registration_failed'):
            result = trees.new_chat(owner, tree_id, request)
    if result['operation']['state'] != 'ready':
        raise WorkspacePending('正在核对原工作树操作：' + result['operation']['id'] + '（' + result['operation']['state'] + '）')
    return result


def prepare(service, owner, store, run):
    """Called after scheduler admission and before its single existing start."""
    automation, request = run['automation'], run['request']
    if automation.get('kind') != 'cron' or automation.get('execution_environment') != 'worktree':
        return request
    state = store.workspace(run['id'])
    if state is None:
        if not request.get('project_id'):
            state = {'effective': 'local', 'reason': 'projectless'}
        else:
            source, cwd, root = _source(service, owner, request['project_id'])
            if root is None:
                state = {'effective': 'local', 'reason': 'not_git'}
            else:
                configuration = Configuration(service)
                capture = configuration.capture_admission(owner, request['project_id'], request['chat_defaults_revision'],
                    explicit_access_mode=request.get('access_mode', 'full_access') if request.get('permission_source') == 'explicit' else None)
                body = {'project_id': request['project_id'], 'project_revision': source['revision'],
                        'operation_id': 'automation-tree-' + run['id'], 'upstream_refresh_mode': 'never',
                        'starting_state': {'type': 'branch', 'ref': _default_ref(root)}}
                if automation.get('local_environment') is not None:
                    body['environment'] = deepcopy(automation['local_environment'])
                    validate_selection(service, owner, {'execution_environment': 'worktree',
                        'project_id': request['project_id'], 'local_environment': body['environment']})
                configuration.verify_admission(capture)
                state = {'effective': 'worktree', 'source_project': source, 'source_root': str(root),
                         'source_identity': list(_directory_identity(root)), 'capture': _capture_record(capture),
                         'create_request': body}
        store.freeze_workspace(run['id'], None, state)
    if state['effective'] == 'local':
        return request
    if 'request' in state:
        return store.workspace_request(run['id'], run['request'], state['request'])
    capture = _capture(state['capture'])
    Configuration(service).verify_admission(capture)
    if (service.project_store(owner).snapshot(capture.project_id) != state['source_project'] or
            list(_directory_identity(Path(state['source_root']))) != state['source_identity']):
        raise WorkspaceConflict('自动化源项目在创建前已改变。')
    trees = service.worktrees()
    created = _operation(trees, owner, state['create_request'], 'create')
    if 'chat_request' not in state:
        after = {**state, 'tree_id': created['worktree']['id'],
                 'chat_request': {'revision': created['worktree']['revision'], 'operation_id': 'automation-chat-' + run['id']}}
        store.freeze_workspace(run['id'], state, after)
        state = after
    chat = _operation(trees, owner, state['chat_request'], 'new_chat', state['tree_id'])
    conversation = chat['conversation']
    if conversation.get('messages') or service.manager(owner).list_tasks(conversation['id']):
        raise WorkspaceConflict('自动化新聊天已有历史，未提交任务。')
    execution = trees.execution_binding(owner, conversation)
    target = {'conversation_id': conversation['id'], 'project_id': execution['id'], 'workdir': execution['path'],
              'root': created['worktree']['root'], 'identity': list(_directory_identity(Path(execution['path'])))}
    from .conversation_workspaces import project_workspace
    source_workspace = project_workspace(service, owner, state['source_project']['record'])
    target_workspace = project_workspace(service, owner, execution)
    target_workspace['roots'] = [*target_workspace['roots'], *[item for item in source_workspace['roots']
        if item not in target_workspace['roots']]]
    body = {**request, 'conversation_id': conversation['id']}
    after = {**state, 'target': target, 'request': body, 'workspace': target_workspace}
    store.freeze_workspace(run['id'], state, after)
    return store.workspace_request(run['id'], request, body)


_TOKEN = object()


class AutomationTarget:
    """Private bridge, created only from the exact owner run and W02 receipts."""
    def __init__(self, token, service, owner, store, run_id, state):
        if token is not _TOKEN:
            raise WorkspaceConflict('自动化目标缺少原操作证明。')
        self.service, self.owner, self.store, self.run_id = service, owner, store, run_id
        self.state = deepcopy(state)
        self.capture = _capture(state['capture'])

    def verify(self, conversation_id, project_id, workdir, *, fresh=True):
        state, target = self.state, self.state['target']
        if self.store.workspace(self.run_id) != state or self.capture.owner != self.owner or self.capture.project_id != state['create_request']['project_id'] or (
                conversation_id, project_id, str(workdir)) != (target['conversation_id'], target['project_id'], target['workdir']):
            raise WorkspaceConflict('自动化目标或原运行记录已改变。')
        self.capture.verify()
        if self.service.project_store(self.owner).snapshot(self.capture.project_id) != state['source_project']:
            raise WorkspaceConflict('自动化来源授权已改变。')
        if list(_directory_identity(Path(state['source_root']))) != state['source_identity']:
            raise WorkspaceConflict('自动化源仓库身份已改变。')
        trees = self.service.worktrees()
        with trees.lock:
            operations = trees._read(self.owner)['operations']
            for kind, body in (('create', state['create_request']), ('new_chat', state['chat_request'])):
                operation = operations.get(body['operation_id'])
                expected = body if kind == 'create' else {'worktree_id': state['tree_id'], **body}
                if operation is None or operation['kind'] != kind or operation['state'] != 'ready' or operation['request'] != expected:
                    raise WorkspaceConflict('自动化工作树原操作未完成或已改变。')
        chat = self.service.n['load_conversation'](self.owner, conversation_id)
        execution = trees.execution_binding(self.owner, chat)
        if (execution['id'], execution['path']) != (project_id, str(workdir)) or list(_directory_identity(Path(workdir))) != target['identity']:
            raise WorkspaceConflict('自动化工作区绑定已改变。')
        if fresh and (chat.get('messages') or self.service.manager(self.owner).list_tasks(conversation_id)):
            raise WorkspaceConflict('自动化新聊天已有历史，不能重新派发。')

    def project_layers(self, capture, cwd):
        target = self.state['target']
        self.verify(target['conversation_id'], target['project_id'], cwd)
        if capture._seal != self.capture._seal:
            raise WorkspaceConflict('自动化配置不是原来源捕获。')
        source, root = Path(self.state['source_root']), Path(target['root'])
        result = []
        for item in capture.captured['documents']:
            if item['id'] in ('user', 'user-base'):
                continue
            folder = item['path'].parent
            if not folder.is_relative_to(source):
                raise WorkspaceConflict('自动化源配置层超出原仓库，不能映射到工作树。')
            result.append({'dot_codex_folder': str(root / folder.relative_to(source)),
                           'content': item['current']['content'], 'enabled': item.get('enabled', True)})
        return result


def target_for_request(service, owner, data):
    from .automation_execution import is_run_request
    if not is_run_request(service, owner, data):
        key = data.get('idempotency_key', '')
        database = service.directory(owner) / 'tasks.sqlite'
        if isinstance(key, str) and key.startswith('schedule-') and database.is_file():
            with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_runs'").fetchone() and db.execute(
                        'SELECT 1 FROM schedule_runs WHERE id=?', (key[9:],)).fetchone():
                    raise WorkspaceConflict('自动化提交必须保留原运行请求，不能改写后重发。')
        return None
    store = service.schedules().store(owner)
    run_id = data['idempotency_key'][9:]
    state = store.workspace(run_id)
    run = store.archive_run(run_id)
    if state is None:
        if run['automation'].get('kind') == 'cron' and run['automation'].get('execution_environment') == 'worktree':
            raise WorkspaceConflict('自动化工作区尚未准备，请查询原运行记录。')
        return None
    if state['effective'] == 'local':
        return None
    if state.get('request') != data or 'target' not in state:
        raise WorkspaceConflict('自动化原目标尚未准备完成。')
    return AutomationTarget(_TOKEN, service, owner, store, run_id, state)


def workspace_for_task(service, owner, task, metadata):
    """Feed existing turn/start workspace roots, preserving native permissions."""
    key = metadata.get('idempotency_key', '')
    if not isinstance(key, str) or not key.startswith('schedule-'):
        return None
    store = service.schedules().store(owner)
    state = store.workspace(key[9:])
    if state is None or state['effective'] != 'worktree':
        return None
    run = store.archive_run(key[9:])
    if (run['automation'].get('kind') != 'cron' or run['task_id'] not in (None, task['id'])
            or run['request'] != state.get('request') or task['conversation_id'] != state['target']['conversation_id']):
        raise WorkspaceConflict('自动化任务与原工作区操作不一致。')
    target = AutomationTarget(_TOKEN, service, owner, store, run['id'], state)
    target.verify(task['conversation_id'], state['target']['project_id'], task['workdir'], fresh=False)
    from .conversation_workspaces import verify_workspace
    verify_workspace(service, state['workspace'])
    return deepcopy(state['workspace'])
