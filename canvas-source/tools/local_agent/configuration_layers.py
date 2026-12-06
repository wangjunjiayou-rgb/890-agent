"""Owned project-layer discovery. This does not change native discovery/trust."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import stat

from .artifact_access import file_identity, open_registered_file
from .custom_file_handlers import CONFIG_LIMIT
from .file_open_with import _directory_identity
from .suggestion_metadata import parse_toml
from .workspace import WorkspaceConflict
from . import configuration_profile as profiles


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(',', ':')).encode('utf-8')).hexdigest()


def markers(value):
    # The pinned parser accepts every string, including empty/path strings.
    if not isinstance(value, list) or any(not isinstance(item, str) or '\0' in item for item in value):
        raise ValueError('project_root_markers 必须是字符串数组。')
    return list(value)


def _check_cancel(event):
    if event is not None and event.is_set():
        raise InterruptedError('配置读取已停止。')


def _node(path):
    path = path.absolute()
    try:
        for part in (*reversed(path.parents), path):
            details = part.lstat()
            if stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400:
                raise WorkspaceConflict('项目配置路径授权已改变。')
    except (FileNotFoundError, NotADirectoryError):
        return None
    if stat.S_ISDIR(details.st_mode):
        return {'kind': 'directory', 'identity': [details.st_dev, details.st_ino]}
    if not stat.S_ISREG(details.st_mode) or details.st_nlink != 1:
        raise ValueError('项目配置来源必须是独立普通文件或实际目录。')
    return {'kind': 'file', 'identity': file_identity(details)}


def _read_source(path):
    node = _node(path)
    if node is None:
        raw = b''
    else:
        if node['kind'] != 'file':
            raise ValueError('项目配置必须是普通文件。')
        with open_registered_file(path, node['identity']) as stream:
            raw = stream.read(CONFIG_LIMIT + 1)
        if len(raw) > CONFIG_LIMIT:
            raise ValueError('配置文件超过 256 KiB，请缩减后重试。')
    return {'raw_bytes': raw, 'revision': hashlib.sha256(raw).hexdigest(),
            'exists': node is not None, 'config_path': str(path), 'identity': node}


def read_document(path):
    current = _read_source(path)
    try:
        current['content'] = current.pop('raw_bytes').decode('utf-8')
    except UnicodeDecodeError:
        raise ValueError('配置必须使用 UTF-8 编码。') from None
    return current


def _hook_files(documents, cancel_event):
    sources = {}
    for document in documents:
        _check_cancel(cancel_event)
        path = document['path'].with_name('hooks.json')
        if path in sources:
            sources[path]['enabled'] |= document.get('enabled', True)
            continue
        sources[path] = {'path': path, 'root': document['root'], 'root_identity': document['root_identity'],
                         'enabled': document.get('enabled', True), 'current': _read_source(path)}
    return list(sources.values())


def trust_key(path):
    key = str(path)
    return key.translate(str.maketrans('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')) if os.name == 'nt' else key


def folder_trust_levels(snapshot, system):
    """Read installation and owner layers; a project cannot grant itself trust."""
    def entries(config):
        table = config.get('projects', {})
        if not isinstance(table, dict):
            return {}
        return {name:record['trust_level'] for name,record in table.items()
                if isinstance(record, dict) and 'trust_level' in record}

    def by_path(levels):
        # Native prefers the exact lowercase key, then the first sorted case variant.
        return {trust_key(k):levels.get(trust_key(k), levels[k]) for k in sorted(levels,reverse=True)}

    installed = entries(system)
    combined = dict(installed)
    for doc in snapshot['documents']:
        if doc.get('kind') == 'user' and doc.get('enabled', True):
            combined.update(entries(parse_toml(doc['current']['content'])))
    return {**by_path(combined), **{key:value for key,value in by_path(installed).items() if value == 'untrusted'}}


def bind_hook_project_trust(snapshot, system):
    """An explicitly restricted project cannot contribute project settings or hooks."""
    files = {item['path']:item for item in snapshot.get('hooks_json', []) if item['current']['exists']}
    projects = [doc for doc in snapshot['documents'] if doc.get('kind') != 'user']
    if (not projects and not snapshot.get('cwd')) or snapshot.get('marker_error'):
        return
    levels = folder_trust_levels(snapshot, system)
    restricted = any(levels.get(trust_key(path)) == 'untrusted' for path in
                     (snapshot.get('cwd'), snapshot.get('project_root')) if path is not None)
    if restricted:
        snapshot['restricted_project'] = True
    for doc in projects:
        hook = files.get(doc['path'].with_name('hooks.json'))
        level = levels.get(trust_key(doc['root']))
        if level is None:
            level = levels.get(trust_key(snapshot.get('project_root')))
        if restricted or level == 'untrusted' or (hook and level != 'trusted'):
            doc['enabled'] = False
            if hook:
                hook['enabled'] = False


def _grant(record, service):
    root = Path(service.workdir(record['path'])).resolve()
    return {'project_id': record['id'], 'root': str(root), 'identity': list(_directory_identity(root))}


def verify_grants(service, owner, context):
    """Recheck only the registrations used by an unsubmitted projection."""
    if not context['grants']:
        return
    store = service.project_store(owner)
    try:
        for expected in context['grants']:
            if _grant(store.get(expected['project_id']), service) != expected:
                raise WorkspaceConflict('项目配置来源的授权目录已改变。')
    except (KeyError, OSError, ValueError) as error:
        raise WorkspaceConflict('项目配置来源授权已撤销或改变，请重新准备消息。') from error


def execution_context(service, owner, conversation_id, workdir, project_id=None, *, grants=None, profile=profiles.UNSET):
    """Capture an admitted task's filesystem authority, independent of the catalog."""
    root = Path(service.workdir(workdir)).resolve()
    used = list(grants or [])
    if project_id is not None:
        current = _grant(service.project_store(owner).get(project_id), service)
        if current['root'] != str(root):
            raise WorkspaceConflict('任务工作目录与原项目授权不一致。')
        used = [current, *[item for item in used if item['project_id'] != project_id]]
    verify_grants(service, owner, {'grants': used})
    result = {'version': 1, 'owner': owner, 'conversation_id': conversation_id,
              'owner_identity': list(_directory_identity(Path(service.directory(owner)))),
              'workdir': str(root), 'identity': list(_directory_identity(root)),
              'project_id': project_id, 'grants': json.loads(json.dumps(used))}
    if profile is not profiles.UNSET:
        result['profile'] = profile
    verify_execution_context(service, owner, result, conversation_id, str(root))
    return result


