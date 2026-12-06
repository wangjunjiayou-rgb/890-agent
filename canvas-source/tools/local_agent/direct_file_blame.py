"""Exact-file provenance in the original workspace's repository, without a folder grant."""
from contextlib import ExitStack, contextmanager
from pathlib import Path

from .file_open_with import _directory_grant
from .git_blame import GitBlame, repository_root
from .git_blame_events import GitBlameEvents
from .text_editor_capacity import EDITOR_READ_LIMIT
from .workspace import WorkspaceConflict


class _RepositoryBinding:
    modern = True

    def __init__(self, exact, context, root, observer):
        self.exact, self.context, self.root, self.observer = exact, context, root, observer
        self.selection = None

    def verify(self):
        self.exact.verify()
        self.context.verify()
        if self.selection is not None:
            self.observer._validate_bound(self, self.selection)

    def fields(self, value):
        return self.exact.fields({key: item for key, item in value.items() if key not in {'root', 'path'}})


class DirectFileBlame:
    def __init__(self, workspace, direct_paths):
        self.workspace, self.direct = workspace, direct_paths
        self.reader, self.observer = GitBlame(workspace), GitBlameEvents(workspace)

    @contextmanager
    def binding(self, owner, scope_id, client, epoch):
        with self.direct.file_binding(owner, scope_id, client, epoch) as exact:
            with self.direct._context(owner, client, epoch, exact.origin_context) as (context, roots):
                # Native file viewer sends its retained cwd, not the file's parent.
                cwd = Path(roots[0]['path'])
                root = repository_root(self.workspace, cwd)
                if root is None or not exact.path.is_relative_to(root):
                    yield exact, None, None
                    return
                relative = exact.path.relative_to(root).as_posix()
                with ExitStack() as pins:
                    pins.enter_context(_directory_grant(root))
                    binding = _RepositoryBinding(exact, context, root, self.observer)
                    binding.selection = self.observer._prepare_bound(binding, relative)
                    for directory in dict.fromkeys((binding.selection['gitdir'], binding.selection['common'])):
                        if directory != root:
                            pins.enter_context(_directory_grant(directory))
                    binding.verify()
                    yield exact, binding, relative
                    binding.verify()

    def read(self, owner, scope_id, client, epoch, revision, refresh=False):
        if not isinstance(revision, str) or not revision or not isinstance(refresh, bool):
            raise ValueError('提交信息需要有效的文件版本。')
        with self.binding(owner, scope_id, client, epoch) as (exact, binding, relative):
            if binding is None:
                current = self.workspace._read(exact.path, exact.path.parent, limit=EDITOR_READ_LIMIT)
                if not refresh and revision != current['revision']:
                    raise WorkspaceConflict('文件已在别处修改，请重新读取后查看提交信息。')
                return exact.fields({'available': False, 'revision': current['revision'], 'lines': [],
                    'reason': '当前文件不属于原工作目录的 Git 仓库。'})
            return self.reader._read_bound(binding, relative, revision, refresh)


class DirectFileBlameEvents(GitBlameEvents):
    def __init__(self, workspace, direct_paths):
        super().__init__(workspace)
        self.files = DirectFileBlame(workspace, direct_paths)

    def prepare(self, owner, scope_id, client, epoch):
        with self.files.binding(owner, scope_id, client, epoch) as (_, binding, _relative):
            if binding is None:
                raise ValueError('当前文件不属于原工作目录的 Git 仓库。')
            return {**binding.selection, 'owner': owner, 'scope_id': scope_id,
                    'client_scope': dict(client), 'scope_epoch': epoch}

    def validate(self, selection):
        with self.files.binding(selection['owner'], selection['scope_id'], selection['client_scope'], selection['scope_epoch']) as (_, binding, _relative):
            if binding is None:
                raise WorkspaceConflict('原工作目录的 Git 仓库已改变。')
            self._validate_bound(binding, selection)
