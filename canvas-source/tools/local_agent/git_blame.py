"""Read-only active-line provenance using the workspace's existing Git boundary."""
from __future__ import annotations

import re
from pathlib import Path
from .text_editor_capacity import EDITOR_READ_LIMIT
from .workspace import WorkspaceConflict


HEADER = re.compile(r'^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)(?: (\d+))?$')
GITHUB_NOREPLY = re.compile(r'(?:\d+\+)?([^@<>]+)@users\.noreply\.github\.com', re.I)


def github_origin(workspace, repo):
    from .git_pull_request import repository_url
    try:
        result = workspace._git(repo, ['remote', 'get-url', 'origin'], check=False, limit=16384)
        if result.returncode:
            return None
        remote = repository_url(result.stdout.decode('utf-8').strip())
    except (OSError, UnicodeError, ValueError):
        return None
    if (remote['host'] == 'github.com' or remote['host'].endswith('.github.com')) and remote['path'].count('/') == 1:
        return remote['url']
    return None

def repository_root(workspace, cwd):
    result = workspace._git(cwd, ['rev-parse', '--show-toplevel'], check=False, limit=16384)
    if result.returncode:
        return None
    raw = result.stdout.decode('utf-8').rstrip('\r\n')
    if not raw or '\n' in raw or not Path(raw).is_absolute():
        raise ValueError('Git 仓库身份无效。')
    root = Path(raw).resolve(strict=True)
    if not cwd.is_relative_to(root):
        raise WorkspaceConflict('工作目录的 Git 仓库已改变。')
    return root


def parse_porcelain(text):
    commits, lines, current = {}, [], None
    for row in text.split('\n'):
        if row.startswith('\t'):
            if current is None:
                raise ValueError('Git blame 结果缺少行头')
            commits[current['commitSha']] = {key: current[key] for key in ('author', 'authorTime', 'summary', 'authorLogin') if key in current}
            lines.append(current)
            current = None
            continue
        if not row:
            continue
        if current is None:
            match = HEADER.fullmatch(row)
            if not match or int(match[3]) < 1:
                raise ValueError('Git blame 行头无效')
            current = {'commitSha': match[1], 'lineNumber': int(match[3]), **commits.get(match[1], {})}
            continue
        name, _, value = row.partition(' ')
        if name in ('author', 'summary'):
            current[name] = value or None
        elif name == 'author-mail':
            match = GITHUB_NOREPLY.fullmatch(value.strip().strip('<>'))
            if match:
                current['authorLogin'] = match[1]
        elif name == 'author-time':
            try:
                current['authorTime'] = int(value)
            except ValueError:
                current['authorTime'] = None
    if current is not None:
        raise ValueError('Git blame 结果不完整')
    return lines


class GitBlame:
    def __init__(self, workspace):
        self.workspace = workspace

    def read(self, owner, project_id, relative, revision, refresh=False, expected_root=None, root_id=None, expected_roots_revision=None):
        workspace = self.workspace
        with workspace.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            return self._read_bound(binding, relative, revision, refresh)

    def _read_bound(self, binding, relative, revision, refresh=False):
        workspace = self.workspace
        root = binding.root
        path = workspace.resolve(root, relative)
        if not isinstance(revision, str) or not revision or not isinstance(refresh, bool):
            raise ValueError('提交信息需要有效的文件版本。')
        current = workspace._read(path, root, limit=EDITOR_READ_LIMIT)
        if not refresh and current['revision'] != revision:
            raise WorkspaceConflict('文件已在别处修改，请重新读取后查看提交信息。')
        requested_revision, revision = revision, current['revision']
        repo = repository_root(workspace, root)
        if repo is None:
            return binding.fields({'available': False, 'path': current['path'], 'revision': revision, 'lines': [], 'reason': '工作目录不在 Git 仓库内。'})
        head = workspace._git(repo, ['rev-parse', '--verify', 'HEAD'], check=False).stdout
        result = workspace._git(repo, ['blame', '--porcelain', '--', path.relative_to(repo).as_posix()], check=False, limit=20 * 1024 * 1024)
        if result.returncode:
            return binding.fields({'available': False, 'path': current['path'], 'revision': revision, 'lines': [], 'reason': '当前文件没有可用的提交信息。'})
        url = github_origin(workspace, repo)
        if (repository_root(workspace, root) != repo or workspace._read(workspace.resolve(root, relative), root, limit=EDITOR_READ_LIMIT)['revision'] != revision
                or head != workspace._git(repo, ['rev-parse', '--verify', 'HEAD'], check=False).stdout):
            raise WorkspaceConflict('文件或提交在查询期间已改变，请重试。')
        return binding.fields({'available': True, 'path': current['path'], 'revision': revision,
                **({'repositoryWebUrl': url} if url else {}),
                **({'requestedRevision': requested_revision, 'content': current['content']} if refresh else {}),
                'lines': parse_porcelain(result.stdout.decode('utf-8', errors='replace'))})
