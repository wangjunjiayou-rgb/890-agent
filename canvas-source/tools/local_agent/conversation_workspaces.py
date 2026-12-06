"""Membership workspace decisions, distinct from already submitted operations."""
from __future__ import annotations

import copy
from contextlib import closing
import json
from pathlib import Path
import sqlite3

from tools.workspace_state import atomic_json
from .configuration_layers import execution_context, verify_execution_context
from .file_open_with import _directory_identity
from .ledger import LedgerConflictError, foreign_runtime_home
from .sidebar_actions import _locked


def local_record(record):
    if (any(record.get(key, 'local') not in ('local', None) for key in ('host', 'host_id', 'hostId', 'projectKind', 'project_kind'))
            or record.get('kind', 'local') not in ('local', 'codex', None)):
        raise LedgerConflictError('此项目或聊天需要对应主机的成员迁移服务。')


def root(service, path):
    directory = Path(service.workdir(path)).resolve()
    return {'path': str(directory), 'identity': list(_directory_identity(directory))}


def project_workspace(service, owner, project):
    local_record(project)
    paths = [project['path'], *project.get('workspace_roots', [])]
    roots = []
    for path in paths:
        item = root(service, path)
        if item not in roots:
            roots.append(item)
    return {'cwd': roots[0]['path'], 'roots': roots, 'project_id': project['id']}


def verify_workspace(service, value):
    if not isinstance(value, dict) or set(value) != {'cwd', 'roots', 'project_id'} or not value['roots']:
        raise LedgerConflictError('工作区记录无效。')
    if value['cwd'] not in [item['path'] for item in value['roots']]:
        raise LedgerConflictError('工作目录不属于执行根。')
    for item in value['roots']:
        if root(service, item['path']) != item:
            raise LedgerConflictError('工作区目录身份已变化。')


def state(service, owner, conversation, *, allow_default=True):
    current = conversation.get('local_workspace')
    if current is not None:
        return copy.deepcopy(current)
    project = conversation.get('local_project')
    manager = service.managers.get(owner)
    tasks = manager.list_tasks(conversation['id']) if manager else []
    latest = tasks[-1] if tasks else None
    metadata = manager.metadata(latest['id']) if latest else {}
    database = service.directory(owner) / 'tasks.sqlite'
    if manager is None and database.is_file():
        with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            names = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if {'tasks', 'task_metadata'} <= names:
                row = db.execute('SELECT t.*,m.payload FROM tasks t LEFT JOIN task_metadata m ON m.task_id=t.id WHERE conversation_id=? ORDER BY created_at DESC,id DESC LIMIT 1', (conversation['id'],)).fetchone()
                if row:
                    latest = dict(row)
                    metadata = json.loads(latest.pop('payload') or '{}')
    if foreign_runtime_home(metadata.get('runtime_home')):
        raise LedgerConflictError('此聊天的执行工作区属于另一台设备。')
    if latest:
        directory = latest['workdir']
        applied = {'cwd': directory, 'roots': [root(service, directory)],
                   'project_id': project['id'] if project and Path(project['path']).resolve() == Path(directory).resolve() else None}
    elif project:
        applied = project_workspace(service, owner, service.project_store(owner).get(project['id']))
    elif not allow_default:
        return None
    else:
        directory = service.workdir(None)
        applied = {'cwd': str(directory), 'roots': [root(service, directory)], 'project_id': None}
    return {'version': 1, 'revision': 0, 'project': project['id'] if project else None,
            'applied': applied, 'pending': None, 'runtime_base': applied['cwd'], 'accepted_sequence': 0}


def copy_directory(service, owner, conversation_id):
    conversation = service.n['load_conversation'](owner, conversation_id)
    if conversation.get('id') != conversation_id:
        raise LedgerConflictError('聊天身份已变化，请重试。')
    guest = conversation.get('wsl_target')
    if conversation.get('managed_worktree_binding') or conversation.get('managed_worktree_id'):
        execution = service.worktrees().execution_binding(owner, conversation)
        if not execution or guest:
            raise LedgerConflictError('无法确认聊天当前的托管工作目录。')
        cwd = execution['path']
    elif guest is not None:
        if (not isinstance(guest, dict) or not guest.get('host_id') or not isinstance(guest.get('root'), str)
                or not guest['root'].startswith('/') or conversation.get('local_project')):
            raise LedgerConflictError('无法确认聊天当前的 Linux 工作目录。')
        cwd = guest['root']
    elif conversation.get('local_project'):
        project = service._project_for_start(service.project_store(owner), conversation)
        cwd = project['path']
    else:
        workspace = state(service, owner, conversation, allow_default=False)
        cwd = workspace['applied']['cwd'] if workspace else None
    return {'conversation_id': conversation_id, 'cwd': cwd}


