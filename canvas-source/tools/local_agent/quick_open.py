"""Owner/root-bound quick-open with a disposable, deadline-owned metadata worker."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import threading
import time

from tools.workspace_state import atomic_json
from .artifact_access import file_identity, open_registered_file
from .managed_worktree_fetch import _Lease, _resume, reap_query_exit, FetchExitUnknown
from .quick_open_matcher import _JS_SPACE
from .transport import _WindowsJob
from .workspace import WorkspaceConflict
from .workspace_roots import capture_roots, _hash

QUERY_SECONDS = 2.0
OUTPUT_LIMIT = 1024 * 1024


class QuickOpenUnavailable(RuntimeError):
    def __init__(self, message, *, cleanup_lease=None):
        super().__init__(message)
        self.cleanup_lease = cleanup_lease


def _query(value):
    if not isinstance(value, str):
        raise ValueError('文件查询参数无效。')
    value = value.strip(_JS_SPACE).replace('\\', '/')
    if (len(value) > 256 or ':' in value or
            value.startswith(('/', '\\')) or any(ord(c) < 32 or ord(c) == 127 for c in value)):
        raise ValueError('请搜索不超过 256 字的项目内文件名或相对路径。')
    if '..' in PurePosixPath(value).parts:
        raise ValueError('不能搜索项目外的路径。')
    return value


def text_query(query, file_mask):
    if (not isinstance(query, str) or not 0 < len(query.strip()) <= 256 or
            not isinstance(file_mask, str) or len(file_mask) > 128 or
            any(ord(c) < 32 or ord(c) == 127 for c in query + file_mask)):
        raise ValueError('请输入不超过 256 字的单行文本，文件类型最多 128 字。')
    return query.strip()


def _owned_query(request, deadline, cancelled):
    raw = json.dumps(request, ensure_ascii=True).encode('utf-8')
    if len(raw) > 512 * 1024:
        raise QuickOpenUnavailable('文件查询输入超过上限。')
    lease = _Lease()
    process = None
    result_deadline = deadline - .2  # Leave time for verified process exit and root/JSON checks.
    try:
        if cancelled.is_set() or time.monotonic() >= deadline:
            raise QuickOpenUnavailable('文件查询已取消或超时。')
        lease.job = _WindowsJob()
        environment = {key: value for key, value in os.environ.items()
                       if key.upper() in {'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP'}}
        process = lease.process = subprocess.Popen([sys.executable, '-I', '-B', str(Path(__file__).with_name('quick_open_worker.py'))],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=environment, shell=False, creationflags=subprocess.CREATE_NO_WINDOW | 0x00000004)
        lease.job.assign(process.pid)
        if cancelled.is_set() or time.monotonic() >= deadline:
            raise QuickOpenUnavailable('文件查询已取消或超时。')
        _resume(process)
        first = True
        while True:
            if cancelled.is_set():
                raise QuickOpenUnavailable('文件查询已取消。')
            remaining = result_deadline - time.monotonic()
            if remaining <= 0:
                raise QuickOpenUnavailable('文件查询超时，未获得完整可用结果，请缩小查询后重试。')
            try:
                out, _ = process.communicate(input=raw if first else None, timeout=min(.05, remaining))
                if cancelled.is_set() or time.monotonic() >= result_deadline:
                    raise QuickOpenUnavailable('文件查询超时，请重试。')
                if process.returncode or len(out) > OUTPUT_LIMIT:
                    raise QuickOpenUnavailable('文件元数据查询未完成，请重试。')
                return json.loads(out)
            except subprocess.TimeoutExpired:
                first = False
    finally:
        try:
            try:
                lease.close(deadline=deadline)
            except FetchExitUnknown:
                raise QuickOpenUnavailable('文件查询进程退出尚未确认，请稍后重试。', cleanup_lease=lease) from None
        finally:
            if process is not None and process.stdin is not None:
                process.stdin.close()


class QuickOpen:
    def __init__(self, workspace):
        self.workspace = workspace
        self.service = workspace.service
        self._queries = threading.Condition()
        self._active = []
        self._closed = False
        self._recent_lock = threading.RLock()
        self._retained_lock = threading.Lock()
        self._recovery_lock = threading.Lock()
        self._retained = []

    def _recover(self, deadline):
        if not self._recovery_lock.acquire(timeout=max(0, deadline-time.monotonic())):
            raise QuickOpenUnavailable('上次文件查询仍在退出，请稍后重试。')
        try:
            with self._retained_lock:
                retained = list(self._retained)
            for lease in retained:
                try:
                    lease.close(deadline=deadline)
                except FetchExitUnknown:
                    raise QuickOpenUnavailable('上次文件查询进程退出尚未确认，请稍后重试。') from None
                roots = getattr(lease, '_quick_open_roots', None)
                if roots is not None:
                    roots.__exit__(None, None, None)
                    lease._quick_open_roots = None
                grants = getattr(lease, '_quick_open_root_grants', None)
                if grants is not None:
                    grants.close()
                    lease._quick_open_root_grants = None
                with self._retained_lock:
                    self._retained.remove(lease)
        finally:
            self._recovery_lock.release()

    def begin_query(self, cancelled):
        with self._queries:
            if self._closed:
                raise QuickOpenUnavailable('文件查询服务已关闭。')
            if len(self._active) >= 2:
                raise QuickOpenUnavailable('文件查询正忙，请稍后重试。')
            self._active.append(cancelled)

    def end_query(self, cancelled):
        with self._queries:
            self._active.remove(cancelled)
            self._queries.notify_all()

    def close(self):
        deadline = time.monotonic() + QUERY_SECONDS
        with self._queries:
            self._closed = True
            for cancelled in self._active:
                cancelled.set()
            if not self._queries.wait_for(lambda: not self._active, max(0, deadline-time.monotonic())):
                raise QuickOpenUnavailable('文件查询仍在退出。')
        self._recover(deadline)

    def retain_query(self, lease):
        with self._retained_lock:
            self._retained.append(lease)
        reap_query_exit(lease, self._recover, QUERY_SECONDS)

    def _path(self, owner, project_id, root):
        identity = json.dumps([project_id, os.path.normcase(str(root))], ensure_ascii=True)
        key = hashlib.sha256(identity.encode()).hexdigest()
        path = self.service.directory(owner) / 'quick-open-recent' / (key + '.json')
        for parent in (*reversed(path.parents), path):
            if parent.is_symlink() or (parent.exists() and getattr(parent.lstat(), 'st_file_attributes', 0) & 0x400):
                raise QuickOpenUnavailable('最近打开文件记录不能使用链接。')
        return path

    def _recent(self, owner, project_id, root):
        path = self._path(owner, project_id, root)
        if not path.exists():
            return []
        try:
            if path.is_symlink() or path.stat().st_size > 512 * 1024:
                raise ValueError()
            with open_registered_file(path, file_identity(path.stat())) as stream:
                value = json.load(stream)
            if (not isinstance(value, dict) or value.get('root') != str(root) or value.get('project_id') != project_id or
                    not isinstance(value.get('items'), list) or len(value['items']) > 100):
                raise ValueError()
            for item in value['items']:
                if (not isinstance(item, dict) or set(item) != {'path', 'opened_at'} or not isinstance(item['path'], str) or len(item['path']) > 4096 or
                        type(item['opened_at']) is not int or item['opened_at'] < 0):
                    raise ValueError()
            return value['items']
        except (OSError, ValueError, TypeError):
            raise QuickOpenUnavailable('最近打开文件记录无法安全读取，请稍后重试。') from None

    def _v2_path(self, owner, project_id):
        key = hashlib.sha256(json.dumps(['v2', 'local', project_id], ensure_ascii=True).encode()).hexdigest()
        path = self.service.directory(owner) / 'quick-open-recent' / ('v2-' + key + '.json')
        for parent in (*reversed(path.parents), path):
            if parent.is_symlink() or (parent.exists() and getattr(parent.lstat(), 'st_file_attributes', 0) & 0x400):
                raise QuickOpenUnavailable('最近打开文件记录不能使用链接。')
        return path

    def _recent_v2(self, owner, project_id):
        path = self._v2_path(owner, project_id)
        if not path.exists():
            return []
        try:
            if path.stat().st_size > 512 * 1024:
                raise ValueError()
            with open_registered_file(path, file_identity(path.stat())) as stream:
                value = json.load(stream)
            if (not isinstance(value, dict) or set(value) != {'version', 'host_id', 'project_id', 'items'} or
                    value['version'] != 2 or value['host_id'] != 'local' or value['project_id'] != project_id or
                    not isinstance(value['items'], list) or len(value['items']) > 100):
                raise ValueError()
            for item in value['items']:
                if (not isinstance(item, dict) or set(item) != {'root_id', 'root', 'path', 'opened_at'} or
                        not _hash(item['root_id']) or not isinstance(item['root'], str) or len(item['root']) > 8192 or
                        not isinstance(item['path'], str) or len(item['path']) > 4096 or
                        type(item['opened_at']) is not int or item['opened_at'] < 0):
                    raise ValueError()
            return value['items']
        except (OSError, ValueError, TypeError):
            raise QuickOpenUnavailable('最近打开文件记录无法安全读取，请稍后重试。') from None

    def files(self, owner, project_id, query='', expected_root=None, cancelled=None,
              root_id=None, expected_roots_revision=None, *, text=False, file_mask=''):
        deadline = time.monotonic() + QUERY_SECONDS
        query = text_query(query, file_mask) if text else _query(query)
        modern = root_id is not None or expected_roots_revision is not None
        if modern and (not _hash(expected_roots_revision) or root_id is not None and not _hash(root_id)):
            raise ValueError('文件查询目录范围无效。')
        cancelled = cancelled or threading.Event()
        self.begin_query(cancelled)
        roots_context, scope = None, None
        try:
            self._recover(deadline)
            if modern:
                context = capture_roots(self.workspace, owner, project_id, expected_roots_revision, deadline=deadline)
                scope = context.__enter__()
                roots_context = context
                selected = [scope.choose(root_id)] if root_id is not None else scope.roots
                root = Path(selected[0]['path'])
                if expected_root is not None and (not isinstance(expected_root, str) or '\0' in expected_root or
                        os.path.normcase(os.path.normpath(expected_root)) != os.path.normcase(str(root))):
                    raise WorkspaceConflict('项目目录已变化，请重新搜索。')
            else:
                root = self.workspace.bound_root(owner, project_id, expected_root, deadline=deadline)
            if not self._recent_lock.acquire(timeout=max(0, deadline-time.monotonic())):
                raise QuickOpenUnavailable('最近打开记录正忙，请稍后重试。')
            try:
                if query:
                    recent = []
                elif modern:
                    allowed = {item['root_id']: item['path'] for item in selected}
                    recent = [item for item in self._recent_v2(owner, project_id)
                              if allowed.get(item['root_id']) == item['root']]
                else:
                    recent = self._recent(owner, project_id, root)
            finally:
                self._recent_lock.release()
            request = {'query': query, 'recent': recent, 'deadline': deadline - .35}
            if text:
                request.update(search_text=True, file_mask=file_mask)
            request.update({'roots': selected} if modern else {'root': str(root)})
            value = _owned_query(request, deadline, cancelled)
            if modern:
                scope.verify()
                value.update(scope.public(), search_root_id=root_id)
            else:
                self.workspace.verify_root(owner, project_id, root, deadline=deadline)
            value.update(project_id=project_id, root=str(root))
            value['generation'] = hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
            if cancelled.is_set() or time.monotonic() >= deadline:
                raise QuickOpenUnavailable('文件查询已取消或超时。')
            return value
        except TimeoutError:
            raise QuickOpenUnavailable('文件查询目录验证已超时，请重试。') from None
        except (QuickOpenUnavailable, FetchExitUnknown) as error:
            lease = error.lease if isinstance(error, FetchExitUnknown) else error.cleanup_lease
            if lease is not None:
                if roots_context is not None:
                    lease._quick_open_roots = roots_context
                    roots_context = None
                self.retain_query(lease)
            if isinstance(error, FetchExitUnknown):
                raise QuickOpenUnavailable('工作树身份查询进程退出尚未确认，请稍后重试。', cleanup_lease=lease) from None
            raise
        finally:
            try:
                if roots_context is not None:
                    roots_context.__exit__(None, None, None)
            finally:
                self.end_query(cancelled)

    def record_open(self, owner, project_id, data):
        if isinstance(data, dict) and ('root_id' in data or 'expected_roots_revision' in data):
            return self._record_open_v2(owner, project_id, data)
        if (not isinstance(data, dict) or set(data) != {'path', 'expected_root'} or
                not isinstance(data['expected_root'], str) or not isinstance(data['path'], str) or len(data['path']) > 4096):
            raise ValueError('最近打开文件参数无效。')
        root = self.workspace.bound_root(owner, project_id, data['expected_root'])
        path = self.workspace.resolve(root, data['path'])
        relative = path.relative_to(root).as_posix()
        opened_at = int(time.time() * 1000)
        with self._recent_lock:
            values = self._recent(owner, project_id, root)
            values = [item for item in values if os.path.normcase(item['path']) != os.path.normcase(relative)]
            values.insert(0, {'path': relative, 'opened_at': opened_at})
            self.workspace.verify_root(owner, project_id, root)
            atomic_json(self._path(owner, project_id, root), {'project_id': project_id, 'root': str(root), 'items': values[:100]})
            self.workspace.verify_root(owner, project_id, root)
        return {'recorded': True, 'project_id': project_id, 'root': str(root), 'path': relative, 'opened_at': opened_at}

    def _record_open_v2(self, owner, project_id, data):
        if (set(data) not in ({'path', 'root_id', 'expected_roots_revision'},
                             {'path', 'root_id', 'expected_roots_revision', 'expected_root'}) or
                not isinstance(data['path'], str) or len(data['path']) > 4096):
            raise ValueError('最近打开文件参数无效。')
        with self.workspace.file_binding(owner, project_id, data.get('expected_root'), data['root_id'],
                data['expected_roots_revision'], write=True) as binding:
            path = self.workspace.resolve(binding.root, data['path'])
            relative = path.relative_to(binding.root).as_posix()
            opened_at = int(time.time() * 1000)
            identity = os.path.normcase(str(path))
            with self._recent_lock:
                values = self._recent_v2(owner, project_id)
                # Existing records with a different directory identity cannot become new activity.
                values = [item for item in values if not (item['root_id'] == binding.root_id and
                          os.path.normcase(item['path']) == os.path.normcase(relative)) and
                          os.path.normcase(str(Path(item['root']) / item['path'])) != identity]
                values.insert(0, {'root_id': binding.root_id, 'root': str(binding.root),
                                  'path': relative, 'opened_at': opened_at})
                binding.verify()
                atomic_json(self._v2_path(owner, project_id), {'version': 2, 'host_id': 'local',
                    'project_id': project_id, 'items': values[:100]})
            return binding.write_result({'recorded': True, 'project_id': project_id, 'path': relative, 'opened_at': opened_at})
