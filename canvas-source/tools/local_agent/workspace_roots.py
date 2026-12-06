"""Current owner registrations and short-lived local root selections."""
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import time

from .file_open_with import _directory_grant, _directory_identity
from .ledger import LedgerConflictError
from .managed_worktree_fetch import FetchExitUnknown
from .projects import project_workspace_paths
from .workspace import WorkspaceConflict


def _digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=True, separators=(',', ':')).encode()).hexdigest()


def _hash(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def _registration(workspace, owner, project_id, deadline=None, private_snapshot=None):
    store = workspace.service.project_store(owner, **({'deadline': deadline} if deadline is not None else {}))
    options = {} if deadline is None else {'deadline': deadline}
    if private_snapshot is not None:
        options['private_snapshot'] = private_snapshot
    record = store.get(project_id, **options)
    if private_snapshot:
        private_snapshot['store'] = store
    try:
        state = store.snapshot(project_id, **({'deadline': deadline} if deadline is not None else {}))
    except KeyError:
        revision = None
    else:
        if state['record'] != record:
            raise WorkspaceConflict('项目登记已改变，请重新读取目录范围。')
        revision = state['revision']
    return project_workspace_paths(record), revision


class CapturedRoots:
    def __init__(self, workspace, owner, project_id, registration, roots, deadline=None):
        self.workspace, self.owner, self.project_id = workspace, owner, project_id
        self.registration, self.roots, self.deadline = registration, roots, deadline
        self.revision = _digest(['890-roots-v1', owner, project_id, registration[1], [root['root_id'] for root in roots]])

    def check_time(self):
        if self.deadline is not None and time.monotonic() >= self.deadline:
            raise TimeoutError('目录范围验证已超时。')

    def verify(self):
        self.check_time()
        if _registration(self.workspace, self.owner, self.project_id, self.deadline) != self.registration:
            raise WorkspaceConflict('项目目录范围已改变，请重新读取。')
        for root in self.roots:
            self.check_time()
            if list(_directory_identity(Path(root['path']))) != root['identity']:
                raise WorkspaceConflict('项目目录身份已改变，请重新读取。')
        self.check_time()

    def public(self):
        return {'host_id': 'local', 'project_id': self.project_id, 'roots_revision': self.revision,
                'roots': [{key: root[key] for key in ('root_id', 'path', 'label', 'primary')} for root in self.roots]}

    def choose(self, root_id):
        selected = next((root for root in self.roots if root['root_id'] == root_id), None)
        if selected is None:
            raise WorkspaceConflict('所选目录不属于当前项目范围。')
        return selected


@contextmanager
def capture_roots(workspace, owner, project_id, expected_roots_revision=None, *, deadline=None):
    if expected_roots_revision is not None and not _hash(expected_roots_revision):
        raise ValueError('目录范围版本无效。')
    if deadline is not None and time.monotonic() >= deadline:
        raise TimeoutError('目录范围验证已超时。')
    private_snapshot = {} if deadline is not None else None
    registration = _registration(workspace, owner, project_id, deadline, private_snapshot)
    roots, seen = [], set()
    with ExitStack() as grants:
        for raw in registration[0]:
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError('目录范围验证已超时。')
            original_identity = _directory_identity(Path(raw))
            path = Path(workspace.service.workdir(raw)).resolve()
            identity = grants.enter_context(_directory_grant(path))
            if identity != original_identity:
                raise WorkspaceConflict('项目目录身份已改变，请重新读取目录范围。')
            root_id = _digest(['890-root-v1', os.path.normcase(str(path)), list(identity)])
            if root_id not in seen:
                seen.add(root_id)
                roots.append({'root_id': root_id, 'path': str(path), 'identity': list(identity),
                              'label': path.name or str(path), 'primary': not roots})
        scope = CapturedRoots(workspace, owner, project_id, registration, roots, deadline)
        if expected_roots_revision is not None and scope.revision != expected_roots_revision:
            raise WorkspaceConflict('目录范围已过期，请重新搜索。')
        try:
            if private_snapshot:
                # The full private check predates pinning: require that same entity and row.
                scope.check_time()
                if (registration[1] is not None or len(roots) != 1 or
                        os.path.normcase(roots[0]['path']) != os.path.normcase(private_snapshot['path']) or
                        roots[0]['identity'] != private_snapshot['identity']):
                    raise WorkspaceConflict('托管工作树目录身份已改变，请重新读取。')
                try:
                    private_snapshot['store'].snapshot(project_id, deadline=deadline)
                except KeyError:
                    pass
                else:
                    raise WorkspaceConflict('项目登记已改变，请重新读取目录范围。')
                private_snapshot['verify_current']()
                scope.check_time()
            else:
                scope.verify()
            yield scope
        except FetchExitUnknown as error:
            # Entry-time private Git verification may still own a process.
            # Its recovery owner releases these pins only after confirmed exit.
            error.lease._quick_open_root_grants = grants.pop_all()
            raise


class FileBinding:
    def __init__(self, workspace, owner, project_id, root, scope=None, root_id=None):
        self.workspace, self.owner, self.project_id = workspace, owner, project_id
        self.root, self.scope, self.root_id = root, scope, root_id
        self.modern = scope is not None

    def verify(self):
        if self.scope is None:
            self.workspace.verify_root(self.owner, self.project_id, self.root)
        else:
            self.scope.verify()

    def fields(self, value):
        if not self.modern:
            return value
        return {**value, 'root': str(self.root), 'root_id': self.root_id, 'roots_revision': self.scope.revision}

    def write_result(self, value, applied=True):
        if not self.modern:
            return value
        try:
            self.verify()
            current = True
        except (KeyError, OSError, ValueError, LedgerConflictError):
            current = False
        return {**self.fields(value), 'applied': bool(applied), 'scope_current': current}


@contextmanager
def file_binding(workspace, owner, project_id, expected_root=None, root_id=None,
                 expected_roots_revision=None, write=False):
    modern = root_id is not None or expected_roots_revision is not None
    if not modern:
        binding = FileBinding(workspace, owner, project_id, workspace.bound_root(owner, project_id, expected_root))
        yield binding
        if not write:
            binding.verify()
        return
    if not _hash(root_id) or not _hash(expected_roots_revision):
        raise ValueError('目录标识与目录范围版本必须同时提供。')
    with capture_roots(workspace, owner, project_id, expected_roots_revision) as scope:
        selected = scope.choose(root_id)
        if expected_root is not None and (not isinstance(expected_root, str) or '\0' in expected_root or
                os.path.normcase(os.path.normpath(expected_root)) != os.path.normcase(selected['path'])):
            raise WorkspaceConflict('所选目录已改变，请重新搜索。')
        binding = FileBinding(workspace, owner, project_id, Path(selected['path']), scope, root_id)
        yield binding
        if not write:
            binding.verify()


def snapshot(workspace, owner, project_id):
    with capture_roots(workspace, owner, project_id) as scope:
        result = scope.public()
        scope.verify()
        return result
