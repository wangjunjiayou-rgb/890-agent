"""Private browser ownership transfer; never a task workspace-root grant."""
from __future__ import annotations

import copy
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import re

from tools.workspace_state import atomic_json
from .artifact_access import (ManagedArtifacts, file_identity, open_registered_file,
                              workspace_root_for, workspace_root_grant)
from .browser_runtime import plain_path


def _load(service):
    path = plain_path(service.directory / 'handoffs.json')
    if not path.exists():
        return {'version': 1, 'bindings': {}, 'retired': {}, 'operations': {}}
    value = json.loads(path.read_text(encoding='utf-8'))
    if (not isinstance(value, dict) or set(value) != {'version', 'bindings', 'retired', 'operations'}
            or type(value['version']) is not int or value['version'] != 1
            or any(not isinstance(value[key], dict) for key in ('bindings', 'retired', 'operations'))):
        raise ValueError('浏览器交接记录无效，请保留原会话。')
    return value


def binding(service, conversation_id):
    registry = _load(service)
    if conversation_id in registry['retired']:
        raise ValueError('此聊天的浏览器已转移，请在目标聊天中继续。')
    value = registry['bindings'].get(conversation_id)
    if value is not None:
        if (not isinstance(value, dict) or value.get('target_cid') != conversation_id
                or not isinstance(value.get('origin_cid'), str)
                or value.get('session_id') != hashlib.sha256(value['origin_cid'].encode()).hexdigest()[:24]):
            raise ValueError('浏览器交接绑定无法核对。')
    return copy.deepcopy(value)


def transferred(service, conversation_id):
    registry = _load(service)
    operation = registry['retired'].get(conversation_id)
    return copy.deepcopy(registry['operations'][operation]['receipt']) if operation else None


def _workspace(value, pins):
    if (not isinstance(value, dict) or set(value) != {'cwd', 'project_id', 'roots'}
            or not isinstance(value['cwd'], str) or not Path(value['cwd']).is_absolute()
            or not isinstance(value['roots'], list) or not value['roots']
            or not isinstance(value['roots'][0], dict)
            or value['roots'][0].get('path') != value['cwd']
            or value['project_id'] is not None and not isinstance(value['project_id'], str)):
        raise ValueError('浏览器目标工作区记录无效。')
    for root in value['roots']:
        # Validate before indexing; additional roots need not cover cwd.
        workspace_root_for(Path(value['cwd']), [root])
        if workspace_root_for(Path(root['path']), [root]) != root:
            raise ValueError('浏览器目标目录授权无效。')
        pins.enter_context(workspace_root_grant(Path(root['path']), root))
    return copy.deepcopy(value)


