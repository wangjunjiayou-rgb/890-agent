"""Selected-folder file dispatch and provenance; never a project or terminal scope."""
from .file_open_with import FileOpenWith, available
from .git_blame import GitBlame
from .git_blame_events import GitBlameEvents


class SelectedFolderOpenBlame:
    def __init__(self, workspace, selected_folders):
        self.workspace, self.selected_folders = workspace, selected_folders
        self.open_with, self.git_blame = FileOpenWith(workspace), GitBlame(workspace)

    def targets(self, owner, scope_id, client_scope, scope_epoch, relative, entry_kind='file'):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
            return self.open_with._targets_bound(owner, binding, relative, entry_kind=entry_kind)

    def open(self, owner, scope_id, client_scope, scope_epoch, data):
        if (not isinstance(data, dict) or not {'path','target_id'} <= set(data) or
                set(data)-{'path','target_id','target_revision','expected_root','entry_kind','entry_revision'}):
            raise ValueError('打开文件仅接受路径、应用标识和对应版本。')
        if not available():
            raise ValueError('当前系统不支持这些本机应用操作')
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch, write=True) as binding:
            request={'expected_root':str(binding.root), **data}
            return self.open_with._open_bound(owner, binding, request, report_dispatch=True)

    def blame(self, owner, scope_id, client_scope, scope_epoch, relative, revision, refresh=False):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
            value=self.git_blame._read_bound(binding, relative, revision, refresh)
            if value.get('reason')=='工作目录不在 Git 仓库内。':
                value['reason']='所选文件夹不在 Git 仓库内。'
            return value


class SelectedFolderBlameEvents(GitBlameEvents):
    def __init__(self, workspace, selected_folders):
        super().__init__(workspace)
        self.selected_folders=selected_folders

    def prepare(self, owner, scope_id, client_scope, scope_epoch, relative):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
            return {**self._prepare_bound(binding,relative),'owner':owner,'scope_id':scope_id,
                    'client_scope':dict(client_scope),'scope_epoch':scope_epoch}

    def validate(self, selection):
        with self.selected_folders.binding(selection['owner'],selection['scope_id'],selection['client_scope'],selection['scope_epoch']) as binding:
            self._validate_bound(binding,selection)
