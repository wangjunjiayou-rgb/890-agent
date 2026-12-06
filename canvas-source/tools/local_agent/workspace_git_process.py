"""Own ordinary Git workers, including cleanup after their HTTP request ends."""
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
import os
import threading
import time
import uuid

from .managed_worktree_fetch import FetchExitUnknown, FetchSkipped, run


class GitExitUnknown(RuntimeError):
    def __init__(self):
        super().__init__('Git 进程退出尚未确认；请先核对仓库状态，不要重复执行原操作。')


class GitProcesses:
    def __init__(self):
        self._guard = threading.Lock()
        self._closing = False
        self._closed = False
        self._active = {}
        self._retained = {}

    def _recover(self, root=None, deadline=None):
        with self._guard:
            records = [record for record in self._retained.values()
                       if root is None or record['root'] == root]
        failed = False
        for record in records:
            # Do not let two later requests or shutdown close the same handles.
            if not record['cleanup'].acquire(blocking=False):
                failed = True
                continue
            try:
                lease = record.get('lease')
                if lease is not None:
                    try:
                        if deadline is None:
                            lease.close()
                        else:
                            lease.close(deadline=deadline)
                    except Exception:
                        failed = True
                        continue
                    with self._guard:
                        record.pop('lease', None)
                        self._retained.pop(record['id'], None)
            finally:
                record['cleanup'].release()
        if failed:
            raise GitExitUnknown()

    @contextmanager
    def operation(self, root):
        root = os.path.normcase(os.path.realpath(root))
        self._recover(root)
        record = {'id': uuid.uuid4().hex, 'root': root, 'cancel': threading.Event(),
                  'done': threading.Event(), 'cleanup': threading.Lock()}
        with self._guard:
            if self._closed:
                raise RuntimeError('当前 Git 服务已关闭，请刷新工作台后重试。')
            if self._closing or any(row['root'] == root for row in self._retained.values()):
                raise GitExitUnknown()
            self._active[record['id']] = record
        def invoke(command, *, env, timeout, input=None):
            try:
                return run(command, env=env, timeout=timeout, cancel=record['cancel'], input=input)
            except FetchExitUnknown as error:
                with self._guard:
                    record['lease'] = error.lease
                    self._retained[record['id']] = record
                raise GitExitUnknown() from None
            except FetchSkipped:
                raise RuntimeError('Git 操作已中断，请核对仓库状态后再继续。') from None
        try:
            yield invoke
        finally:
            with self._guard:
                self._active.pop(record['id'], None)
                record['done'].set()

    def busy_tasks(self):
        with self._guard:
            records = dict(self._active)
            records.update(self._retained)
        return [{'id': 'workspace-git-' + key, 'type': 'workspace-git',
                 'label': 'Git 操作或进程清理尚未结束'} for key in records]

    def close(self):
        deadline = time.monotonic() + 5
        with self._guard:
            self._closing = True
            active = list(self._active.values())
            for record in active:
                record['cancel'].set()
        for record in active:
            if not record['done'].wait(max(0, deadline - time.monotonic())):
                raise GitExitUnknown()
        self._recover(deadline=deadline)
        with self._guard:
            if self._active or self._retained:
                raise GitExitUnknown()
            self._closed = True
            self._closing = False


processes = GitProcesses()
_current = ContextVar('workspace_git_processes', default=None)
_services_lock = threading.Lock()


def for_service(service):
    with _services_lock:
        owner = getattr(service, '_ordinary_git_processes', None)
        if owner is None:
            owner = service._ordinary_git_processes = GitProcesses()
        return owner


def current():
    return _current.get() or processes


@contextmanager
def use(owner):
    token = _current.set(owner)
    try:
        yield
    finally:
        _current.reset(token)


def bind(owner, function):
    @wraps(function)
    def invoke(*args, **kwargs):
        with use(owner):
            return function(*args, **kwargs)
    return invoke


class GitOwnerMiddleware:
    def __init__(self, app, owner):
        self.app, self.owner = app, owner

    async def __call__(self, scope, receive, send):
        path = scope.get('path', '')
        if scope['type'] == 'http' and (path == '/api/local-agent' or path.startswith('/api/local-agent/')):
            with use(self.owner):
                await self.app(scope, receive, send)
        else:
            await self.app(scope, receive, send)
