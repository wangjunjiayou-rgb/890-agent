"""One authorized current-file observer; native events, never Git polling."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import time
from .git_blame import repository_root

def native_watch(*paths, **options):
    from watchfiles import awatch
    return awatch(*paths, **options)


def identity(path):
    value = path.stat()
    if path.is_symlink() or getattr(value, 'st_file_attributes', 0) & 0x400:
        raise ValueError('Git 监听不支持链接元数据目录。')
    return value.st_dev, value.st_ino


def pointer(path):
    if not path.is_file():
        return None
    if path.stat().st_size > 4096:
        raise ValueError('Git 元数据路径无效。')
    return path.read_bytes()


class GitBlameEvents:
    def __init__(self, workspace):
        self.workspace = workspace
        self.active = {}
        self.closed = False

    def prepare(self, owner, project_id, relative, expected_root=None, root_id=None, expected_roots_revision=None):
        workspace = self.workspace
        with workspace.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            return {**self._prepare_bound(binding, relative), 'owner': owner, 'project': project_id,
                    'selection': {'expected_root': str(binding.root), 'root_id': root_id, 'expected_roots_revision': expected_roots_revision}}

    def _prepare_bound(self, binding, relative):
        workspace = self.workspace
        root = binding.root
        path = workspace.resolve(root, relative)
        repo = repository_root(workspace, root)
        if repo is None:
            raise ValueError('工作目录不在 Git 仓库内。')
        def git_path(option):
            value = workspace._git(repo, ['rev-parse', option], limit=16384).stdout.decode('utf8').strip()
            if not value or '\n' in value:
                raise ValueError('Git 元数据路径无效。')
            return (repo / value).resolve(strict=True)
        gitdir, common = git_path('--absolute-git-dir'), git_path('--git-common-dir')
        paths = list(dict.fromkeys([root, gitdir, common]))
        if (repo / '.git').is_file():
            paths.append(repo / '.git')
        roots = [item for item in paths if not any(item != other and item.is_relative_to(other) for other in paths)]
        return {'root': root, 'path': path, 'repo': repo,
                'public_scope': binding.fields({}),
                'relative': path.relative_to(root).as_posix(), 'gitdir': gitdir, 'common': common,
                'identities': {item: identity(item) for item in [*paths, repo]}, 'roots': roots,
                'pointers': {item: pointer(item) for item in (repo / '.git', gitdir / 'commondir')},
                'absent_markers': tuple(p / '.git' for p in (root, *root.parents) if p != repo and p.is_relative_to(repo))}

    def validate(self, selection):
        with self.workspace.file_binding(selection['owner'], selection['project'], **selection['selection']) as binding:
            self._validate_bound(binding, selection)

    def _validate_bound(self, binding, selection):
        root = binding.root
        if root != selection['root'] or any(identity(path) != value for path, value in selection['identities'].items()):
            raise ValueError('项目授权或目录已改变。')
        if any(pointer(path) != value for path, value in selection['pointers'].items()) or any(path.exists() for path in selection['absent_markers']):
            raise ValueError('Git 元数据目录已改变。')
        # A deleted/replaced file can produce a change event, but a new symlink cannot gain authority.
        if self.workspace.resolve(root, selection['relative'], missing=True) != selection['path']:
            raise ValueError('文件位置已改变。')

    @staticmethod
    def reason(selection, filename):
        path = Path(filename)
        if path == selection['path'] or path.is_relative_to(selection['root']) and path in selection['path'].parents:
            return 'working-tree'
        if path == selection['repo'] / '.git' or path in selection['absent_markers']:
            return 'head'
        for base in (selection['gitdir'], selection['common']):
            if path == base:
                return 'head'
            if path.is_relative_to(base):
                name = path.relative_to(base).as_posix()
                if name in {'HEAD', 'packed-refs', 'shallow', 'config', 'commondir', 'info/grafts'} or name == 'refs' or name.startswith('refs/') and not name.endswith('.lock'):
                    return 'head'
                if name == 'index':
                    return 'working-tree'
        return None

    async def stream(self, selection, disconnected=None):
        stop, done = asyncio.Event(), asyncio.Event()
        if self.closed:
            yield 'event: error\ndata: {"message":"Git 变更监听已关闭。"}\n\n'
            return
        self.active[stop] = done
        events = None
        try:
            if disconnected is not None and await disconnected():
                return
            await asyncio.to_thread(self.validate, selection)
            events = native_watch(*selection['roots'], watch_filter=lambda _change, path: self.reason(selection, path) is not None,
                           force_polling=False, ignore_permission_denied=False, recursive=True,
                           debounce=1000, step=50, rust_timeout=1000, yield_on_timeout=True, stop_event=stop)
            ready, heartbeat = False, time.monotonic()
            async for changes in events:
                if stop.is_set() or disconnected is not None and await disconnected():
                    return
                # awatch's first yield follows native registration. Its idle wait timeout is
                # only a ready/connection heartbeat; no file scan or Git query occurs on it.
                if not ready or changes or time.monotonic() - heartbeat >= 15:
                    await asyncio.to_thread(self.validate, selection)
                    if not ready:
                        yield 'event: ready\ndata: ' + json.dumps({'path': selection['relative'], **selection['public_scope']}) + '\n\n'
                        ready = True
                    if changes:
                        reasons = sorted({self.reason(selection, path) for _, path in changes})
                        yield 'event: change\ndata: ' + json.dumps({'path': selection['relative'], 'reasons': reasons, **selection['public_scope']}) + '\n\n'
                    elif time.monotonic() - heartbeat >= 15:
                        yield ': keepalive\n\n'
                    heartbeat = time.monotonic()
            if not stop.is_set():
                yield 'event: error\ndata: {"message":"Git 变更监听意外结束；重新打开文件可重试。"}\n\n'
        except asyncio.CancelledError:
            raise
        except Exception:
            yield 'event: error\ndata: {"message":"Git 变更监听已中断；重新打开文件可重试。"}\n\n'
        finally:
            stop.set()
            try:
                if events is not None:
                    await events.aclose()
            finally:
                self.active.pop(stop, None)
                done.set()

    async def close(self):
        self.closed = True
        pending = list(self.active.items())
        for stop, _ in pending:
            stop.set()
        if pending:
            await asyncio.gather(*(done.wait() for _, done in pending))