def verify_execution_context(service, owner, context, conversation_id=None, workdir=None):
    try:
        required = {'version', 'owner', 'conversation_id', 'owner_identity', 'workdir', 'identity', 'project_id', 'grants'}
        if (not isinstance(context, dict) or not required <= set(context) or set(context) - required - {'profile'}
                or type(context['version']) is not int or context['version'] != 1 or context['owner'] != owner
                or not isinstance(context['conversation_id'], str) or not context['conversation_id']
                or conversation_id is not None and context['conversation_id'] != conversation_id):
            raise ValueError()
        root = Path(service.workdir(context['workdir'])).resolve()
        if (str(root) != context['workdir'] or workdir is not None and root != Path(workdir).resolve()
                or list(_directory_identity(root)) != context['identity']
                or list(_directory_identity(Path(service.directory(owner)))) != context['owner_identity']):
            raise ValueError()
        grants = context['grants']
        if not isinstance(grants, list):
            raise ValueError()
        seen = set()
        for item in grants:
            if (not isinstance(item, dict) or set(item) != {'project_id', 'root', 'identity'}
                    or not isinstance(item['project_id'], str) or not item['project_id'] or item['project_id'] in seen):
                raise ValueError()
            directory = Path(service.workdir(item['root'])).resolve()
            if (str(directory) != item['root'] or not root.is_relative_to(directory)
                    or list(_directory_identity(directory)) != item['identity']):
                raise ValueError()
            seen.add(item['project_id'])
        if context['project_id'] is not None and not any(
                item['project_id'] == context['project_id'] and item['root'] == str(root) for item in grants):
            raise ValueError()
        if 'profile' in context and context['profile'] is not None:
            profiles.normalize_name(context['profile'])
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise WorkspaceConflict('任务原授权目录或执行上下文已改变。') from error


def discover(service, owner, project_id, root_markers, *, cancel_event=None, execution=None):
    if execution is not None:
        verify_execution_context(service, owner, execution)
        if execution['project_id'] != project_id:
            raise WorkspaceConflict('摘要执行上下文不属于原项目。')
    if not project_id:
        return {'documents': [], 'grants': [], 'trace': [], 'root': None, 'cwd': None}
    _check_cancel(cancel_event)
    if execution is not None:
        candidates = execution['grants']
        current = next(item for item in candidates if item['project_id'] == project_id)
        cwd = Path(execution['workdir'])
    else:
        store = service.project_store(owner)
        current = _grant(store.get(project_id), service)
        cwd = Path(current['root'])
        # Old embedding/test adapters with get-only stores grant only their cwd.
        records = store.list() if callable(getattr(store, 'list', None)) else [store.get(project_id)]
        candidates = [current]
        for record in records:
            _check_cancel(cancel_event)
            if record['id'] == project_id:
                continue
            candidate = Path(record['path'])
            if candidate.is_absolute() and cwd.is_relative_to(candidate):
                candidates.append(_grant(record, service))
    boundary = min(candidates, key=lambda item: len(Path(item['root']).parts))
    bound = Path(boundary['root'])
    trace, found = [], None
    directory = cwd
    while root_markers:
        _check_cancel(cancel_event)
        for marker in root_markers:
            path = Path(os.path.abspath(directory / marker))
            if not path.is_relative_to(bound):
                raise ValueError('项目标记指向授权范围外，当前配置投影不支持此标记。')
            node = _node(path)
            trace.append([str(path), node])
            if node is None:
                continue
            if marker == '.git' and node['kind'] == 'directory':
                head = _node(path / 'HEAD')
                trace.append([str(path / 'HEAD'), head])
                if head is None:
                    continue
            found = directory
            break
        if found is not None or directory == bound:
            break
        directory = directory.parent
    root = found or cwd
    # An unrelated wider registration is not a lasting dependency. Use the
    # nearest actual grant covering the discovered root, and always pin cwd.
    grant = max((item for item in candidates if root.is_relative_to(Path(item['root']))),
                key=lambda item: len(Path(item['root']).parts))
    grants = [current] + ([grant] if grant['project_id'] != project_id else [])
    if found is None:
        trace = []
    directories = [cwd]
    while directories[-1] != root:
        directories.append(directories[-1].parent)
    documents = []
    for directory in reversed(directories):
        _check_cancel(cancel_event)
        _directory_identity(directory)
        trace.append([str(directory), _node(directory)])
        folder = directory / '.codex'
        node = _node(folder)
        trace.append([str(folder), node])
        if node is not None and node['kind'] != 'directory':
            raise ValueError('项目 .codex 配置路径必须是实际目录。')
        if node is None and directory != cwd:
            continue
        scope = ('project:' + project_id if directory == cwd else
                 'project-layer:' + digest([owner, project_id, os.path.normcase(str(directory))]))
        documents.append({'id': scope, 'root': directory, 'path': folder / 'config.toml'})
    result = {'documents': documents, 'grants': grants, 'trace': trace, 'root': str(root), 'cwd': str(cwd)}
    if execution is not None:
        verify_execution_context(service, owner, execution)
    else:
        verify_grants(service, owner, result)
    return result


