"""W04 metadata candidate. Call only after owner/project scope admission.

No shell, environment-delta, model or native execution authority is returned.
The directory identities are caller-supplied server facts, not public input.
"""
from contextlib import ExitStack, contextmanager
import hashlib
import math
import os
from pathlib import Path
import threading
import uuid

from tools.local_agent.artifact_access import file_identity, open_registered_file
from tools.local_agent.file_open_with import _directory_grant
from tools.local_agent.suggestion_metadata import parse_toml
from tools.local_agent.workspace import WorkspaceConflict


PLATFORMS = ('darwin', 'linux', 'win32')
ICONS = ('tool', 'run', 'debug', 'test')
_TRIM = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
_guard = threading.Lock()
_locks = {}


def _text(value, field):
    if not isinstance(value, str):
        raise ValueError(field + ' must be a string')
    return value.strip(_TRIM)


def _scripts(value, field):
    if not isinstance(value, dict):
        raise ValueError(field + ' must be a table')
    result = {'script': _text(value.get('script'), field + '.script')}
    for platform in PLATFORMS:
        if platform in value:
            override = value[platform]
            if not isinstance(override, dict):
                raise ValueError(field + '.' + platform + ' must be a table')
            result[platform] = {'script': _text(override.get('script'), field + '.' + platform + '.script')}
    return result


def parse(raw):
    """Desktop schema: filter empty action rows before typed validation/trim."""
    value = parse_toml(raw)
    version = value.get('version', 1)
    if (type(version) not in (int, float) or (type(version) is float and not math.isfinite(version))
            or version < 1 or int(version) != version):
        raise ValueError('version must be an integer of at least 1')
    result = dict(version=int(version), name=_text(value.get('name'), 'name'),
                  setup=_scripts(value.get('setup'), 'setup'))
    if 'cleanup' in value:
        result['cleanup'] = _scripts(value['cleanup'], 'cleanup')
    if 'actions' in value:
        if not isinstance(value['actions'], list):
            raise ValueError('actions must be an array')
        result['actions'] = []
        for action in value['actions']:
            if (not isinstance(action, dict) or any(not isinstance(action.get(k), str)
                    or not action[k].strip(_TRIM) for k in ('name', 'command'))):
                continue
            item = {key: action[key].strip(_TRIM) for key in ('name', 'command')}
            item['icon'] = action.get('icon') if action.get('icon') in ICONS else None
            if 'platform' in action:
                if action['platform'] not in PLATFORMS:
                    raise ValueError('invalid action platform')
                item['platform'] = action['platform']
            result['actions'].append(item)
    return result


def selected_script(environment, stage, platform):
    if stage not in ('setup', 'cleanup') or platform not in PLATFORMS:
        raise ValueError('invalid script stage or platform')
    scripts = environment.get(stage)
    if scripts is None:
        return None
    return (scripts.get(platform, {}).get('script') or scripts['script']) or None


def platform_actions(environment, platform):
    if platform not in PLATFORMS:
        raise ValueError('invalid platform')
    return [dict(item) for item in environment.get('actions', []) if item.get('platform', platform) == platform]


def revision(raw):
    return 'sha256:' + hashlib.sha256(raw).hexdigest()


def environment_root(workspace):
    from .managed_worktrees import git_root
    workspace = Path(workspace)
    for directory in (workspace, *workspace.parents):
        try:
            (directory / '.git').lstat()
        except FileNotFoundError:
            if not ((directory / 'HEAD').is_file() and (directory / 'objects').is_dir()):
                continue
        try:
            if git_root(workspace) == directory:
                return directory
        except ValueError as error:
            raise ValueError('无法读取项目的版本仓库，请检查版本控制工具、访问权限和仓库状态。') from error
        raise ValueError('项目的版本仓库位置已改变，请重新打开项目。')
    return workspace