def moved(service, owner, conversation, project, workspace):
    current = state(service, owner, conversation)
    current.update(revision=current['revision'] + 1, project=project['id'] if project else None,
                   pending=copy.deepcopy(workspace) if project else None)
    return current


def dispatch(service, owner, task, metadata):
    """Take service-to-manager locks before broker construction or turn/start."""
    with _locked(service, owner):
        conversation = service.n['load_conversation'](owner, task['conversation_id'])
        current = conversation.get('local_workspace')
        if conversation.get('managed_worktree_binding'):
            project = service.worktrees().execution_binding(owner, conversation)
            workspace = project_workspace(service, owner, project)
            if current is None:
                current = {'version': 1, 'revision': 0, 'project': project['id'], 'applied': workspace,
                           'pending': None, 'runtime_base': workspace['cwd'], 'accepted_sequence': 0}
                conversation['local_workspace'] = current
                atomic_json(service.n['conversation_path'](owner, task['conversation_id']), conversation)
            elif current.get('project') != project['id'] or current.get('applied', {}).get('cwd') != workspace['cwd']:
                raise LedgerConflictError('聊天托管工作区与派发记录不一致。')
        if current is None:
            project = conversation.get('local_project')
            if not project or not service.project_store(owner).get(project['id']).get('workspace_roots'):
                return None
            current = state(service, owner, conversation)
            conversation['local_workspace'] = current
            atomic_json(service.n['conversation_path'](owner, task['conversation_id']), conversation)
        selected = copy.deepcopy(current['pending'] or current['applied'])
        if not current['pending'] and current['project'] is not None:
            selected = project_workspace(service, owner, service.project_store(owner).get(current['project']))
        if not current['pending'] and callable(getattr(service, 'handoffs', None)):
            preserved = service.handoffs().workspace(owner, conversation)
            if preserved is not None:
                selected = preserved
        from .automation_workspace import workspace_for_task
        automation = workspace_for_task(service, owner, task, metadata)
        if automation is not None:
            if selected['cwd'] != automation['cwd'] or selected['project_id'] != automation['project_id']:
                raise LedgerConflictError('自动化原工作区已改变，请查询原运行记录。')
            selected = automation
        verify_workspace(service, selected)
        # Pending still needs the current registration. Applied authority belongs
        # to this conversation and survives moving it back to Chats.
        project_id = selected['project_id']
        if current['pending']:
            project = service.project_store(owner).get(current['project'])
            expanded = project_workspace(service, owner, project)
            if (expanded['cwd'] != selected['cwd'] or any(not any(
                    Path(old['path']).is_relative_to(Path(new['path'])) for new in expanded['roots']) for old in selected['roots'])
                    or any(old['identity'] != new['identity'] for old in selected['roots'] for new in expanded['roots'] if old['path'] == new['path'])):
                raise LedgerConflictError('待应用项目或目录已变化，请重新移动聊天。')
            selected = expanded
        else:
            try:
                project = service.project_store(owner).get(project_id) if project_id else None
            except KeyError:
                project = None
            if project is None or str(Path(project['path']).resolve()) != selected['cwd']:
                project_id = None
        admitted = service.managers[owner].ledger.get_execution_context(task['id']) if task.get('id') and service.managers[owner].ledger.get_task(task['id']) else None
        context = execution_context(service, owner, task['conversation_id'], selected['cwd'], project_id,
            **({'profile': admitted['profile']} if admitted and 'profile' in admitted else {}))
        decision = {'version': 1, 'revision': current['revision'], 'workspace': selected,
                    'runtime_base': current['runtime_base'], 'execution_context': context,
                    'pending': copy.deepcopy(current['pending'])}
        return decision


def verify_decision(service, owner, task, decision):
    from .automation_workspace import workspace_for_task
    automation = workspace_for_task(service, owner, task, service.manager(owner).metadata(task['id']))
    if automation is not None and automation != decision['workspace']:
        raise LedgerConflictError('自动化任务工作区与原受理记录不一致。')
    verify_workspace(service, decision['workspace'])
    verify_execution_context(service, owner, decision['execution_context'], task['conversation_id'], task['workdir'])


def accepted(service, owner, task, decision, sequence):
    """Late B acceptance must never clear a newer C pending revision."""
    with service.conversation_lock:
        conversation = service.n['load_conversation'](owner, task['conversation_id'])
        current = conversation.get('local_workspace')
        if current is None or sequence <= current.get('accepted_sequence', 0):
            return
        current = copy.deepcopy(current)
        current.update(applied=copy.deepcopy(decision['workspace']), accepted_sequence=sequence)
        if current['revision'] == decision['revision'] and current['pending'] == decision['pending']:
            current['pending'] = None
        conversation['local_workspace'] = current
        atomic_json(service.n['conversation_path'](owner, task['conversation_id']), conversation)
