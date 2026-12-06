"""File-only consumers for an authenticated, ephemeral selected-folder binding."""
from collections import OrderedDict
import hashlib
import json
import os
import threading
import time

from . import quick_open as quick_open_module
from .quick_open import QuickOpen, QuickOpenUnavailable, QUERY_SECONDS, _query


class SelectedFolderFiles:
    def __init__(self, workspace, selected_folders, *, quick_open=None):
        self.workspace = workspace
        self.selected_folders = selected_folders
        self.quick_open = quick_open or QuickOpen(workspace)
        self._owns_quick_open = quick_open is None
        self._recent = OrderedDict()

    def close(self):
        if self._owns_quick_open:
            self.quick_open.close()
        with self.quick_open._recent_lock:
            self._recent.clear()

    def tree(self, owner, scope_id, client_scope, scope_epoch, relative='', offset=0):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
            return self.workspace._tree_bound(binding, relative, offset)

    def read(self, owner, scope_id, client_scope, scope_epoch, relative):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
            return self.workspace._read_bound(binding, relative)

    def save(self, owner, scope_id, client_scope, scope_epoch, relative, content, revision):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch, write=True) as binding:
            return self.workspace._save_bound(binding, relative, content, revision)

    def download(self, owner, scope_id, client_scope, scope_epoch, relative):
        source = None
        try:
            with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
                source, value = self.workspace._download_bound(binding, relative)
            return source, value
        except BaseException:
            if source is not None:
                source.close()
            raise

    def reference(self, owner, scope_id, client_scope, scope_epoch, relative):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch) as binding:
            return self.workspace._reference_bound(binding, relative)

    def open_default(self, owner, scope_id, client_scope, scope_epoch, relative):
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch, write=True) as binding:
            return self.workspace._open_default_bound(binding, relative)

    def search(self, owner, scope_id, client_scope, scope_epoch, query='', cancelled=None, *, text=False, file_mask=''):
        deadline = time.monotonic() + QUERY_SECONDS
        query = quick_open_module.text_query(query, file_mask) if text else _query(query)
        cancelled = cancelled or threading.Event()
        provider, context = self.quick_open, None
        provider.begin_query(cancelled)
        try:
            provider._recover(deadline)
            # Verify reads explicitly before publishing. Suppress the automatic exit
            # check so a revoked scope can still release a retained worker's grant.
            context = self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch, write=True, deadline=deadline)
            binding = context.__enter__()
            if not provider._recent_lock.acquire(timeout=max(0, deadline-time.monotonic())):
                raise QuickOpenUnavailable('最近打开记录正忙，请稍后重试。')
            try:
                recent = list(self._recent.get((owner, scope_id, scope_epoch), ())) if not query else []
            finally:
                provider._recent_lock.release()
            selected = {'path': str(binding.root), 'root_id': binding.root_id}
            value = quick_open_module._owned_query({'roots': [selected], 'query': query,
                'recent': recent, 'deadline': deadline-.35, **({'search_text': True, 'file_mask': file_mask} if text else {})}, deadline, cancelled)
            binding.verify()
            value = binding.fields(value)
            value['generation'] = hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
            if cancelled.is_set() or time.monotonic() >= deadline:
                raise QuickOpenUnavailable('文件查询已取消或超时。')
            return value
        except TimeoutError:
            raise QuickOpenUnavailable('文件查询目录验证已超时，请重试。') from None
        except QuickOpenUnavailable as error:
            if error.cleanup_lease is not None:
                error.cleanup_lease._quick_open_roots, context = context, None
                provider.retain_query(error.cleanup_lease)
            raise
        finally:
            try:
                if context is not None:
                    context.__exit__(None, None, None)
            finally:
                provider.end_query(cancelled)

    def record_open(self, owner, scope_id, client_scope, scope_epoch, relative):
        if not isinstance(relative, str) or len(relative) > 4096:
            raise ValueError('最近打开文件参数无效。')
        with self.selected_folders.binding(owner, scope_id, client_scope, scope_epoch, write=True) as binding:
            path = self.workspace.resolve(binding.root, relative)
            relative = path.relative_to(binding.root).as_posix()
            opened_at, key = int(time.time()*1000), (owner, scope_id, scope_epoch)
            with self.quick_open._recent_lock:
                values = [item for item in self._recent.get(key, ())
                          if os.path.normcase(item['path']) != os.path.normcase(relative)]
                values.insert(0, {'path': relative, 'root_id': binding.root_id, 'root': str(binding.root), 'opened_at': opened_at})
                binding.verify()
                self._recent[key] = values[:100]
                self._recent.move_to_end(key)
                # Cache is ephemeral; possessing an old entry never authorizes a path.
                while len(self._recent) > 128:
                    self._recent.popitem(last=False)
            return binding.write_result({'recorded': True, 'path': relative, 'opened_at': opened_at})