def capture(service, owner, project_id, system_markers=None, *, cancel_event=None, on_discovered=None,
            pinned_profile=profiles.UNSET, execution=None):
    user_root = Path(service.directory(owner)).absolute()
    profile = profiles.capture(user_root, pinned_name=pinned_profile, cancel_event=cancel_event)
    users = []
    for source, name in ((profile['base'], None), (profile['profile'], profile['name'])):
        if source is None:
            continue
        raw = source['raw'] or b''
        users.append({'id': 'user-base' if name is None and profile['name'] else 'user',
            'kind': 'user', 'profile': name, 'root': user_root, 'path': Path(source['path']),
            'current': {'content': raw.decode('utf-8'), 'revision': source['sha256'],
                'exists': source['exists'], 'config_path': source['path'],
                'identity': {'kind': 'file', 'identity': source['identity']} if source['exists'] else None}})
    root_markers, marker_error = system_markers if system_markers is not None else ['.git'], None
    try:
        for user in users:
            config = parse_toml(user['current']['content'])
            if 'project_root_markers' in config:
                root_markers = config['project_root_markers']
        # Type-check after base and selected User have replaced lower values.
        root_markers = markers(root_markers)
    except ValueError as error:
        # Keep the current document available for correction, but never discover
        # ancestors using an invented fallback after malformed owner settings.
        root_markers, marker_error = [], str(error)
    chain = discover(service, owner, project_id, root_markers, cancel_event=cancel_event, execution=execution)
    if on_discovered is not None:
        on_discovered({'version': 1, 'grants': chain['grants']})
    documents = [*users, *chain['documents']]
    for document in documents:
        _check_cancel(cancel_event)
        if 'current' not in document:
            document['current'] = read_document(document['path'])
        document['root_identity'] = list(_directory_identity(document['root'])) if document['root'].exists() else None
    stamp = {'owner': owner, 'project_id': project_id, 'grants': chain['grants'], 'trace': chain['trace'],
             'root': chain['root'], 'cwd': chain['cwd'], 'markers': root_markers,
             'profile': {'name': profile['name'], 'pinned': profile['pinned'],
                 'selection': {key: value for key, value in profile['selection'].items() if key != 'revision'}
                              if profile['selection'] is not None else None,
                 'directories': profile['directories']},
             'documents': [[item['id'], str(item['root']), item['root_identity'], str(item['path']),
                            item['current']['identity'], item['current']['revision'], item['current']['exists']]
                           for item in documents]}
    snapshot = {'documents': documents, 'stamp': stamp, 'grants': chain['grants'], 'marker_error': marker_error,
            'profile': profile,
            'project_root': chain['root'], 'cwd': chain['cwd']}
    hooks = _hook_files(documents, cancel_event)
    if any(source['current']['exists'] for source in hooks):
        snapshot['hooks_json'] = hooks
        stamp['hooks_json'] = [[str(item['path']), str(item['root']), item['root_identity'], item['enabled'],
                                item['current']['identity'], item['current']['revision'], item['current']['exists']]
                               for item in hooks]
    return snapshot


def verify(service, owner, project_id, snapshot, system_markers=None, *, cancel_event=None, execution=None):
    profile = snapshot['profile']
    current = capture(service, owner, project_id, system_markers, cancel_event=cancel_event,
        pinned_profile=profile['name'] if profile['pinned'] else profiles.UNSET, execution=execution)
    if current['stamp'] != snapshot['stamp']:
        raise WorkspaceConflict('配置层或授权已改变，请重新读取配置。')
    return current
