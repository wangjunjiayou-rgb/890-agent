"""Local-only special ignored files, copied before managed environment setup."""
from contextlib import ExitStack
import hashlib
from pathlib import Path
import stat

from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant
from .workspace import ProjectWorkspace, WorkspaceConflict


OVERRIDE = 'AGENTS.override.md'
INCLUDE = '.worktreeinclude'


def _names(source, arguments):
    raw = ProjectWorkspace._git(source, ['ls-files', '--others', '--ignored', '-z', *arguments]).stdout
    return list(dict.fromkeys(name for name in raw.decode('utf-8').split('\0') if name))


def _capture(source):
    # The shared Git runner deliberately forces literal pathspecs. Filter the
    # ignored listing ourselves instead of passing a disabled :(glob) pathspec.
    ignored = _names(source, ['--exclude-standard'])
    overrides = [name for name in ignored if name == OVERRIDE or name.endswith('/' + OVERRIDE)]
    pattern = ProjectWorkspace.resolve(source, INCLUDE, missing=True)
    try:
        info = pattern.lstat()
    except FileNotFoundError:
        pattern_sha, included = None, []
    else:
        with open_registered_file(pattern, file_identity(info)) as stream:
            pattern_sha = hashlib.sha256(stream.read()).hexdigest()
        ignored_set = set(ignored)
        included = [name for name in _names(source, ['--exclude-from=' + INCLUDE]) if name in ignored_set]
    groups = {OVERRIDE: overrides, INCLUDE: included}
    files = {}
    for name in dict.fromkeys(overrides + included):
        # Git supplies repository-relative names, still checked by the same
        # project boundary as ordinary copied untracked files.
        candidate = ProjectWorkspace.resolve(source, name, missing=True)
        try:
            info = candidate.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode):
            continue
        if info.st_nlink != 1:
            raise ValueError('暂不复制硬链接文件，请先处理后重试。')
        files[name] = file_identity(info)
    return dict(groups=groups, files=files, pattern_sha256=pattern_sha)


def copy_special_files(source, target):
    """Only call with the create owner's admitted source and new checkout."""
    source, target = Path(source), Path(target)
    with ExitStack() as roots:
        roots.enter_context(_directory_grant(source))
        roots.enter_context(_directory_grant(target))
        captured = _capture(source)
        receipt = dict(pattern_sha256=captured['pattern_sha256'], copied=[], existing=[])
        for label, names in captured['groups'].items():
            for name in names:
                identity = captured['files'].get(name)
                if identity is None:
                    continue
                original = ProjectWorkspace.resolve(source, name)
                destination = ProjectWorkspace.resolve(target, name, missing=True)
                with ExitStack() as parents:
                    for directory in reversed(destination.parent.relative_to(target).parents):
                        if str(directory) != '.':
                            path = target / directory
                            path.mkdir(exist_ok=True)
                            parents.enter_context(_directory_grant(path))
                    if destination.parent != target:
                        destination.parent.mkdir(exist_ok=True)
                        parents.enter_context(_directory_grant(destination.parent))
                    try:
                        with open_registered_file(original, identity) as stream, destination.open('xb') as output:
                            digest = hashlib.sha256()
                            while chunk := stream.read(1024 * 1024):
                                output.write(chunk)
                                digest.update(chunk)
                    except FileExistsError:
                        receipt['existing'].append(dict(label=label, path=name))
                        continue
                if file_identity(original.stat()) != identity:
                    raise WorkspaceConflict('复制期间特殊工作树文件已变化。')
                receipt['copied'].append(dict(label=label, path=name, sha256=digest.hexdigest()))
        if _capture(source) != captured:
            raise WorkspaceConflict('复制期间工作树包含规则或源文件已变化。')
        return receipt
