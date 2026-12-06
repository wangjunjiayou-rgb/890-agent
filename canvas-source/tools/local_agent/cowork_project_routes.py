"""Bind each Cowork session to its owner's registered source project."""
import ntpath
import re
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath

from .file_open_with import _directory_grant
from .projects import project_workspace_paths
from .workspace import WorkspaceConflict


def local_root_key(value):
    if not isinstance(value, str) or not re.match(r'^[A-Za-z]:[\\/]', value):
        return None
    path = PureWindowsPath(value)
    if (not path.parts[1:] or any(part in ('.', '..') or part.endswith((' ', '.'))
            or re.search(r'[<>:"|?*\x00-\x1f]', part) or PureWindowsPath(part).is_reserved()
            for part in path.parts[1:])):
        return None
    return ntpath.normcase(str(path))


def source_routes(projects, metadata):
    """Only open paths from the project registry; source metadata is a lexical lookup."""
    registered = {}
    candidates = projects.list() if any(item['workspace_kind'] == 'project' for item in metadata.values()) else []
    for project in candidates:
        roots = project_workspace_paths(project)
        if len(roots) == 1:
            registered.setdefault(local_root_key(roots[0]), []).append(project)
    by_root, routes, missing = {}, {}, {}
    for source_id, item in metadata.items():
        if item['workspace_kind'] == 'projectless' and item['source_project'] is None:
            routes[source_id] = {'project_id': None}
            continue
        key = local_root_key(item['source_project'])
        matches = registered.get(key, []) if key and item['workspace_kind'] == 'project' else []
        if len(matches) != 1:
            missing[source_id] = item['source_project'] if key and not matches else None
            continue
        if key not in by_root:
            project = matches[0]
            try:
                with _directory_grant(Path(project['path'])) as identity:
                    by_root[key] = dict(project_id=project['id'], path=project['path'], identity=list(identity))
            except (OSError, ValueError):
                by_root[key] = None
        if by_root[key] is None:
            missing[source_id] = None
        else:
            routes[source_id] = by_root[key]
    return routes, missing


@contextmanager
def registered_destination(projects, route):
    """Hold the registered directory identity across normal chat context capture."""
    if route['project_id'] is None:
        yield
        return
    record = projects.snapshot(route['project_id'])['record']
    if (not record or project_workspace_paths(record) != [route['path']]):
        raise WorkspaceConflict('导入来源所属项目已改变，请重新检查。')
    with _directory_grant(Path(record['path'])) as identity:
        if list(identity) != route['identity']:
            raise WorkspaceConflict('导入来源所属项目的文件夹已改变，请重新检查。')
        yield
