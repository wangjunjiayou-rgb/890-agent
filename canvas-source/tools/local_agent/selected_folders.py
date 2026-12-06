"""Temporary, view-owned filesystem grants minted only by a native folder pick."""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time
from uuid import uuid4

from .file_open_with import _directory_grant, _directory_identity
from .managed_worktree_fetch import deadline_lock
from .selected_folder_picker import choose, PickerUnavailable
from .workspace import WorkspaceConflict


IDLE_SECONDS = 3600


def client_scope(value):
    if (not isinstance(value, dict) or set(value) != {'client_id', 'page_id', 'view_id'} or
            any(not isinstance(item, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', item)
                for item in value.values())):
        raise ValueError('文件页面身份无效。')
    return tuple(value[key] for key in ('client_id', 'page_id', 'view_id'))


@dataclass(frozen=True)
class _Grant:
    owner: str
    scope_id: str
    client: tuple
    root: Path
    identity: tuple
    root_id: str


class FolderBinding:
    modern = True

    def __init__(self, registry, grant, deadline):
        self.registry, self.grant, self.deadline = registry, grant, deadline
        self.root, self.root_id = grant.root, grant.root_id

    def verify(self):
        self.registry._live(self.grant, self.deadline)
        if (_directory_identity(self.root) != self.grant.identity or
                Path(self.registry.service.workdir(self.root)).resolve() != self.root):
            raise WorkspaceConflict('所选文件夹身份已改变，请重新选择。')
        self.registry._live(self.grant, self.deadline)

    def fields(self, value):
        return {**value, 'kind': 'selected-folder', 'host_id': 'local',
                'scope_id': self.grant.scope_id, 'scope_epoch': self.registry.epoch,
                'root': str(self.root), 'root_id': self.root_id}

    def write_result(self, value, applied=True):
        try:
            self.verify()
            current = True
        except (KeyError, OSError, ValueError, TimeoutError):
            current = False
        return {**self.fields(value), 'applied': bool(applied), 'scope_current': current}


class SelectedFolders:
    def __init__(self, service, *, picker=choose):
        self.service, self.picker = service, picker
        self.epoch = uuid4().hex
        self.lock = threading.RLock()
        self.recovery_lock = threading.Lock()
        self.records, self.touched, self.tickets = {}, {}, {}
        self.retired_views = set()
        self.retained = []
        self.closed = False

    def _epoch(self, epoch):
        if self.closed or epoch != self.epoch:
            raise WorkspaceConflict('临时文件范围已失效，请重新选择。')

    def _prune(self):
        now = time.monotonic()
        for identity, touched in list(self.touched.items()):
            if now - touched >= IDLE_SECONDS:
                self.records.pop(identity, None)
                self.touched.pop(identity, None)
        self.tickets = {key: value for key, value in self.tickets.items()
                        if not value['done'].is_set() or now - value['created'] < IDLE_SECONDS}

    def _live(self, grant, deadline=None):
        with deadline_lock(self.lock, deadline):
            self._prune()
            if self.closed or self.records.get(grant.scope_id) is not grant:
                raise WorkspaceConflict('临时文件范围已失效，请重新选择；草稿已保留。')
            self.touched[grant.scope_id] = time.monotonic()

    def _get(self, owner, identity, client, epoch, deadline=None):
        scope = client_scope(client)
        with deadline_lock(self.lock, deadline):
            self._epoch(epoch)
            self._prune()
            grant = self.records.get(identity)
            if grant is None or grant.owner != owner or grant.client != scope:
                raise KeyError(identity)
            return grant

    @contextmanager
    def binding(self, owner, scope_id, client, scope_epoch, *, write=False, deadline=None):
        grant = self._get(owner, scope_id, client, scope_epoch, deadline)
        with _directory_grant(grant.root) as identity:
            if identity != grant.identity:
                raise WorkspaceConflict('所选文件夹已被替换，请重新选择。')
            binding = FolderBinding(self, grant, deadline)
            binding.verify()
            yield binding
            if not write:
                binding.verify()

    def pick(self, owner, request_id, client, epoch, initial=None, cancelled=None):
        scope = client_scope(client)
        if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}', request_id):
            raise ValueError('文件夹选择请求身份无效。')
        if initial is not None and (not isinstance(initial, str) or not initial or len(initial) > 8192 or '\0' in initial):
            raise ValueError('文件夹起始路径无效。')
        cancel = cancelled if cancelled is not None else threading.Event()
        self.recover()
        key = (owner, *scope, request_id)
        with self.lock:
            self._epoch(epoch)
            self._prune()
            if (owner, *scope) in self.retired_views:
                return {'cancelled': True, 'scope_epoch': self.epoch}
            previous = self.tickets.get(key)
            if previous:
                if not previous['done'].is_set():
                    raise WorkspaceConflict('此文件夹选择仍在进行中。')
                if previous.get('scope_id') in self.records:
                    return FolderBinding(self, self.records[previous['scope_id']], None).fields({'cancelled': False})
                return {'cancelled': True, 'scope_epoch': self.epoch}
            if any(not item['done'].is_set() for item in self.tickets.values()):
                raise WorkspaceConflict('文件夹选择器正在使用，请先完成或取消。')
            if sum(item.owner == owner for item in self.records.values()) >= 64:
                raise WorkspaceConflict('临时文件夹已达上限，请关闭不用的文件范围后重试。')
            ticket = {'cancel': cancel, 'done': threading.Event(), 'created': time.monotonic()}
            self.tickets[key] = ticket
        try:
            if initial:
                _directory_identity(Path(initial))
            hint = str(self.service.workdir(initial)) if initial else str(self.service.default_workdir)
            chosen = self.picker(hint, cancel)
            if not chosen or cancel.is_set():
                return {'cancelled': True, 'scope_epoch': self.epoch}
            _directory_identity(Path(chosen))
            root = Path(self.service.workdir(chosen)).resolve()
            with _directory_grant(root) as identity:
                root_id = hashlib.sha256(json.dumps(['890-picked-root-v1', os.path.normcase(str(root)),
                    list(identity)], separators=(',', ':')).encode()).hexdigest()
                with self.lock:
                    self._epoch(epoch)
                    if cancel.is_set() or self.tickets.get(key) is not ticket:
                        return {'cancelled': True, 'scope_epoch': self.epoch}
                    grant = _Grant(owner, secrets.token_urlsafe(24), scope, root, identity, root_id)
                    self.records[grant.scope_id] = grant
                    self.touched[grant.scope_id] = time.monotonic()
                    ticket['scope_id'] = grant.scope_id
                    return FolderBinding(self, grant, None).fields({'cancelled': False})
        except PickerUnavailable as error:
            if error.lease is not None:
                with self.lock:
                    self.retained.append(error.lease)
            raise
        finally:
            ticket['done'].set()

    def _mint_verified(self, owner, client, epoch, root, identity):
        """Internal only: caller holds a validated directory grant after explicit acceptance."""
        scope = client_scope(client)
        root_id = hashlib.sha256(json.dumps(['890-picked-root-v1', os.path.normcase(str(root)),
            list(identity)], separators=(',', ':')).encode()).hexdigest()
        with self.lock:
            self._epoch(epoch)
            self._prune()
            if (owner, *scope) in self.retired_views:
                raise WorkspaceConflict('文件页面已关闭，请重新打开。')
            if sum(item.owner == owner for item in self.records.values()) >= 64:
                raise WorkspaceConflict('临时文件夹已达上限，请关闭不用的文件范围后重试。')
            grant = _Grant(owner, secrets.token_urlsafe(24), scope, root, identity, root_id)
            self.records[grant.scope_id] = grant
            self.touched[grant.scope_id] = time.monotonic()
            return FolderBinding(self, grant, None).fields({'cancelled': False})

    def cancel_pick(self, owner, request_id, client, epoch):
        if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}', request_id):
            raise ValueError('文件夹选择请求身份无效。')
        key = (owner, *client_scope(client), request_id)
        with self.lock:
            self._epoch(epoch)
            ticket = self.tickets.get(key)
            if ticket:
                ticket['cancel'].set()
                if ticket.get('scope_id'):
                    self.records.pop(ticket['scope_id'], None)
                    self.touched.pop(ticket['scope_id'], None)
            else:
                ticket = {'cancel': threading.Event(), 'done': threading.Event(), 'created': time.monotonic()}
                ticket['cancel'].set()
                ticket['done'].set()
                self.tickets[key] = ticket
            return {'cancelled': True, 'scope_epoch': self.epoch}

    def revoke(self, owner, identity, client, epoch):
        grant = self._get(owner, identity, client, epoch)
        with self.lock:
            if self.records.get(identity) is grant:
                del self.records[identity]
                self.touched.pop(identity, None)
        return {'revoked': True, 'scope_epoch': self.epoch}

    def revoke_view(self, owner, client, epoch):
        scope = client_scope(client)
        with self.lock:
            self._epoch(epoch)
            self.retired_views.add((owner, *scope))
            for key, ticket in self.tickets.items():
                if key[:4] == (owner, *scope):
                    ticket['cancel'].set()
            for identity, grant in list(self.records.items()):
                if grant.owner == owner and grant.client == scope:
                    del self.records[identity]
                    self.touched.pop(identity, None)
        return {'revoked': True, 'scope_epoch': self.epoch}

    def recover(self):
        with self.recovery_lock:
            with self.lock:
                retained = list(self.retained)
            for lease in retained:
                try:
                    lease.close(deadline=time.monotonic() + 2)
                except Exception:
                    raise PickerUnavailable('之前的选择器退出尚未确认，请稍后重试。') from None
                with self.lock:
                    self.retained.remove(lease)

    def close(self):
        with self.lock:
            self.closed = True
            pending = list(self.tickets.values())
            for ticket in pending:
                ticket['cancel'].set()
            self.records.clear()
            self.touched.clear()
        deadline = time.monotonic() + 3
        if any(not ticket['done'].wait(max(0, deadline - time.monotonic())) for ticket in pending):
            raise PickerUnavailable('文件夹选择器仍在退出，请稍后重试关闭。')
        self.recover()
