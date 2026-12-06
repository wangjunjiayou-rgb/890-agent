"""Language navigation bound to a native-picked view grant, never a project."""
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
import sysconfig

from .file_language import FileLanguage, LANGUAGES
from .language_targets import LanguageTargets
from .selected_folders import client_scope
from .text_editor_capacity import EDITOR_READ_LIMIT
from .workspace import WorkspaceConflict


@dataclass(frozen=True)
class SelectedLanguageSource:
    grant: object
    epoch: str

    @property
    def client(self):
        return dict(zip(('client_id', 'page_id', 'view_id'), self.grant.client))


class SelectedLanguageTargets(LanguageTargets):
    def __init__(self, workspace, runtimes, folders):
        super().__init__(workspace, runtimes)
        self.folders = folders

    @contextmanager
    def _binding(self, owner, source, record=None, *, write=False):
        if not isinstance(source, SelectedLanguageSource):
            raise ValueError('文件语言范围无效。')
        with self.folders.binding(owner, source.grant.scope_id, source.client, source.epoch, write=write) as binding:
            if binding.grant is not source.grant:
                raise WorkspaceConflict('临时文件范围已改变，请重新选择。')
            yield binding

    def allowed_roots(self, owner, source, root=None):
        # A different selected scope is not authority for this source. Only
        # its actual root and the same trusted provider libraries as A apply.
        with self._binding(owner, source) as binding:
            if root is not None and root != binding.root:
                raise WorkspaceConflict('文件语言目录已改变。')
            root = binding.root
            info = root.stat()
            values = [root, self.runtimes.root]
            values += [sysconfig.get_path(name) for name in ('stdlib', 'purelib', 'platlib')]
            values += self.library_roots.get((owner, source, str(root), info.st_dev, info.st_ino), [])
            return [Path(value).resolve() for value in values if value and Path(value).is_dir()]

    def source_for_target(self, owner, token, client, epoch):
        if not isinstance(token, str) or not 32 <= len(token) <= 80:
            raise ValueError('定义目标凭据无效')
        scope = client_scope(client)
        with self.lock:
            record = self.records.get(token)
            source = record.get('project_id') if record else None
            # The inherited target table uses this slot as an opaque source
            # identity. A SelectedLanguageSource never reaches ProjectStore.
            if (not record or record['owner'] != owner or not isinstance(source, SelectedLanguageSource)
                    or source.grant.client != scope or source.epoch != epoch
                    or self.clock() - record['touched'] >= 3600):
                raise ValueError('定义目标凭据已失效，请重新跳转。')
        with self._binding(owner, source):
            return source


class SelectedFolderLanguage(FileLanguage):
    def __init__(self, workspace, folders, **options):
        super().__init__(workspace, **options)
        self.targets.close()
        self.targets = SelectedLanguageTargets(workspace, self.runtimes, folders)
        self.folders = folders

    def source(self, owner, scope_id, client, epoch):
        with self.folders.binding(owner, scope_id, client, epoch) as binding:
            return SelectedLanguageSource(binding.grant, epoch)

    def _scope_revision(self, binding):
        return (binding.grant.scope_id, binding.registry.epoch, binding.root_id)

    @contextmanager
    def _file(self, owner, source, relative, target=None, expected_root=None, root_id=None, expected_roots_revision=None, *, loading=True):
        if any(value is not None for value in (expected_root, root_id, expected_roots_revision)):
            raise ValueError('所选文件夹使用原始授权，不能另选目录。')
        if target is not None:
            with self.targets.bound_document(owner, source, target, loading=loading) as (binding, path, public_path):
                yield binding, path, LANGUAGES.get(path.suffix.lower()), public_path
            return
        with self.targets._binding(owner, source) as binding:
            path = self.workspace.resolve(binding.root, relative)
            self.workspace._read(path, binding.root, limit=EDITOR_READ_LIMIT if loading else None)
            yield binding, path, LANGUAGES.get(path.suffix.lower()), path.relative_to(binding.root).as_posix()