class LocalEnvironments:
    """Bounded filesystem metadata, not an owner or execution admission service."""
    def __init__(self, root, workspace, *, root_identity, workspace_identity):
        self.root, self.workspace = Path(root), Path(workspace)
        if (not self.root.is_absolute() or not self.workspace.is_absolute()
                or '..' in self.root.parts or '..' in self.workspace.parts
                or not self.workspace.is_relative_to(self.root)):
            raise ValueError('workspace must be inside the admitted local root')
        if self.root == self.workspace and tuple(root_identity) != tuple(workspace_identity):
            raise ValueError('conflicting identities for the same directory')
        self.identities = {self.root: tuple(root_identity), self.workspace: tuple(workspace_identity)}
        if any(len(value) != 2 or any(type(part) is not int for part in value) for value in self.identities.values()):
            raise ValueError('invalid directory identity')

    @contextmanager
    def _scope(self):
        with ExitStack() as held:
            for directory in (*reversed(self.workspace.parents), self.workspace):
                actual = held.enter_context(_directory_grant(directory))
                if directory in self.identities and actual != self.identities[directory]:
                    raise WorkspaceConflict('环境配置所在目录已改变，请重新读取。')
            yield held

    def _ancestors(self):
        directory = self.workspace
        for _ in range(50):
            yield directory
            marker = directory / '.git'
            if directory == self.root or marker.is_file() or marker.is_dir():
                break
            directory = directory.parent

    def _path(self, path):
        path = Path(path)
        if (not path.is_absolute() or '..' in path.parts or path.suffix != '.toml'
                or path.parent.name != 'environments' or path.parent.parent.name != '.codex'
                or path.parent.parent.parent not in self._ancestors()):
            raise ValueError('environment path is outside the admitted discovery scope')
        return path

    def _directories(self, held, path, *, create=False):
        for directory in (path.parent.parent, path.parent):
            if create:
                directory.mkdir(exist_ok=True)
            try:
                held.enter_context(_directory_grant(directory))
            except FileNotFoundError:
                return False
        return True

    def _cwd_paths(self, path):
        # Standard .codex/environments location, including the source parser's
        # nested .codex/.git marker special cases. Never walk outside scope.
        base = path.parent.parent.parent
        for directory in (path.parent, path.parent.parent):
            if any((directory / marker).is_file() or (directory / marker).is_dir() for marker in ('.codex', '.git')):
                base = directory
                break
        git_root = base
        while git_root != self.root and not ((git_root / '.git').is_file() or (git_root / '.git').is_dir()):
            git_root = git_root.parent
        return base, git_root

    def _cwd(self, path):
        base, git_root = self._cwd_paths(path)
        return str(base.relative_to(git_root)) or '.'

    def execution_selection(self, path, expected_revision):
        """Fresh metadata selection, still requiring caller owner admission."""
        with self._scope() as held:
            path = self._path(path)
            if not self._directories(held, path):
                raise WorkspaceConflict('所选环境配置已不存在。')
            value = self._read(path)
            if value['revision'] != expected_revision or not value['environment'] or value['environment']['type'] != 'success':
                raise WorkspaceConflict('所选环境配置已改变或无法解析。')
            cwd, git_root = self._cwd_paths(path)
            return dict(value, cwd=str(cwd), git_root=str(git_root))

    def _read(self, path):
        try:
            info = path.lstat()
        except FileNotFoundError:
            return dict(exists=False, raw=None, revision=None, environment=None)
        with open_registered_file(path, file_identity(info)) as stream:
            raw = stream.read()
        text = raw.decode('utf-8')
        try:
            environment = dict(configPath=str(path), cwdRelativeToGitRoot=self._cwd(path),
                               type='success', environment=parse(text))
        except ValueError as error:
            environment = dict(configPath=str(path), cwdRelativeToGitRoot=str(path),
                               type='error', error={'message': str(error)})
        return dict(exists=True, raw=text, revision=revision(raw), environment=environment)

    def read(self, path):
        with self._scope() as held:
            path = self._path(path)
            if not self._directories(held, path):
                return dict(exists=False, raw=None, revision=None, environment=None)
            return self._read(path)

    def discover(self):
        with self._scope():
            rows = []
            for distance, directory in enumerate(self._ancestors()):
                folder = directory / '.codex/environments'
                with ExitStack() as held:
                    if not self._directories(held, folder / 'environment.toml'):
                        continue
                    paths = sorted(folder.iterdir())
                for path in paths:
                    if path.name.endswith('.toml'):
                        try:
                            item = self.read(path)['environment']
                        except (OSError, ValueError) as error:
                            item = dict(configPath=str(path), cwdRelativeToGitRoot=str(path),
                                        type='error', error={'message': str(error)})
                        if item is not None:
                            rows.append((path.name != 'environment.toml', distance, str(path), item))
            return [item[-1] for item in sorted(rows, key=lambda item: item[:3])]

    def save(self, path, raw, expected_revision):
        if not isinstance(raw, str) or (expected_revision is not None and not isinstance(expected_revision, str)):
            raise ValueError('raw text and optional revision are required')
        # Matches the typed raw editor: invalid TOML may be saved for later repair.
        encoded = raw.encode('utf-8')
        with self._scope() as held:
            path = self._path(path)
            with _guard:
                lock = _locks.setdefault(os.path.normcase(str(path)), threading.RLock())
            with lock:
                self._directories(held, path, create=True)
                current = self._read(path)
                if current['raw'] == raw:
                    return {'type': 'success'}
                if expected_revision is None:
                    try:
                        with path.open('xb') as stream:
                            stream.write(encoded)
                    except FileExistsError:
                        return {'type': 'success' if self._read(path)['raw'] == raw else 'conflict'}
                elif not current['exists'] or current['revision'] != expected_revision:
                    return {'type': 'conflict'}
                else:
                    temporary = path.with_name('.' + uuid.uuid4().hex + '.tmp')
                    try:
                        with temporary.open('xb') as stream:
                            stream.write(encoded)
                            stream.flush()
                            os.fsync(stream.fileno())
                        if self._read(path)['revision'] != expected_revision:
                            return {'type': 'conflict'}
                        os.replace(temporary, path)
                    finally:
                        temporary.unlink(missing_ok=True)
                return {'type': 'success'}