def transfer(service, operation_id, source_cid, target_cid, target_workspace):
    if (not isinstance(operation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', operation_id)
            or any(not isinstance(value, str) or not value or len(value) > 200 for value in (source_cid, target_cid))
            or source_cid == target_cid):
        raise ValueError('浏览器交接身份无效。')
    request = {'operation_id': operation_id, 'source_cid': source_cid,
               'target_cid': target_cid, 'target_workspace': copy.deepcopy(target_workspace)}
    with service._lock, ExitStack() as pins:
        registry = _load(service)
        previous = registry['operations'].get(operation_id)
        if previous is not None:
            if json.dumps(previous['request'], sort_keys=True) != json.dumps(request, sort_keys=True):
                raise ValueError('浏览器交接操作不能更换来源或目标。')
            return copy.deepcopy(previous['receipt'])
        workspace = _workspace(target_workspace, pins)
        if source_cid in registry['retired'] or target_cid in registry['retired']:
            raise ValueError('此聊天的浏览器已经转移，请核对原操作。')
        source = service._session(source_cid)
        target = service._session(target_cid)
        state, warning = 'completed', None
        if source is None:
            state = 'not_present'
            registry['retired'][source_cid] = operation_id
        elif target is not None:
            state, warning = 'warning', 'target_browser_exists'
        elif not source.operation_lock.acquire(blocking=False):
            state, warning = 'warning', 'source_browser_busy'
        else:
            pins.callback(source.operation_lock.release)
            pins.enter_context(source.lock)
            if source.operation_running or source.unknown:
                state, warning = 'warning', 'source_browser_needs_review'
            else:
                # Only browser-owned output depends on this old identity. It is
                # never appended to the child's execution or artifact roots.
                pins.enter_context(source.workspace_grant())
                from .file_open_with import _directory_identity
                output_root = {'path': str(source.output), 'identity': list(_directory_identity(source.output))}
                pins.enter_context(workspace_root_grant(source.output, output_root))
                value = {'operation_id': operation_id, 'source_cid': source_cid, 'target_cid': target_cid,
                         'origin_cid': source.origin_cid, 'session_id': source.id,
                         'target_workspace': workspace, 'output_root': output_root,
                         'original_workspace_root': copy.deepcopy(source.workspace_root)}
                registry['bindings'][target_cid] = value
                registry['retired'][source_cid] = operation_id
        receipt = {'operation_id': operation_id, 'source_cid': source_cid, 'target_cid': target_cid,
                   'session_id': source.id if source else None, 'state': state, 'warning': warning,
                   'target_workspace': workspace,
                   'pending_delivery': len(source.pending_files) if source else 0}
        registry['operations'][operation_id] = {'request': request, 'receipt': receipt}
        atomic_json(plain_path(service.directory / 'handoffs.json'), registry)
        if state == 'completed':
            source.retire_find()
            source.conversation_id = target_cid
            source.handoff = copy.deepcopy(registry['bindings'][target_cid])
        return copy.deepcopy(receipt)


def retained_roots(service):
    registry = _load(service)
    roots = []
    for cid, value in registry['bindings'].items():
        if cid not in registry['retired'] and value['original_workspace_root'] not in roots:
            roots.append(copy.deepcopy(value['original_workspace_root']))
    return roots


def copy_delivery(session, artifacts):
    """Use the existing exact-file copy primitive, then the ordinary broker ACK."""
    if not session.handoff or not artifacts:
        return artifacts
    workspace = session.handoff['target_workspace']
    root = plain_path(Path(workspace['cwd']) / 'browser' / session.id / 'handoff')
    store = ManagedArtifacts(root)
    result = []
    with session.lock:
        previous = copy.deepcopy(session.handoff_copies)
        try:
            for artifact in artifacts:
                # Collection is internal, but keep the fixed owned-output bound.
                source = Path(artifact['path'])
                if not source.is_relative_to(session.output) or source == session.output:
                    raise ValueError('浏览器成果超出原会话输出目录。')
                key = workspace['cwd'] + '\n' + artifact['id']
                saved = session.handoff_copies.get(key)
                identity = file_identity(source.stat())
                fingerprint = [identity['st_size'], identity['st_mtime_ns']]
                expected_id = hashlib.sha256((str(source) + str(fingerprint)).encode()).hexdigest()[:32]
                if artifact['id'] != expected_id or artifact['size'] != identity['st_size']:
                    raise ValueError('浏览器待交付文件身份已变化。')
                with open_registered_file(source, identity) as original:
                    if saved is None:
                        saved = {'artifact': copy.deepcopy(artifact), 'identity': identity,
                                 'copy': store.register(session.id, source)}
                        session.handoff_copies[key] = saved
                    else:
                        checksum = hashlib.sha256()
                        while chunk := original.read(1024 * 1024):
                            checksum.update(chunk)
                        if (saved['artifact']['path'] != artifact['path']
                                or saved['artifact']['id'] != artifact['id']
                                or saved['identity'] != identity
                                or saved['copy']['managed']['sha256'] != checksum.hexdigest()):
                            raise ValueError('浏览器待交付文件身份已变化。')
                destination, _ = store.resolve(session.id, saved['copy'])
                result.append({**artifact, 'path': str(destination)})
            session.save()
        except BaseException:
            session.handoff_copies = previous
            raise
    return result


def original_delivery(session, artifacts):
    if not session.handoff:
        return artifacts
    workspace = session.handoff['target_workspace']
    store = ManagedArtifacts(Path(workspace['cwd']) / 'browser' / session.id / 'handoff')
    result = []
    for artifact in artifacts:
        saved = session.handoff_copies.get(workspace['cwd'] + '\n' + artifact['id'])
        if saved is None:
            continue
        destination, _ = store.resolve(session.id, saved['copy'])
        if artifact['path'] == str(destination):
            result.append(saved['artifact'])
    return result
