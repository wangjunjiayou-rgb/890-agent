"""Display-only terminal inheritance bound to an already completed native fork."""
from copy import deepcopy
import json
import os
from pathlib import Path
import re

from fastapi import HTTPException

from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError


def capture_workspace(service, owner, conversation):
    """Freeze the current manual-terminal root independently of task cwd."""
    from . import conversation_workspaces as workspaces
    binding = conversation.get('local_project')
    if not binding:
        return None
    try:
        store = service.project_store(owner)
        with store._lock:
            project = (service.worktrees().execution_binding(owner, conversation)
                if conversation.get('managed_worktree_binding') is not None else store.get(binding['id']))
            workspaces.local_record(conversation)
            workspace = workspaces.project_workspace(service, owner, project)
            return {'project_id': project['id'], 'root': workspace['cwd'],
                    'root_identity': workspace['roots'][0]['identity']}
    except (KeyError, ValueError, LedgerConflictError, HTTPException) as error:
        _missing(error)
        # Native history can remain usable when its manual terminal workspace
        # cannot be proven. This is not permission to capture a new root later.
        return None


def _workspace(record):
    if 'terminal_workspace' in record:
        return record['terminal_workspace']
    # Older fork journals may prove exactly the same directory through their
    # existing applied workspace. A different task cwd is not such evidence.
    applied = record['conversation'].get('local_workspace', {}).get('applied') or {}
    project = record['conversation'].get('local_project') or {}
    path = os.path.normcase(str(Path(project.get('path', '')).resolve()))
    if applied.get('project_id') == project.get('id') and os.path.normcase(applied.get('cwd', '')) == path:
        root = next((item for item in applied.get('roots', []) if os.path.normcase(item['path']) == path), None)
        if root:
            return {'project_id':project['id'], 'root':root['path'], 'root_identity':root['identity']}
    return None


def _request(data):
    if (not isinstance(data, dict) or set(data) != {'registry_id', 'session_ids'}
            or not isinstance(data['registry_id'], str)
            or not re.fullmatch(r'[a-f0-9]{32}', data['registry_id'])
            or not isinstance(data['session_ids'], list) or not 1 <= len(data['session_ids']) <= 32
            or any(not isinstance(sid, str) or not re.fullmatch(r'[a-f0-9]{32}', sid) for sid in data['session_ids'])
            or len(set(data['session_ids'])) != len(data['session_ids'])):
        raise ValueError('聊天分叉终端请求无效。')
    return deepcopy(data)


def _public(record):
    transfer = record['terminal_inheritance']
    return {'operation_id': record['operation_id'], 'source_conversation_id': record['source_conversation_id'],
            'conversation_id': record['conversation']['id'], 'registry_id': transfer['request']['registry_id'],
            'status': transfer['status'], 'sessions': deepcopy(transfer['sessions'])}


def _unavailable(record, path, message):
    transfer = record['terminal_inheritance']
    transfer['status'] = 'unavailable'
    for item in transfer['sessions']:
        item.update(state='unavailable', message=message)
    atomic_json(path, record)
    return _public(record)


def _missing(error):
    # Transport/disk errors are unknown outcomes, not proof that a seed failed.
    if isinstance(error, HTTPException) and error.status_code != 404:
        raise error
    return str(error.detail if isinstance(error, HTTPException) else error)


def inherit(forks, owner, source_id, key, data):
    request = _request(data)
    service, path = forks.service, forks._path(owner, key)
    adapter = service.terminals()
    with adapter.locked(owner):
        if not path.is_file():
            raise LedgerConflictError('没有已确认的聊天分叉记录，未继承终端。')
        record = json.loads(path.read_text(encoding='utf-8'))
        if (record.get('operation_id') != key or record.get('source_conversation_id') != source_id
                or record.get('state') != 'completed' or record.get('publication') != 'published'):
            raise LedgerConflictError('聊天分叉尚未确认完成，未继承终端。')
        child = record['conversation']['id']
        binding = service.manager(owner).ledger.get_conversation_fork(child)
        projection = forks._projection_path(owner, child)
        if (binding is None or binding != forks._binding(record, binding['dynamic_tools_state'])
                or not projection.is_file()
                or json.loads(projection.read_text(encoding='utf-8')) != {'conversation_id':child, 'operation_id':key}):
            raise LedgerConflictError('聊天分叉的持久来源无法核对，未继承终端。')
        transfer = record.get('terminal_inheritance')
        if transfer is not None and transfer['request'] != request:
            raise LedgerConflictError('此分叉的终端来源已固定，不能改为另一组会话。')
        if transfer is None:
            transfer = record['terminal_inheritance'] = {'version':1, 'request':request,
                'source':None, 'target':None, 'status':'pending',
                'sessions':[{'source_session_id':sid, 'state':'pending'} for sid in request['session_ids']]}
            if adapter.registry.registry_id != request['registry_id']:
                return _unavailable(record, path, '原终端服务实例已结束，未创建替代终端。')
            try:
                source, target = adapter.scope(owner, source_id), adapter.scope(owner, child)
                original = _workspace(record)
                if original is None or any(scope['project_id'] != original['project_id']
                        or os.path.normcase(scope['root']) != os.path.normcase(original['root'])
                        or scope['root_identity'] != original['root_identity'] for scope in (source, target)):
                    raise LedgerConflictError('源或目标聊天的项目目录身份已改变，未恢复旧终端。')
                transfer.update(source=source, target=target)
            except (ValueError, KeyError, LedgerConflictError, HTTPException) as error:
                return _unavailable(record, path, _missing(error))
            # The intent fixes scope, registry lifetime and ordered source IDs
            # before the first side effect in the in-memory registry.
            atomic_json(path, record)
        if transfer['status'] == 'unavailable':
            return _public(record)
        if adapter.registry.registry_id != request['registry_id']:
            return _unavailable(record, path, '原终端服务实例已结束，未创建替代终端。')
        try:
            if adapter.scope(owner, child) != transfer['target']:
                raise LedgerConflictError('目标聊天工作区已改变，未恢复旧终端。')
        except (ValueError, KeyError, LedgerConflictError, HTTPException) as error:
            return _unavailable(record, path, _missing(error))

        for item in transfer['sessions']:
            if item['state'] == 'unavailable':
                continue
            try:
                if item['state'] == 'ready':
                    result = adapter.snapshot(owner, transfer['target'], item['session_id'], request['registry_id'])
                else:
                    result = adapter.seed(owner, key, transfer['source'], transfer['target'],
                                          item['source_session_id'], request['registry_id'])
                session = result['session']
                if (result['registry_id'] != request['registry_id'] or session['id'] == item['source_session_id']
                        or session['conversation_id'] != child):
                    raise LedgerConflictError('终端继承回执身份无法核对。')
                item.update(state='ready', session_id=session['id'], activation_state=session['activation_state'])
            except (ValueError, KeyError, LedgerConflictError, HTTPException) as error:
                item.update(state='unavailable', message=_missing(error))
            # Keep unknown write failures outside the definitive-error branch.
            # A replay asks the same registry operation for its original ID.
            atomic_json(path, record)
        ready = sum(item['state'] == 'ready' for item in transfer['sessions'])
        transfer['status'] = 'completed' if ready == len(transfer['sessions']) else 'partial' if ready else 'unavailable'
        atomic_json(path, record)
        return _public(record)
