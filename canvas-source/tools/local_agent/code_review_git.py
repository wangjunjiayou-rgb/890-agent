"""Project-owned review targets; no branch mutation or implicit fetch."""
from __future__ import annotations

import re


def resolve_branch(workspace, root, name):
    if (not isinstance(name, str) or not name or len(name) > 200
            or name.startswith('-') or any(ord(char) < 32 for char in name)):
        raise ValueError('请选择有效的基准分支')
    if name.startswith('refs/'):
        candidates = [name] if name.startswith(('refs/heads/', 'refs/remotes/')) else []
    else:
        candidates = ['refs/heads/' + name, 'refs/remotes/' + name]
    for reference in candidates:
        valid = workspace._git(root, ['check-ref-format', reference], check=False)
        if valid.returncode:
            continue
        found = workspace._git(root, ['show-ref', '--verify', '--hash', reference], check=False)
        if not found.returncode and re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}', found.stdout.decode().strip()):
            return found.stdout.decode().strip()
    raise ValueError('所选本地或远程跟踪基准分支不存在')


def context(workspace, owner, project_id):
    root = workspace.root(owner, project_id)
    with workspace.lock(root):
        if not workspace._repository(root):
            raise ValueError('请选择 Git 仓库的根文件夹')
        def read(args):
            result = workspace._git(root, args, check=False)
            return result.stdout.decode('utf-8').strip() if not result.returncode else ''
        current = read(['symbolic-ref', '-q', 'HEAD']) or None
        recent = read(['for-each-ref', '--count=10', '--sort=-committerdate',
                       '--format=%(refname)', 'refs/heads']).splitlines()
        remotes = read(['remote']).splitlines()
        remotes.sort(key=lambda name: name != 'origin')
        target = None
        for remote in remotes:
            prefix = 'refs/remotes/' + remote + '/'
            symbolic = read(['symbolic-ref', '--quiet', prefix + 'HEAD'])
            branch = symbolic[len(prefix):] if symbolic.startswith(prefix) else None
            if not branch:
                # Same fallback as the reference host. Existing Git execution
                # disables prompts/hooks/filters and bounds this read to 30 s.
                try:
                    shown = read(['remote', 'show', '--', remote])
                except ValueError:
                    # This optional remote query must not hide cached targets.
                    shown = ''
                match = re.search(r'^\s*HEAD branch:\s*(.+)$', shown, re.MULTILINE)
                branch = match.group(1).strip() if match else None
                if branch == '(unknown)':
                    branch = None
            for candidate in ([branch] if branch else ['main', 'master']):
                try:
                    resolve_branch(workspace, root, prefix + candidate)
                except ValueError:
                    continue
                target = prefix + candidate
                break
            if target:
                break
        return dict(current=current, default_target=target, recent_branches=recent)
