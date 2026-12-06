"""Open one local directory in a new project, with owner-configured trust."""
from copy import deepcopy
import os
from pathlib import Path
import time

from .configuration import Configuration
from . import configuration_layers as layers
from . import configuration_native
from .configuration_validation import validate_user_candidate
from .file_open_with import _directory_grant
from .workspace import WorkspaceConflict


def open_folder(service, owner, data):
    if not isinstance(data, dict) or set(data) not in ({'path'}, {'path', 'decision', 'revision'}):
        raise ValueError('打开文件夹请求格式无效。')
    raw = data['path']
    if not isinstance(raw, str) or not raw or '\0' in raw or not Path(raw).is_absolute():
        raise ValueError('请选择本机项目文件夹。')
    decision = data.get('decision')
    if 'decision' in data and (decision not in ('trust', 'restricted') or not isinstance(data['revision'], str)):
        raise ValueError('文件夹信任选择无效。')
    if not Path(raw).is_dir():
        raise ValueError("文件夹不存在，请重新选择")
    directory = Path(service.workdir(raw))
    store = service.project_store(owner)
    with _directory_grant(directory) as identity:
        existing = store.select_single_root(directory)
        if existing is not None:
            return {'project':existing}
        try:
            return _open_new_folder(service, owner, data, store, directory, identity)
        except WorkspaceConflict:
            # A different window may have committed this exact single root during validation.
            winner = store.select_single_root(directory) if decision is not None else None
            if winner is not None:
                return {'project': winner}
            raise


def _open_new_folder(service, owner, data, store, directory, identity):
    decision = data.get('decision')
    cfg = Configuration(service)
    policy = service.configuration_requirements(owner)
    captured = cfg._capture(owner, None, policy)
    key = layers.trust_key(directory)
    level = layers.folder_trust_levels(captured, policy['_pure_system']['config_raw']).get(key,'unknown')
    if level not in ('trusted','untrusted','unknown'):
        raise ValueError('文件夹信任配置无效，请先检查配置文件。')
    revision = layers.digest([owner, os.path.normcase(str(directory)), list(identity), captured['stamp'], policy['revision'], level])
    if decision is None and level != 'trusted':
        return {'confirmation':{'path':str(directory), 'level':level, 'revision':revision}}
    if decision is not None and data['revision'] != revision:
        raise WorkspaceConflict('文件夹或配置已改变，请重新打开文件夹。')
    if decision is not None and (level, decision) not in {('unknown','trust'),('untrusted','restricted')}:
        raise ValueError('文件夹信任状态与选择不符，请重新打开文件夹。')

    selected = next(item for item in captured['documents'] if item['id'] == 'user')
    candidate = None
    if decision == 'trust':
        candidate = validate_user_candidate(service.root, selected['current']['content'], policy, trust_folder=key)
        if selected.get('profile') is not None:
            user_layers = deepcopy(captured['documents'])
            next(item for item in user_layers if item['id'] == 'user')['current']['content'] = candidate
            configuration_native.validate_user_write(service.root, policy, user_layers, selected['current']['content'],
                                                     deadline=time.monotonic() + 2)
    with cfg.document(owner, 'user', snapshot=captured, policy=policy) as document:
        service.verify_configuration_requirements(policy)
        current = document.read()
        if current['revision'] != selected['current']['revision']:
            raise WorkspaceConflict('用户配置已改变，请重新打开文件夹。')
        saved = document.write(candidate, current['revision']) if candidate is not None else None
        try:
            project = store.create(str(directory), single_root=True)
        except Exception:
            if saved is not None and current['exists']:
                document.write(current['content'], saved['revision'])
            elif saved is not None:
                if document.read()['revision'] != saved['revision']:
                    raise WorkspaceConflict('项目未创建且配置已有其他变更，请重新读取。') from None
                document.path.unlink()
            raise
    return {'project':project}
