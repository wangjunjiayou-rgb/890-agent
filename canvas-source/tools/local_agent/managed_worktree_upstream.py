"""Creation-only best-effort refresh of an unambiguous configured upstream."""
import re

from .workspace import ProjectWorkspace
from .managed_worktree_fetch import FetchSkipped


def _read(root, args):
    result = ProjectWorkspace._git(root, args, check=False)
    return result.stdout.decode('utf-8').strip() if result.returncode == 0 else None


def _match(pattern, value):
    if pattern.count('*') > 1:
        return None
    match = re.fullmatch(re.escape(pattern).replace(r'\*', '(.*)'), value)
    return (match.group(1) if '*' in pattern else '') if match else None


def upstream(root, reference):
    if reference == 'HEAD':
        reference = _read(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if not reference:
        return None
    if reference.startswith('refs/remotes/'):
        destination = _read(root, ['symbolic-ref', '--quiet', reference]) or reference
        remotes = (_read(root, ['remote']) or '').splitlines()
        matches = sorted((r for r in remotes if destination.startswith('refs/remotes/' + r + '/')), key=len, reverse=True)
        if not matches:
            return None
        remote = matches[0]
        specs = (_read(root, ['config', '--get-all', 'remote.' + remote + '.fetch']) or '').splitlines()
        sources = set()
        for spec in specs:
            pair = spec.lstrip('+').split(':')
            if len(pair) != 2 or pair[0].startswith('^'):
                continue
            suffix = _match(pair[1], destination)
            if suffix is not None:
                sources.add(pair[0].replace('*', suffix))
        if len(sources) != 1:
            return None
        source = sources.pop()
        if any(spec.startswith('^') and _match(spec[1:], source) is not None for spec in specs):
            return None
    else:
        branch = reference.removeprefix('refs/heads/')
        remote = _read(root, ['config', '--get', 'branch.' + branch + '.remote'])
        source = _read(root, ['config', '--get', 'branch.' + branch + '.merge'])
        destination = _read(root, ['for-each-ref', '--format=%(upstream)', '--count=1', 'refs/heads/' + branch])
        if not remote or remote == '.' or not source or not destination:
            return None
    url = _read(root, ['config', '--get', 'remote.' + remote + '.url'])
    if not url or any('\n' in value or '\r' in value for value in (url, source, destination)):
        return None
    return url, source, destination


def refresh(root, reference, start, mode, *, cancel=None, on_refresh=None):
    if mode == 'never' or start and start['type'] == 'working-tree':
        return {'state': 'not_requested', 'warning': None}
    try:
        target = upstream(root, reference)
        if target is None:
            return {'state': 'not_applicable', 'warning': None}
        if on_refresh is not None:
            try:
                on_refresh()
            except Exception as error:
                raise RuntimeError('上游获取阶段未能登记。') from error
        if cancel is not None and cancel.is_set():
            return {'state': 'skipped', 'warning': None}
        url, source, destination = target
        # Reuse the existing safe runner (hooks/filters disabled, 30 s timeout,
        # no interactive credentials). No source HEAD/index/worktree mutation.
        result = ProjectWorkspace._git(root, ['fetch', '--no-tags', '--no-recurse-submodules', '--',
            url, '+' + source + ':' + destination], check=False, extra=('-c', 'protocol.file.allow=always'),
            **({'_cancel': cancel} if cancel is not None else {}))
        if cancel is not None and cancel.is_set():
            return {'state': 'skipped', 'warning': None}
        if result.returncode == 0:
            return {'state': 'refreshed', 'warning': None}
    except FetchSkipped:
        return {'state': 'skipped', 'warning': None}
    except (OSError, ValueError):
        pass
    # Git stderr can contain credential-bearing remote URLs: expose fixed text.
    return {'state': 'failed', 'warning': '无法刷新上游，已使用本地缓存的 Git 状态。'}
