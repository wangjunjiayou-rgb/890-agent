"""Explicit application dispatch for one accepted file, never a parent grant."""
from .artifact_access import file_identity, open_registered_file
from .file_open_with import FileOpenWith, available


class _ExactOpenBinding:
    """Internal bound-helper adapter; the caller cannot supply a relative path."""
    modern = True

    def __init__(self, exact):
        self.exact, self.root = exact, exact.path.parent

    def verify(self):
        self.exact.verify()

    def fields(self, value):
        return self.exact.fields({key: item for key, item in value.items() if key not in {'root', 'path'}})

    def write_result(self, value, applied=True):
        return self.exact.write_result({key: item for key, item in value.items() if key not in {'root', 'path'}}, applied)


class DirectFileOpen:
    def __init__(self, workspace, direct_paths):
        self.workspace, self.direct_paths = workspace, direct_paths
        self.open_with = FileOpenWith(workspace)

    def targets(self, owner, scope_id, client_scope, scope_epoch):
        with self.direct_paths.file_binding(owner, scope_id, client_scope, scope_epoch) as exact:
            return self.open_with._targets_bound(owner, _ExactOpenBinding(exact), exact.path.name)

    def open(self, owner, scope_id, client_scope, scope_epoch, data):
        if (not isinstance(data, dict) or 'target_id' not in data or
                set(data) - {'target_id', 'target_revision'}):
            raise ValueError('打开文件仅接受应用标识和对应版本。')
        if not available():
            raise ValueError('当前系统不支持这些本机应用操作')
        with self.direct_paths.file_binding(owner, scope_id, client_scope, scope_epoch, write=True) as exact:
            request = {**data, 'path': exact.path.name, 'expected_root': str(exact.path.parent)}
            return self.open_with._open_bound(owner, _ExactOpenBinding(exact), request, report_dispatch=True)

    def open_default(self, owner, scope_id, client_scope, scope_epoch):
        with self.direct_paths.file_binding(owner, scope_id, client_scope, scope_epoch, write=True) as exact:
            with open_registered_file(exact.path, file_identity(exact.path.stat())):
                return self.workspace._open_default_bound(_ExactOpenBinding(exact), exact.path.name)
